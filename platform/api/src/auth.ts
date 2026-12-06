// Sign-in for people (email + password now; the firm's own single sign-on can be added later without
// changing the rest) and API keys for systems. Secrets are stored only as hashes.
import crypto from 'node:crypto';
import type { Db } from './db.ts';
import { HttpError } from './errors.ts';

export type Role = 'admin' | 'analyst' | 'viewer';
export interface Principal { firmId: string; actor: string; role: Role; kind: 'user' | 'key'; userId?: string; keyId?: string }

const RANK: Record<Role, number> = { viewer: 1, analyst: 2, admin: 3 };
export const can = (p: Principal, need: Role) => RANK[p.role] >= RANK[need];
export const ROLES: Role[] = ['admin', 'analyst', 'viewer'];

export const now = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16), h = crypto.scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${h.toString('hex')}`;
}
export function checkPassword(pw: string, stored: string | null): boolean {
  if (!stored) return false;
  const [alg, s, h] = stored.split('$'); if (alg !== 'scrypt' || !s || !h) return false;
  const got = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 32, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(got, Buffer.from(h, 'hex'));
}
export function passwordProblem(pw: unknown): string | null {
  if (typeof pw !== 'string' || pw.length < 12) return 'Password must be at least 12 characters.';
  return null;
}

const SESSION_HOURS = 12;
export async function startSession(db: Db, userId: string, firmId: string): Promise<{ token: string; expires: string }> {
  const token = 'ses_' + crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_HOURS * 3600e3).toISOString();
  await db.run('INSERT INTO sessions (token_hash, user_id, firm_id, created_at, expires_at) VALUES (?,?,?,?,?)', [sha(token), userId, firmId, now(), expires]);
  return { token, expires };
}
export async function endSession(db: Db, token: string) { await db.run('DELETE FROM sessions WHERE token_hash = ?', [sha(token)]); }

/** New key: `iak_<prefix>_<secret>`. The full key is returned once and never stored. */
export async function createApiKey(db: Db, firmId: string, name: string, role: Role, createdBy: string) {
  if (role === 'admin') throw new HttpError(400, 'System keys cannot have the admin role.');
  if (!['analyst', 'viewer'].includes(role)) throw new HttpError(400, 'Key role must be analyst or viewer.');
  const id = newId(), prefix = crypto.randomBytes(6).toString('hex'), secret = crypto.randomBytes(32).toString('base64url');
  await db.run('INSERT INTO api_keys (id, firm_id, name, prefix, key_hash, role, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
    [id, firmId, name, prefix, sha(secret), role, createdBy, now()]);
  return { id, name, role, prefix, key: `iak_${prefix}_${secret}` };
}

/** Works out who is calling from the Authorization header (Bearer session token or API key) or the session cookie. */
export async function authenticate(db: Db, authz: string | undefined, cookie: string | undefined): Promise<Principal | null> {
  let tok = /^Bearer\s+(\S+)$/i.exec(authz || '')?.[1];
  if (!tok && cookie) tok = /(?:^|;\s*)ia_session=([^;]+)/.exec(cookie)?.[1];
  if (!tok) return null;
  if (tok.startsWith('iak_')) {
    const m = /^iak_([0-9a-f]{12})_(.+)$/.exec(tok); if (!m) return null;
    const k = await db.get('SELECT * FROM api_keys WHERE prefix = ? AND revoked_at IS NULL', [m[1]]);
    if (!k || !crypto.timingSafeEqual(Buffer.from(sha(m[2])), Buffer.from(k.key_hash))) return null;
    await db.run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', [now(), k.id]);
    return { firmId: k.firm_id, actor: `key:${k.name}`, role: k.role, kind: 'key', keyId: k.id };
  }
  if (tok.startsWith('ses_')) {
    const s = await db.get('SELECT s.firm_id, s.expires_at, u.id, u.email, u.role, u.disabled FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?', [sha(tok)]);
    if (!s || s.disabled || s.expires_at < now()) return null;
    return { firmId: s.firm_id, actor: s.email, role: s.role, kind: 'user', userId: s.id };
  }
  return null;
}
