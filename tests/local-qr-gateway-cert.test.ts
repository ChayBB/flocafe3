/**
 * Local QR gateway certificate: key and CSR made on the POS, chain collected from the Cloud,
 * stored with the key encrypted, and the certificate renewed before it expires.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/local-qr-gateway-cert.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-local-qr-cert-'));

const cloud: {
  requests: Buffer[];
  reads: number;
  respond: (csr: Buffer | null) => unknown;
} = { requests: [], reads: 0, respond: () => ({ state: 'none' }) };

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  const loaded = originalLoad.apply(this, arguments as any);
  if (/qr-cloud[\\/]client$/.test(request) || request === './client') {
    if (loaded && typeof loaded.requestConnectorGatewayCertificate === 'function') {
      return {
        ...loaded,
        requestConnectorGatewayCertificate: async (_options: unknown, csr: Buffer) => {
          cloud.requests.push(csr);
          return cloud.respond(csr);
        },
        readConnectorGatewayCertificate: async () => {
          cloud.reads++;
          return cloud.respond(null);
        },
      };
    }
  }
  return loaded;
};
process.env.FLO_QR_CLOUD_DIR = path.join(testDir, 'qr-cloud');
process.env.FLO_QR_GATEWAY_CERT_DIR = path.join(testDir, 'qr-gateway');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-local-qr-cert';
delete process.env.FLO_LOCAL_QR_GATEWAY_PORT;

const {
  initTestDb,
  assertEqualOrThrow,
  assertOrThrow,
  closeDatabase,
} = require('./helpers/test-setup');
const { upsertSettings } = require('../main/db');
const { openInbox, closeInbox } = require('../main/services/qr-cloud/inbox');
const x509 = require('../main/security/lan-tls/x509');

const CLOUD = 'https://order.example.test';
const HOST = 'qr-siam.example.test';
const KEY = '11111111-1111-4111-8111-111111111111';
const P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107', 'hex');

function publicKeyOf(csr: Buffer) {
  const at = csr.indexOf(P256_SPKI_PREFIX);
  assertOrThrow(at > 0, 'the CSR carries a P-256 public key');
  return crypto.createPublicKey({ key: csr.subarray(at, at + 91), format: 'der', type: 'spki' });
}

async function main() {
  console.log('Local QR gateway certificate');
  console.log('='.repeat(60));
  initTestDb();
  upsertSettings({
    currency: 'THB',
    qr_cloud_url: CLOUD,
    qr_cloud_mode: 'integrated',
    qr_cloud_enabled: '0',
  });
  const gatewayCert = require('../main/services/qr-cloud/gateway-cert');
  gatewayCert.setGatewaySecretStorage({
    isAvailable: () => true,
    encrypt: (plain: string) => Buffer.from(`sealed:${Buffer.from(plain).toString('base64')}`),
    decrypt: (sealed: Buffer) => Buffer.from(sealed.toString().slice(7), 'base64').toString(),
  });

  const caKeys = x509.generateKeyPair();
  const ca = x509.issueCaCertificate(caKeys, { commonName: 'Test CA', organization: 'Test' });
  const sign = (csr: Buffer, host = HOST) =>
    x509.issueLeafCertificate(
      { publicKey: publicKeyOf(csr), privateKey: caKeys.privateKey },
      { dnsNames: [host], ipAddresses: [], commonName: host },
      { certificateDer: ca.der, privateKey: caKeys.privateKey },
    ).pem + ca.pem;

  try {
    assertEqualOrThrow(
      await gatewayCert.syncGatewayCertificate(),
      'no_host',
      'no branch host, no request',
    );
    assertEqualOrThrow(cloud.requests.length, 0, 'nothing is sent without a branch host');

    openInbox()
      .prepare(
        'INSERT INTO table_qr_links (cloud_url, pos_table_id, url, expires_at) VALUES (?, ?, ?, ?)',
      )
      .run(CLOUD, 'tb-1', `https://${HOST}/#table=${KEY}`, '9999-12-31T00:00:00Z');

    cloud.respond = (csr) =>
      csr ? { state: 'pending', host: HOST } : { state: 'pending', host: HOST };
    assertEqualOrThrow(
      await gatewayCert.syncGatewayCertificate(),
      'pending',
      'a CSR is sent and waits',
    );
    assertEqualOrThrow(cloud.requests.length, 1, 'exactly one CSR went to the Cloud');
    const csr = cloud.requests[0];
    assertOrThrow(csr.includes(Buffer.from(HOST)), 'the CSR names the branch host');
    assertOrThrow(
      !csr.toString('latin1').includes('PRIVATE KEY'),
      'the CSR carries no private key',
    );
    const stored = fs.readFileSync(path.join(testDir, 'qr-gateway', 'pending-key.enc'), 'utf8');
    assertOrThrow(
      stored.startsWith('sealed:') && !stored.includes('BEGIN'),
      'the key is kept encrypted',
    );
    assertEqualOrThrow(
      gatewayCert.gatewayCertificateStatus().state,
      'pending',
      'status shows pending',
    );

    const otherKey = x509.generateKeyPair();
    const wrongChain =
      x509.issueLeafCertificate(
        otherKey,
        { dnsNames: [HOST], ipAddresses: [], commonName: HOST },
        { certificateDer: ca.der, privateKey: caKeys.privateKey },
      ).pem + ca.pem;
    cloud.respond = (incoming) =>
      incoming
        ? { state: 'pending', host: HOST }
        : { state: 'issued', host: HOST, certificate_pem: wrongChain };
    assertEqualOrThrow(
      await gatewayCert.syncGatewayCertificate(),
      'pending',
      'a chain for another key is not installed',
    );
    assertEqualOrThrow(gatewayCert.readGatewayCertificate(HOST), null, 'and nothing is installed');

    const latest = () => cloud.requests[cloud.requests.length - 1];
    cloud.respond = (incoming) =>
      incoming
        ? { state: 'pending', host: HOST }
        : { state: 'issued', host: HOST, certificate_pem: sign(latest()) };
    assertEqualOrThrow(
      await gatewayCert.syncGatewayCertificate(),
      'installed',
      'the matching chain is installed',
    );
    const installed = gatewayCert.readGatewayCertificate(HOST);
    assertOrThrow(installed !== null, 'the installed certificate is readable');
    assertEqualOrThrow(
      gatewayCert.readGatewayCertificate('qr-other.example.test'),
      null,
      'it covers only its host',
    );
    assertEqualOrThrow(
      gatewayCert.gatewayCertificateStatus().state,
      'installed',
      'status shows installed',
    );
    assertOrThrow(
      !fs.existsSync(path.join(testDir, 'qr-gateway', 'pending-key.enc')),
      'the pending key is promoted',
    );

    const before = cloud.requests.length + cloud.reads;
    assertEqualOrThrow(
      await gatewayCert.syncGatewayCertificate(),
      'current',
      'a fresh certificate is left alone',
    );
    assertEqualOrThrow(cloud.requests.length + cloud.reads, before, 'without calling the Cloud');
  } finally {
    closeInbox();
    closeDatabase();
    Module._load = originalLoad;
  }
  console.log('All local QR gateway certificate checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
