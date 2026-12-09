import { createPublicKey, verify, X509Certificate } from 'node:crypto';
import { Elysia, t } from 'elysia';
import type { Sql } from 'postgres';
import type { ConnectorIdentity } from './connector-auth';

const OID_EC_SHA256 = '1.2.840.10045.4.3.2';
const OID_EXTENSION_REQUEST = '1.2.840.113549.1.9.14';
const OID_SUBJECT_ALT_NAME = '2.5.29.17';
const OID_COMMON_NAME = '2.5.4.3';
const MAX_CSR_BYTES = 4096;
const ISSUED_PER_WEEK = 4;
const PENDING_STALE_MS = 15 * 60 * 1000;

interface Element {
  tag: number;
  start: number;
  end: number;
  header: number;
}

function element(buffer: Buffer, offset: number): Element {
  if (offset + 2 > buffer.length) throw Error('truncated');
  const tag = buffer[offset];
  let length = buffer[offset + 1];
  let start = offset + 2;
  if (length & 0x80) {
    const bytes = length & 0x7f;
    if (bytes < 1 || bytes > 3 || start + bytes > buffer.length) throw Error('bad length');
    length = 0;
    for (let i = 0; i < bytes; i++) length = (length << 8) | buffer[start + i];
    start += bytes;
  }
  if (start + length > buffer.length) throw Error('truncated');
  return { tag, start, end: start + length, header: offset };
}

function children(buffer: Buffer, parent: Element): Element[] {
  const out: Element[] = [];
  for (let offset = parent.start; offset < parent.end; ) {
    const child = element(buffer, offset);
    out.push(child);
    offset = child.end;
  }
  return out;
}

function oidString(bytes: Buffer): string {
  const parts = [Math.floor(bytes[0] / 40), bytes[0] % 40];
  let value = 0;
  for (const byte of bytes.subarray(1)) {
    value = (value << 7) | (byte & 0x7f);
    if (!(byte & 0x80)) {
      parts.push(value);
      value = 0;
    }
  }
  return parts.join('.');
}

const oidOf = (buffer: Buffer, el: Element) => oidString(buffer.subarray(el.start, el.end));

export interface ParsedCsr {
  dnsNames: string[];
  commonName: string | null;
}

