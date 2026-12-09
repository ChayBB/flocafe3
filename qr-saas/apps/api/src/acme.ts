import { createHash, createPrivateKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/** Minimal ACME (RFC 8555) client for one job: a DNS-01 certificate for one host from a CSR. */

const b64u = (data: Buffer | string) => Buffer.from(data).toString('base64url');

export interface DnsChallengeSolver {
  /** Publishes the TXT record and returns a handle for removing it. */
  set(name: string, value: string): Promise<string>;
  remove(handle: string): Promise<void>;
  /** Resolves once public resolvers return the value. */
  propagated(name: string, value: string): Promise<void>;
}

export interface AcmeDeps {
  fetch(input: string, init?: RequestInit): Promise<Response>;
  sleep(ms: number): Promise<void>;
}

export class AcmeError extends Error {
  constructor(public code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

interface Directory {
  newNonce: string;
  newAccount: string;
  newOrder: string;
}

const defaultDeps: AcmeDeps = {
  fetch: (input, init) => fetch(input, init),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** Loads the ACME account key, creating a P-256 key (mode 0600) the first time. */
export function loadAcmeAccountKey(file: string): KeyObject {
  if (!existsSync(file)) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  }
  return createPrivateKey(readFileSync(file));
}

export class AcmeClient {
  private directory: Directory | null = null;
  private nonce: string | null = null;
  private kid: string | null = null;
  private readonly jwk: { crv: string; kty: string; x: string; y: string };

  constructor(
    private readonly directoryUrl: string,
    private readonly accountKey: KeyObject,
    private readonly contact: string | null = null,
    private readonly deps: AcmeDeps = defaultDeps,
  ) {
    const { crv, kty, x, y } = accountKey.export({ format: 'jwk' }) as Record<string, string>;
    this.jwk = { crv, kty, x, y };
  }

  private thumbprint(): string {
    return b64u(createHash('sha256').update(JSON.stringify(this.jwk)).digest());
  }

  private async dir(): Promise<Directory> {
    if (!this.directory) {
      const response = await this.deps.fetch(this.directoryUrl);
      if (!response.ok) throw new AcmeError('directory_unavailable', `HTTP ${response.status}`);
      this.directory = (await response.json()) as Directory;
    }
    return this.directory;
  }

  private async freshNonce(): Promise<string> {
    if (this.nonce) {
      const nonce = this.nonce;
      this.nonce = null;
      return nonce;
    }
    const response = await this.deps.fetch((await this.dir()).newNonce, { method: 'HEAD' });
    const nonce = response.headers.get('replay-nonce');
    if (!nonce) throw new AcmeError('no_nonce');
    return nonce;
  }

  /** Signed POST; `payload` null is POST-as-GET. Retries once on badNonce. */
  private async post(url: string, payload: unknown, accept?: string, retried = false): Promise<Response> {
    const header: Record<string, unknown> = { alg: 'ES256', nonce: await this.freshNonce(), url };
    if (this.kid) header.kid = this.kid;
    else header.jwk = this.jwk;
    const protectedB64 = b64u(JSON.stringify(header));
    const payloadB64 = payload === null ? '' : b64u(JSON.stringify(payload));
    const signature = sign('sha256', Buffer.from(`${protectedB64}.${payloadB64}`), {
      key: this.accountKey,
      dsaEncoding: 'ieee-p1363',
    });
    const response = await this.deps.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/jose+json', ...(accept ? { Accept: accept } : {}) },
      body: JSON.stringify({ protected: protectedB64, payload: payloadB64, signature: b64u(signature) }),
    });
    const next = response.headers.get('replay-nonce');
    if (next) this.nonce = next;
    if (response.status === 400 && !retried) {
      const problem = (await response.clone().json().catch(() => null)) as { type?: string } | null;
      if (problem?.type === 'urn:ietf:params:acme:error:badNonce') return this.post(url, payload, accept, true);
    }
    if (!response.ok) {
      const problem = (await response.json().catch(() => null)) as { type?: string; detail?: string } | null;
      throw new AcmeError(problem?.type?.split(':').pop() ?? `http_${response.status}`, problem?.detail);
    }
    return response;
  }

  private async account(): Promise<void> {
    if (this.kid) return;
    const response = await this.post((await this.dir()).newAccount, {
      termsOfServiceAgreed: true,
      ...(this.contact ? { contact: [`mailto:${this.contact}`] } : {}),
    });
    this.kid = response.headers.get('location');
    if (!this.kid) throw new AcmeError('no_account_url');
  }

  private async poll<T extends { status: string }>(url: string, done: (value: T) => boolean): Promise<T> {
    for (let attempt = 0; attempt < 60; attempt++) {
      const value = (await (await this.post(url, null)).json()) as T;
      if (value.status === 'invalid') throw new AcmeError('invalid', JSON.stringify(value).slice(0, 300));
      if (done(value)) return value;
      await this.deps.sleep(2000);
    }
    throw new AcmeError('timeout');
  }

  /** Issues a certificate for `host` from a DER CSR and returns the PEM chain. */
  async issue(host: string, csrDer: Buffer, dns: DnsChallengeSolver): Promise<string> {
    await this.account();
    const created = await this.post((await this.dir()).newOrder, {
      identifiers: [{ type: 'dns', value: host }],
    });
    const orderUrl = created.headers.get('location');
    const order = (await created.json()) as { authorizations: string[]; finalize: string };
    if (!orderUrl) throw new AcmeError('no_order_url');
    for (const authorizationUrl of order.authorizations) {
      const authorization = (await (await this.post(authorizationUrl, null)).json()) as {
        status: string;
        challenges: { type: string; url: string; token: string }[];
      };
      if (authorization.status === 'valid') continue;
      const challenge = authorization.challenges.find((entry) => entry.type === 'dns-01');
      if (!challenge) throw new AcmeError('no_dns_challenge');
      const name = `_acme-challenge.${host}`;
      const value = b64u(createHash('sha256').update(`${challenge.token}.${this.thumbprint()}`).digest());
      const handle = await dns.set(name, value);
      try {
        await dns.propagated(name, value);
        await this.post(challenge.url, {});
        await this.poll<{ status: string }>(authorizationUrl, (entry) => entry.status === 'valid');
      } finally {
        await dns.remove(handle).catch(() => undefined);
      }
    }
    await this.post(order.finalize, { csr: b64u(csrDer) });
    const finished = await this.poll<{ status: string; certificate?: string }>(
      orderUrl,
      (entry) => entry.status === 'valid' && Boolean(entry.certificate),
    );
    const chain = await (await this.post(finished.certificate!, null, 'application/pem-certificate-chain')).text();
    if (!chain.includes('-----BEGIN CERTIFICATE-----')) throw new AcmeError('bad_chain');
    return chain;
  }
}

/** DNS-01 through the Cloudflare API, scoped to one zone; checks public propagation over DoH. */
export function cloudflareDnsSolver(
  { token, zoneId }: { token: string; zoneId: string },
  deps: AcmeDeps = defaultDeps,
): DnsChallengeSolver {
  const api = `https://api.cloudflare.com/client/v4/zones/${zoneId}/dns_records`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  return {
    async set(name, value) {
      const response = await deps.fetch(api, {
        method: 'POST',
        headers,
        body: JSON.stringify({ type: 'TXT', name, content: value, ttl: 60 }),
      });
      const body = (await response.json().catch(() => null)) as { success?: boolean; result?: { id?: string } } | null;
      if (!response.ok || !body?.success || !body.result?.id) throw new AcmeError('dns_publish_failed', `HTTP ${response.status}`);
      return body.result.id;
    },
    async remove(handle) {
      await deps.fetch(`${api}/${handle}`, { method: 'DELETE', headers });
    },
    async propagated(name, value) {
      for (let attempt = 0; attempt < 45; attempt++) {
        const response = await deps.fetch(
          `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=TXT`,
          { headers: { Accept: 'application/dns-json' } },
        ).catch(() => null);
        const body = (await response?.json().catch(() => null)) as { Answer?: { data?: string }[] } | null;
        if (body?.Answer?.some((answer) => answer.data?.replaceAll('"', '') === value)) return;
        await deps.sleep(2000);
      }
      throw new AcmeError('dns_not_propagated');
    },
  };
}
