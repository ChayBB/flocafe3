import { expect, test } from 'bun:test';
import { createHash, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { AcmeClient, type DnsChallengeSolver } from './acme';
import { csrMatchesHost, parseCsr } from './gateway-cert';

function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const length = body.length < 0x80 ? Buffer.from([body.length])
    : body.length < 0x100 ? Buffer.from([0x81, body.length]) : Buffer.from([0x82, body.length >> 8, body.length & 0xff]);
  return Buffer.concat([Buffer.from([tag]), length, body]);
}
function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const bytes = [a * 40 + b];
  for (const value of rest) {
    const chunk = [value & 0x7f];
    for (let v = value >> 7; v > 0; v >>= 7) chunk.unshift((v & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}
const seq = (...parts: Buffer[]) => tlv(0x30, ...parts);

function csr(key: { privateKey: KeyObject; publicKey: KeyObject }, names: string[], tamper = false): Buffer {
  const spki = key.publicKey.export({ type: 'spki', format: 'der' });
  const san = seq(...names.map((name) => tlv(0x82, Buffer.from(name))));
  const extensions = seq(seq(oid('2.5.29.17'), tlv(0x04, san)));
  const attributes = tlv(0xa0, seq(oid('1.2.840.113549.1.9.14'), tlv(0x31, extensions)));
  const subject = seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(names[0] ?? 'x')))));
  const info = seq(tlv(0x02, Buffer.from([0])), subject, spki, attributes);
  const signature = sign('sha256', tamper ? Buffer.concat([info, Buffer.from([0])]) : info, key.privateKey);
  return seq(info, seq(oid('1.2.840.10045.4.3.2')), tlv(0x03, Buffer.from([0]), signature));
}

const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

test('a CSR is accepted only when it is signed and names just the branch host', () => {
  const parsed = parseCsr(csr(key, ['qr-siam.aiwittaya.com']));
  expect(parsed.dnsNames).toEqual(['qr-siam.aiwittaya.com']);
  expect(csrMatchesHost(parsed, 'qr-siam.aiwittaya.com')).toBe(true);
  expect(csrMatchesHost(parsed, 'qr-other.aiwittaya.com')).toBe(false);
  expect(csrMatchesHost(parseCsr(csr(key, ['qr-siam.aiwittaya.com', 'order.aiwittaya.com'])), 'qr-siam.aiwittaya.com')).toBe(false);
  expect(() => parseCsr(csr(key, ['qr-siam.aiwittaya.com'], true))).toThrow();
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  expect(() => parseCsr(csr(rsa, ['qr-siam.aiwittaya.com']))).toThrow();
  expect(() => parseCsr(Buffer.from('not der'))).toThrow();
});

test('the ACME client answers DNS-01 and returns the issued chain', async () => {
  const account = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const base = 'https://acme.test';
  const calls: string[] = [];
  let authzPolls = 0;
  let finalizedCsr = '';
  const jwk = account.publicKey.export({ format: 'jwk' }) as Record<string, string>;
  const thumb = createHash('sha256').update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })).digest('base64url');
  const pem = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n';
  const fakeFetch = async (url: string, init?: RequestInit) => {
    const headers = { 'replay-nonce': `n${calls.length}` };
    if (url === `${base}/dir`) return Response.json({ newNonce: `${base}/nonce`, newAccount: `${base}/acct`, newOrder: `${base}/order` });
    if (url === `${base}/nonce`) return new Response(null, { headers });
    const jws = JSON.parse(String(init?.body));
    const header = JSON.parse(Buffer.from(jws.protected, 'base64url').toString());
    const publicKey = header.jwk ? createPublicKey({ key: header.jwk, format: 'jwk' }) : account.publicKey;
    expect(verify('sha256', Buffer.from(`${jws.protected}.${jws.payload}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(jws.signature, 'base64url'))).toBe(true);
    expect(header.url).toBe(url);
    calls.push(url);
    const payload = jws.payload ? JSON.parse(Buffer.from(jws.payload, 'base64url').toString()) : null;
    switch (url) {
      case `${base}/acct`: return new Response('{}', { status: 201, headers: { ...headers, location: `${base}/acct/1` } });
      case `${base}/order`: return Response.json({ authorizations: [`${base}/authz`], finalize: `${base}/fin` }, { status: 201, headers: { ...headers, location: `${base}/order/1` } });
      case `${base}/authz`: authzPolls++; return Response.json({ status: authzPolls > 2 ? 'valid' : 'pending', challenges: [{ type: 'dns-01', url: `${base}/chal`, token: 'tok' }] }, { headers });
      case `${base}/chal`: return Response.json({ status: 'processing' }, { headers });
      case `${base}/fin`: finalizedCsr = payload.csr; return Response.json({ status: 'processing' }, { headers });
      case `${base}/order/1`: return Response.json({ status: 'valid', certificate: `${base}/cert` }, { headers });
      case `${base}/cert`: return new Response(pem, { headers });
    }
    return new Response('not found', { status: 404 });
  };
  const published: string[] = [];
  const removed: string[] = [];
  const dns: DnsChallengeSolver = {
    set: async (name, value) => { published.push(`${name}=${value}`); return 'rec-1'; },
    remove: async (handle) => { removed.push(handle); },
    propagated: async () => undefined,
  };
  const client = new AcmeClient(`${base}/dir`, account.privateKey, null, { fetch: fakeFetch, sleep: async () => undefined });
  const der = csr(key, ['qr-siam.aiwittaya.com']);
  expect(await client.issue('qr-siam.aiwittaya.com', der, dns)).toBe(pem);
  const expected = createHash('sha256').update(`tok.${thumb}`).digest('base64url');
  expect(published).toEqual([`_acme-challenge.qr-siam.aiwittaya.com=${expected}`]);
  expect(removed).toEqual(['rec-1']);
  expect(finalizedCsr).toBe(der.toString('base64url'));
  expect(calls[0]).toBe(`${base}/acct`);
});
