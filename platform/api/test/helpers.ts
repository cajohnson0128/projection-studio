// Test helpers: an API on a free port over an in-memory database, a small client, and firm set-up.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb, type Db } from '../src/db.ts';
import { createApp } from '../src/server.ts';
import { createFirm } from '../src/store.ts';
import { hashPassword, newId, now } from '../src/auth.ts';

export const PW = 'correct horse battery staple';
/** In-memory SQLite by default; set TEST_POSTGRES=postgres://…/postgres to run the same tests on a fresh Postgres database. */
export async function startApi() {
  let url = ':memory:', drop = async () => {};
  if (process.env.TEST_POSTGRES) {
    const pg: any = (await import('pg')).default, name = `t_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const admin = new pg.Client({ connectionString: process.env.TEST_POSTGRES }); await admin.connect(); await admin.query(`CREATE DATABASE ${name}`); await admin.end();
    const u = new URL(process.env.TEST_POSTGRES); u.pathname = '/' + name; url = u.toString();
    drop = async () => { const a = new pg.Client({ connectionString: process.env.TEST_POSTGRES }); await a.connect(); await a.query(`DROP DATABASE ${name}`); await a.end(); };
  }
  const db = await openDb(url);
  const srv = http.createServer(createApp(db));
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { db, base, stop: async () => { srv.close(); await db.close(); await drop(); } };
}
export async function addFirm(db: Db, slug: string, settings: Record<string, unknown> = {}) {
  const f = await createFirm(db, slug, `Firm ${slug}`, settings);
  const email = `admin@${slug}.example`;
  await db.run('INSERT INTO users (id, firm_id, email, name, role, pw_hash, created_at) VALUES (?,?,?,?,?,?,?)', [newId(), f.id, email, 'Admin', 'admin', hashPassword(PW), now()]);
  return { ...f, email };
}
export function client(base: string, token?: string) {
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(typeof body === 'string' ? { 'content-type': 'text/plain' } : body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: typeof body === 'string' ? body : body !== undefined ? JSON.stringify(body) : undefined });
    const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : null, headers: r.headers };
  };
  return { call, get: (p: string) => call('GET', p), post: (p: string, b?: unknown, h?: Record<string, string>) => call('POST', p, b, h), put: (p: string, b?: unknown, h?: Record<string, string>) => call('PUT', p, b, h), patch: (p: string, b?: unknown) => call('PATCH', p, b), del: (p: string) => call('DELETE', p) };
}
export async function login(base: string, email: string, password = PW) {
  const r = await client(base).post('/v1/auth/login', { email, password });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(r.body)}`);
  return client(base, r.body.token);
}
/** Deep compare with relative tolerance on numbers; first few differences. */
export function diff(a: any, b: any, at = '', out: string[] = [], tol = 1e-9): string[] {
  if (out.length > 8) return out;
  if (typeof b === 'number' || typeof a === 'number') { if (!(typeof a === 'number' && typeof b === 'number' && (a === b || Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * tol)))) out.push(`${at}: ${a} vs ${b}`); return out; }
  if (b === null || typeof b !== 'object') { if (a !== b && !(a == null && b == null)) out.push(`${at}: ${JSON.stringify(a)?.slice(0, 60)} vs ${JSON.stringify(b)?.slice(0, 60)}`); return out; }
  if (a == null || typeof a !== 'object') { out.push(`${at}: missing`); return out; }
  for (const k of Object.keys(b)) diff(a[k], b[k], at + '.' + k, out, tol);
  return out;
}