/** Parses and verifies a PKCS#10 CSR signed with ECDSA P-256 / SHA-256. Throws on anything else. */
export function parseCsr(der: Buffer): ParsedCsr {
  if (der.length > MAX_CSR_BYTES) throw Error('csr too large');
  const root = element(der, 0);
  if (root.tag !== 0x30 || root.end !== der.length) throw Error('not a csr');
  const [info, algorithm, signature] = children(der, root);
  if (!info || !algorithm || !signature || signature.tag !== 0x03) throw Error('not a csr');
  const [algorithmOid] = children(der, algorithm);
  if (oidOf(der, algorithmOid) !== OID_EC_SHA256) throw Error('unsupported signature');
  const [version, subject, spki, attributes] = children(der, info);
  if (!version || der[version.start] !== 0 || !subject || !spki) throw Error('not a csr');
  const publicKey = createPublicKey({ key: der.subarray(spki.header, spki.end), format: 'der', type: 'spki' });
  if (publicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw Error('unsupported key');
  const signed = der.subarray(info.header, info.end);
  if (!verify('sha256', signed, publicKey, der.subarray(signature.start + 1, signature.end)))
    throw Error('bad signature');

  let commonName: string | null = null;
  for (const rdn of children(der, subject)) {
    for (const pair of children(der, rdn)) {
      const [type, value] = children(der, pair);
      if (oidOf(der, type) === OID_COMMON_NAME) commonName = der.subarray(value.start, value.end).toString('utf8');
    }
  }
  const dnsNames: string[] = [];
  if (attributes && attributes.tag === 0xa0) {
    for (const attribute of children(der, attributes)) {
      const [type, values] = children(der, attribute);
      if (oidOf(der, type) !== OID_EXTENSION_REQUEST) continue;
      for (const extensions of children(der, values)) {
        for (const extension of children(der, extensions)) {
          const parts = children(der, extension);
          if (oidOf(der, parts[0]) !== OID_SUBJECT_ALT_NAME) continue;
          const octets = parts[parts.length - 1];
          const names = element(der, octets.start);
          for (const name of children(der, names)) {
            if (name.tag !== 0x82) throw Error('only DNS names are allowed');
            dnsNames.push(der.subarray(name.start, name.end).toString('ascii').toLowerCase());
          }
        }
      }
    }
  }
  return { dnsNames, commonName };
}

/** The CSR names exactly the branch's own QR host, nothing else. */
export function csrMatchesHost(csr: ParsedCsr, host: string): boolean {
  return (
    csr.dnsNames.length === 1 &&
    csr.dnsNames[0] === host &&
    (csr.commonName === null || csr.commonName.toLowerCase() === host)
  );
}

export interface GatewayCertificateIssuer {
  issue(host: string, csrDer: Buffer): Promise<string>;
}

interface Row {
  id: string;
  host: string;
  state: 'pending' | 'issued' | 'failed';
  certificate_pem: string | null;
  not_after: Date | null;
  error: string | null;
  requested_at: Date;
}

function view(row: Row | undefined) {
  if (!row) return { state: 'none' as const };
  return {
    state: row.state,
    host: row.host,
    certificate_pem: row.certificate_pem,
    not_after: row.not_after?.toISOString() ?? null,
    error: row.error,
    requested_at: row.requested_at.toISOString(),
  };
}

const reply = (status: number, body: object) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * The connector sends a CSR for its branch's QR host; the Cloud obtains a publicly trusted
 * certificate in the background and the connector collects the chain on a later call.
 */
export function gatewayCertificates({
  sql,
  authorize,
  issuer,
  domain,
}: {
  sql: Sql;
  authorize(request: Request): ConnectorIdentity | null | Promise<ConnectorIdentity | null>;
  issuer: GatewayCertificateIssuer | null;
  domain: string | null;
}) {
  const running = new Map<string, Promise<void>>();

  async function latest(tenantId: string, branchId: string) {
    const [row] = await sql<Row[]>`
      SELECT id, host, state, certificate_pem, not_after, error, requested_at FROM gateway_certificates
      WHERE tenant_id = ${tenantId} AND branch_id = ${branchId}
      ORDER BY requested_at DESC LIMIT 1`;
    return row;
  }

  function run(id: string, host: string, csr: Buffer) {
    if (running.has(id) || !issuer) return;
    const job = (async () => {
      try {
        const chain = await issuer.issue(host, csr);
        const leaf = new X509Certificate(chain);
        await sql`UPDATE gateway_certificates SET state = 'issued', certificate_pem = ${chain},
          not_after = ${new Date(leaf.validTo)}, finished_at = now() WHERE id = ${id} AND state = 'pending'`;
      } catch (error) {
        console.error('[gateway-cert] issuance failed', host, error);
        const code = ((error as { code?: string }).code ?? 'issuance_failed').slice(0, 80);
        await sql`UPDATE gateway_certificates SET state = 'failed', error = ${code}, finished_at = now()
          WHERE id = ${id} AND state = 'pending'`;
      } finally {
        running.delete(id);
      }
    })();
    running.set(id, job);
  }

  return new Elysia({ name: 'gateway-certificates' })
    .get('/api/v1/connectors/gateway-certificate', async ({ request }) => {
      const identity = await authorize(request);
      if (!identity) return reply(401, { error: 'unauthorized' });
      return reply(200, view(await latest(identity.tenantId, identity.branchId)));
    })
    .post(
      '/api/v1/connectors/gateway-certificate',
      async ({ request, body }) => {
        const identity = await authorize(request);
        if (!identity) return reply(401, { error: 'unauthorized' });
        if (!issuer || !domain) return reply(503, { error: 'gateway certificates are not configured' });
        const { tenantId, branchId } = identity;
        const [branch] = await sql<{ qr_host_label: string | null }[]>`
          SELECT qr_host_label FROM branches WHERE tenant_id = ${tenantId} AND id = ${branchId}`;
        if (!branch?.qr_host_label) return reply(409, { error: 'branch has no QR host', code: 'no_branch_host' });
        const host = `${branch.qr_host_label}.${domain}`;
        const der = Buffer.from(body.csr, 'base64');
        let parsed: ParsedCsr;
        try {
          parsed = parseCsr(der);
        } catch {
          return reply(400, { error: 'invalid csr', code: 'invalid_csr' });
        }
        if (!csrMatchesHost(parsed, host)) return reply(400, { error: 'csr must name only the branch QR host', code: 'csr_host_mismatch', host });

        const current = await latest(tenantId, branchId);
        if (current?.state === 'pending' && Date.now() - current.requested_at.getTime() < PENDING_STALE_MS) {
          return reply(200, view(current));
        }
        if (current?.state === 'pending') {
          await sql`UPDATE gateway_certificates SET state = 'failed', error = 'interrupted', finished_at = now()
            WHERE id = ${current.id} AND state = 'pending'`;
        }
        const [{ issued }] = await sql<{ issued: number }[]>`
          SELECT count(*)::int AS issued FROM gateway_certificates
          WHERE tenant_id = ${tenantId} AND branch_id = ${branchId} AND state = 'issued'
            AND requested_at > now() - interval '7 days'`;
        if (issued >= ISSUED_PER_WEEK) return reply(429, { error: 'too many certificates this week', code: 'rate_limited' });
        const [row] = await sql<Row[]>`
          INSERT INTO gateway_certificates (tenant_id, branch_id, host, csr, state)
          VALUES (${tenantId}, ${branchId}, ${host}, ${der}, 'pending')
          RETURNING id, host, state, certificate_pem, not_after, error, requested_at`;
        run(row.id, host, der);
        return reply(200, view(row));
      },
      { body: t.Object({ csr: t.String({ minLength: 100, maxLength: 6000 }) }) },
    );
}
