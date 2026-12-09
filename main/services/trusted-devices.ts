import type { Request, Response } from 'express';
import { createHash, randomBytes, randomInt, randomUUID } from 'crypto';
import { getDatabase } from '../db';
import { isRelayLoopbackActive } from '../lib/guest-qr';

export const DEVICE_COOKIE = 'flo_device';
const DEVICE_MAX_AGE_S = 400 * 86_400;
const LAST_SEEN_THROTTLE_MS = 10 * 60_000;
const CODE_TTL_MS = 10 * 60_000;
const CODE_LENGTH = 8;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_ACTIVE_CODES = 5;

export type PairedVia = 'password' | 'code';

export interface TrustedDevice {
  id: string;
  label: string;
  paired_by: string | null;
  paired_by_name: string | null;
  paired_via: PairedVia;
  created_at: string;
  last_seen_at: string | null;
}

let loopbackTrusted = true;
const lastSeenWrites = new Map<string, number>();
const pairingCodes = new Map<string, { userId: string; expiresAt: number }>();

/** Tests turn this off to act as a LAN device while still connecting over loopback. */
export function setLoopbackTrustedForTests(trusted: boolean): void {
  loopbackTrusted = trusted;
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 0 || part.slice(0, at).trim() !== name) continue;
    const value = part.slice(at + 1).trim();
    return /^[A-Za-z0-9_-]{20,100}$/.test(value) ? value : null;
  }
  return null;
}

/** The POS PC itself: a direct loopback connection that no proxy or relay forwarded. */
export function isDirectLoopback(req: Request): boolean {
  if (!loopbackTrusted || isRelayLoopbackActive()) return false;
  if (req.headers['x-forwarded-for'] || req.headers.forwarded) return false;
  const address = (req.socket?.remoteAddress ?? '').toLowerCase();
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function deviceIdFromCookie(req: Request): string | null {
  const token = readCookie(req, DEVICE_COOKIE);
  if (!token) return null;
  const row = getDatabase()
    .prepare('SELECT id FROM trusted_devices WHERE token_hash = ?')
    .get(hash(token)) as { id: string } | undefined;
  if (!row) return null;
  const now = Date.now();
  if (now - (lastSeenWrites.get(row.id) ?? 0) > LAST_SEEN_THROTTLE_MS) {
    lastSeenWrites.set(row.id, now);
    getDatabase()
      .prepare('UPDATE trusted_devices SET last_seen_at = ? WHERE id = ?')
      .run(new Date(now).toISOString(), row.id);
  }
  return row.id;
}

/** Staff devices may see the PIN picker and use PIN login; anyone else signs in with a password. */
export function isTrustedDevice(req: Request): boolean {
  try {
    return isDirectLoopback(req) || deviceIdFromCookie(req) !== null;
  } catch (error) {
    console.error('[Trusted devices] Lookup failed:', error);
    return false;
  }
}

function deviceLabel(req: Request): string {
  const agent = String(req.headers['user-agent'] ?? '');
  const platform = /iPhone|iPad/.test(agent)
    ? 'iOS'
    : /Android/.test(agent)
      ? 'Android'
      : /Windows/.test(agent)
        ? 'Windows'
        : /Macintosh/.test(agent)
          ? 'Mac'
          : /Linux/.test(agent)
            ? 'Linux'
            : '';
  const browser = /Edg\//.test(agent)
    ? 'Edge'
    : /Chrome\//.test(agent)
      ? 'Chrome'
      : /Firefox\//.test(agent)
        ? 'Firefox'
        : /Safari\//.test(agent)
          ? 'Safari'
          : '';
  const address = (req.socket?.remoteAddress ?? '').replace(/^::ffff:/, '');
  return [platform, browser, address].filter(Boolean).join(' · ').slice(0, 120);
}

/** Remembers this browser as a staff device. A no-op for the POS PC and already trusted devices. */
export function trustDevice(req: Request, res: Response, userId: string, via: PairedVia): void {
  try {
    if (isDirectLoopback(req) || deviceIdFromCookie(req)) return;
    const token = randomBytes(32).toString('base64url');
    getDatabase()
      .prepare(
        `INSERT INTO trusted_devices (id, token_hash, label, paired_by, paired_via, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), hash(token), deviceLabel(req), userId, via, new Date().toISOString());
    res.cookie(DEVICE_COOKIE, token, {
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
      maxAge: DEVICE_MAX_AGE_S * 1000,
      secure: req.secure,
    });
  } catch (error) {
    console.error('[Trusted devices] Could not remember the device:', error);
  }
}

function pruneCodes(now: number): void {
  for (const [key, entry] of pairingCodes) if (entry.expiresAt <= now) pairingCodes.delete(key);
}

/** A one-time code a manager shows on the POS to pair a device that has no password login. */
export function createPairingCode(userId: string, now = Date.now()) {
  pruneCodes(now);
  while (pairingCodes.size >= MAX_ACTIVE_CODES) {
    const oldest = pairingCodes.keys().next().value as string;
    pairingCodes.delete(oldest);
  }
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  pairingCodes.set(hash(code), { userId, expiresAt: now + CODE_TTL_MS });
  return { code, expires_at: new Date(now + CODE_TTL_MS).toISOString() };
}

export function normalizePairingCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.toUpperCase().replace(/[\s-]/g, '');
  return code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c))
    ? code
    : null;
}

/** Redeems a pairing code once; returns false for unknown, used, or expired codes. */
export function redeemPairingCode(req: Request, res: Response, raw: unknown, now = Date.now()) {
  const code = normalizePairingCode(raw);
  if (!code) return false;
  pruneCodes(now);
  const key = hash(code);
  const entry = pairingCodes.get(key);
  if (!entry) return false;
  pairingCodes.delete(key);
  trustDevice(req, res, entry.userId, 'code');
  return true;
}

export function clearPairingCodes(): void {
  pairingCodes.clear();
}

export function listTrustedDevices(): TrustedDevice[] {
  return getDatabase()
    .prepare(
      `SELECT d.id, d.label, d.paired_by, u.name AS paired_by_name, d.paired_via, d.created_at,
              d.last_seen_at
       FROM trusted_devices d LEFT JOIN users u ON u.id = d.paired_by
       ORDER BY COALESCE(d.last_seen_at, d.created_at) DESC`,
    )
    .all() as TrustedDevice[];
}

export function revokeTrustedDevice(id: string): boolean {
  lastSeenWrites.delete(id);
  return getDatabase().prepare('DELETE FROM trusted_devices WHERE id = ?').run(id).changes > 0;
}

export function revokeAllTrustedDevices(): number {
  lastSeenWrites.clear();
  return getDatabase().prepare('DELETE FROM trusted_devices').run().changes;
}

/** Shared handler for `POST /api/auth/pair-device` on every port. */
export function handlePairDevice(req: Request, res: Response): void {
  if (isTrustedDevice(req)) {
    res.json({ device_trusted: true });
    return;
  }
  if (!redeemPairingCode(req, res, req.body?.code)) {
    res
      .status(400)
      .json({ error: 'Invalid or expired pairing code', code: 'invalid_pairing_code' });
    return;
  }
  res.json({ device_trusted: true });
}

export function deviceNotPaired(res: Response): void {
  res.status(403).json({
    error: 'This device is not paired. Sign in with a password or a pairing code first.',
    code: 'device_not_paired',
  });
}
