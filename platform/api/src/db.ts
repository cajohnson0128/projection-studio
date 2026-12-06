// Storage. One small interface with two adapters so the same code runs on:
//  - SQLite (built into Node): development, tests, and a single-firm copy on one machine;
//  - Postgres: the hosted site (one database for one firm, or many firms in one database).
// SQL is written once with `?` placeholders and a portable subset (TEXT/INTEGER, ISO timestamps,
// JSON kept as text). Every table that holds firm data has firm_id, and every query in repo.ts filters on it.
import fs from 'node:fs';
import path from 'node:path';

export type Row = Record<string, any>;
export interface Db {
  readonly kind: 'sqlite' | 'postgres';
  all(sql: string, params?: unknown[]): Promise<Row[]>;
  get(sql: string, params?: unknown[]): Promise<Row | undefined>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  exec(sql: string): Promise<void>;
  /** Runs fn inside one transaction; everything or nothing. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const SCHEMA = fs.readFileSync(path.join(import.meta.dirname, 'schema.sql'), 'utf8');

export async function openSqlite(file = ':memory:'): Promise<Db> {
  const { DatabaseSync } = await import('node:sqlite');
  const h = new DatabaseSync(file);
  h.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  let depth = 0;
  const norm = (p: unknown[] = []) => p.map(v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v)) as any[];
  const db: Db = {
    kind: 'sqlite',
    async all(sql, p) { return h.prepare(sql).all(...norm(p)) as Row[]; },
    async get(sql, p) { return h.prepare(sql).get(...norm(p)) as Row | undefined; },
    async run(sql, p) { const r = h.prepare(sql).run(...norm(p)); return { changes: Number(r.changes) }; },
    async exec(sql) { h.exec(sql); },
    async tx(fn) {
      // node:sqlite is synchronous and single-connection; nested calls join the outer transaction.
      if (depth > 0) return fn(db);
      depth++; h.exec('BEGIN IMMEDIATE');
      try { const out = await fn(db); h.exec('COMMIT'); return out; }
      catch (e) { h.exec('ROLLBACK'); throw e; }
      finally { depth--; }
    },
    async close() { h.close(); },
  };
  await migrate(db);
  return db;
}

export async function openPostgres(url: string): Promise<Db> {
  const pg: any = (await import('pg')).default;
  const pool = new pg.Pool({ connectionString: url, max: 10, ssl: /sslmode=require|render\.com/.test(url) ? { rejectUnauthorized: false } : undefined });
  const conv = (sql: string) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
  const norm = (p: unknown[] = []) => p.map(v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
  const wrap = (q: (text: string, values?: unknown[]) => Promise<any>): Omit<Db, 'tx' | 'close'> => ({
    kind: 'postgres',
    async all(sql, p) { return (await q(conv(sql), norm(p))).rows; },
    async get(sql, p) { return (await q(conv(sql), norm(p))).rows[0]; },
    async run(sql, p) { return { changes: (await q(conv(sql), norm(p))).rowCount ?? 0 }; },
    async exec(sql) { await q(sql); },
  });
  const db: Db = {
    ...wrap((t, v) => pool.query(t, v)),
    async tx(fn) {
      const c = await pool.connect();
      const inner: Db = { ...wrap((t, v) => c.query(t, v)), tx: f => f(inner), close: async () => {} };
      try { await c.query('BEGIN'); const out = await fn(inner); await c.query('COMMIT'); return out; }
      catch (e) { await c.query('ROLLBACK'); throw e; }
      finally { c.release(); }
    },
    async close() { await pool.end(); },
  };
  await migrate(db);
  return db;
}

/** DATABASE_URL=postgres://… for Postgres; otherwise a SQLite file (or memory). */
export function openDb(url = process.env.DATABASE_URL || ''): Promise<Db> {
  if (/^postgres(ql)?:\/\//.test(url)) return openPostgres(url);
  const file = url.replace(/^sqlite:/, '') || ':memory:';
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  return openSqlite(file);
}
/** Where the server and set-up commands keep data when DATABASE_URL is not set. */
export const defaultDbUrl = () => process.env.DATABASE_URL || 'sqlite:data/platform.db';

async function migrate(db: Db) {
  // Statements are idempotent (CREATE … IF NOT EXISTS); schema_version records what ran.
  for (const stmt of SCHEMA.split(/;\s*\n/).map(s => s.replace(/--.*$/gm, '').trim()).filter(Boolean)) await db.exec(stmt);
}
