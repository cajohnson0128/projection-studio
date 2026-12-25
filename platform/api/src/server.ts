// The API. Plain Node http (no framework), JSON in and out, every route behind sign-in or an API key
// except health, sign-in and this API's own description. The caller's firm comes from their sign-in,
// never from the request, so a caller cannot reach another firm's data by changing a URL.
import http from 'node:http';
import { CASH_LINES, TIMING_PRESETS, MONTHS } from '../../engine/src/monthly.ts';
import type { Db } from './db.ts';
import { authenticate, can, checkPassword, createApiKey, endSession, hashPassword, newId, now, passwordProblem, ROLES, startSession, type Principal, type Role } from './auth.ts';
import * as S from './store.ts';
import { HttpError } from './store.ts';
import { FIRM_DATA_KINDS } from './firmdata.ts';
import { CONNECTORS } from './connectors/index.ts';
import { toJson } from './json.ts';
import { ENGINE_VERSION, RUN_TYPES, DEFAULT_SETTINGS, runAndSave, type RunRequest } from './runs.ts';

export const API_VERSION = '0.1.0';
const LABEL = 'Prototype, not for client use.';
const MAX_BODY = 8 * 1024 * 1024;

interface Ctx { p: Principal; params: Record<string, string>; q: URLSearchParams; body: () => Promise<any>; raw: () => Promise<string>; ip: string }
interface Route { method: string; path: string; role: Role | null; tag: string; summary: string; body?: string; h: (c: Ctx & { p: any }) => Promise<any> }

export interface AppOptions { allowOrigins?: string[]; trustProxy?: boolean }

export function createApp(db: Db, opt: AppOptions = {}) {
  const fails = new Map<string, { n: number; until: number }>();
  const tooMany = (k: string) => { const f = fails.get(k); return !!f && f.n >= 5 && f.until > Date.now(); };
  const fail = (k: string) => { const f = fails.get(k); const n = f && f.until > Date.now() ? f.n + 1 : 1; fails.set(k, { n, until: Date.now() + 15 * 60e3 }); };
  const firmSettings = async (firmId: string) => (await S.getFirm(db, firmId))?.settings || {};
  const twoPeople = async (firmId: string) => (await firmSettings(firmId)).twoPersonApproval !== false;
  const int = (v: string | null, d?: number) => (v == null || v === '' ? d : Number.isInteger(+v) && +v > 0 ? +v : (() => { throw new HttpError(400, `"${v}" is not a whole number.`); })());

  const routes: Route[] = [
    // ---- service --------------------------------------------------------------------------------
    { method: 'GET', path: '/v1/health', role: null, tag: 'Service', summary: 'Service is up', h: async () => ({ ok: true, api: API_VERSION, engine: ENGINE_VERSION, db: db.kind }) },
    { method: 'GET', path: '/v1/openapi.json', role: null, tag: 'Service', summary: 'This API described in OpenAPI 3.1', h: async () => openapi(routes) },

    // ---- sign-in --------------------------------------------------------------------------------
    { method: 'POST', path: '/v1/auth/login', role: null, tag: 'Sign-in', summary: 'Sign in with email and password; returns a session token (also set as a cookie)', body: '{email, password}',
      h: async c => {
        const b = await c.body(), email = String(b?.email || '').toLowerCase().trim(), k = `${email}|${c.ip}`;
        if (tooMany(k)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
        const u = await db.get('SELECT * FROM users WHERE email = ?', [email]);
        if (!u || u.disabled || !checkPassword(String(b?.password || ''), u.pw_hash)) { fail(k); await S.audit(db, u?.firm_id ?? null, email || '?', 'auth.fail', c.ip); throw new HttpError(401, 'Email or password is not right.'); }
        fails.delete(k);
        const s = await startSession(db, u.id, u.firm_id); await S.audit(db, u.firm_id, email, 'auth.login', c.ip);
        return { __cookie: s, token: s.token, expires: s.expires, user: { email: u.email, name: u.name, role: u.role } };
      } },
    { method: 'POST', path: '/v1/auth/logout', role: 'viewer', tag: 'Sign-in', summary: 'End this session', h: async c => ({ __logout: true }) },
    { method: 'GET', path: '/v1/me', role: 'viewer', tag: 'Sign-in', summary: 'Who is calling, their firm and role',
      h: async c => { const f = await S.getFirm(db, c.p.firmId); return { actor: c.p.actor, role: c.p.role, kind: c.p.kind, firm: f && { slug: f.slug, name: f.name } }; } },

    // ---- firm, people and system keys -----------------------------------------------------------
    { method: 'GET', path: '/v1/firm', role: 'viewer', tag: 'Firm', summary: 'The firm and its settings (wording, product name, disclosures, approval rules)', h: async c => S.getFirm(db, c.p.firmId) },
    { method: 'PATCH', path: '/v1/firm/settings', role: 'admin', tag: 'Firm', summary: 'Change firm settings', body: '{providerName?, productName?, disclosures?, twoPersonApproval?, …}',
      h: async c => { const b = await c.body(); if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'Send an object of settings.'); const f = await S.updateFirmSettings(db, c.p.firmId, b); await S.audit(db, c.p.firmId, c.p.actor, 'firm.settings', '', Object.keys(b)); return f; } },
    { method: 'GET', path: '/v1/users', role: 'admin', tag: 'Firm', summary: 'People at this firm', h: async c => db.all('SELECT id, email, name, role, disabled, created_at FROM users WHERE firm_id = ? ORDER BY email', [c.p.firmId]) },
    { method: 'POST', path: '/v1/users', role: 'admin', tag: 'Firm', summary: 'Add a person', body: '{email, name, role, password}',
      h: async c => {
        const b = await c.body(), email = String(b?.email || '').toLowerCase().trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'A valid email is required.');
        if (!ROLES.includes(b?.role)) throw new HttpError(400, `Role must be one of ${ROLES.join(', ')}.`);
        const pp = passwordProblem(b?.password); if (pp) throw new HttpError(400, pp);
        if (await db.get('SELECT 1 FROM users WHERE email = ?', [email])) throw new HttpError(409, 'That email already has an account.');
        const id = newId(); await db.run('INSERT INTO users (id, firm_id, email, name, role, pw_hash, created_at) VALUES (?,?,?,?,?,?,?)', [id, c.p.firmId, email, String(b.name || ''), b.role, hashPassword(b.password), now()]);
        await S.audit(db, c.p.firmId, c.p.actor, 'user.add', email, { role: b.role }); return { id, email, role: b.role };
      } },
    { method: 'PATCH', path: '/v1/users/:id', role: 'admin', tag: 'Firm', summary: 'Change a person\'s role or turn their access off', body: '{role?, disabled?}',
      h: async c => {
        const b = await c.body(), u = await db.get('SELECT * FROM users WHERE id = ? AND firm_id = ?', [c.params.id, c.p.firmId]);
        if (!u) throw new HttpError(404, 'No such person at this firm.');
        if (b.role != null && !ROLES.includes(b.role)) throw new HttpError(400, `Role must be one of ${ROLES.join(', ')}.`);
        await db.run('UPDATE users SET role = ?, disabled = ? WHERE id = ? AND firm_id = ?', [b.role ?? u.role, b.disabled != null ? (b.disabled ? 1 : 0) : u.disabled, u.id, c.p.firmId]);
        if (b.disabled) await db.run('DELETE FROM sessions WHERE user_id = ?', [u.id]);
        await S.audit(db, c.p.firmId, c.p.actor, 'user.change', u.email, b); return { id: u.id, ok: true };
      } },
    { method: 'GET', path: '/v1/api-keys', role: 'admin', tag: 'Firm', summary: 'System keys (secrets are never shown again)', h: async c => db.all('SELECT id, name, prefix, role, created_by, created_at, last_used_at, revoked_at FROM api_keys WHERE firm_id = ? ORDER BY created_at DESC', [c.p.firmId]) },
    { method: 'POST', path: '/v1/api-keys', role: 'admin', tag: 'Firm', summary: 'Create a key for a system (e.g. the firm\'s CRM or data warehouse); the key is shown once', body: '{name, role: analyst|viewer}',
      h: async c => { const b = await c.body(); if (!b?.name) throw new HttpError(400, 'Name the key after the system that will use it.'); const k = await createApiKey(db, c.p.firmId, String(b.name), b.role || 'viewer', c.p.actor); await S.audit(db, c.p.firmId, c.p.actor, 'key.create', k.prefix, { role: k.role }); return k; } },
    { method: 'DELETE', path: '/v1/api-keys/:id', role: 'admin', tag: 'Firm', summary: 'Revoke a key',
      h: async c => { const r = await db.run('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND firm_id = ? AND revoked_at IS NULL', [now(), c.params.id, c.p.firmId]); if (!r.changes) throw new HttpError(404, 'No such active key.'); await S.audit(db, c.p.firmId, c.p.actor, 'key.revoke', c.params.id); return { ok: true }; } },
    { method: 'GET', path: '/v1/audit', role: 'admin', tag: 'Firm', summary: 'Who did what, newest first (?limit=)',
      h: async c => (await db.all('SELECT actor, action, target, detail, at FROM audit_log WHERE firm_id = ? ORDER BY at DESC LIMIT ?', [c.p.firmId, Math.min(int(c.q.get('limit'), 200)!, 1000)])).map(r => ({ ...r, detail: JSON.parse(r.detail) })) },

    // ---- clients and proposals ------------------------------------------------------------------
    { method: 'GET', path: '/v1/clients', role: 'viewer', tag: 'Clients', summary: 'Clients and prospects', h: async c => S.listRecords(db, c.p.firmId, 'client') },
    { method: 'GET', path: '/v1/clients/:key', role: 'viewer', tag: 'Clients', summary: 'One client record (?version= for an earlier one)', h: async c => must(await S.getRecord(db, c.p.firmId, 'client', c.params.key, int(c.q.get('version'))), 'client') },
    { method: 'PUT', path: '/v1/clients/:key', role: 'analyst', tag: 'Clients', summary: 'Save a client record (new version). Send If-Match: <version> to avoid overwriting someone else', body: 'client record',
      h: async c => S.putRecord(db, c.p.firmId, 'client', c.params.key, await c.body(), c.p.actor, { ifVersion: c.params.ifMatch ? +c.params.ifMatch : undefined, source: c.p.kind === 'key' ? `api:${c.p.actor}` : 'manual' }) },
    { method: 'DELETE', path: '/v1/clients/:key', role: 'analyst', tag: 'Clients', summary: 'Remove a client (versions are kept)', h: async c => { await S.deleteRecord(db, c.p.firmId, 'client', c.params.key, c.p.actor); return { ok: true }; } },
    { method: 'GET', path: '/v1/clients/:key/versions', role: 'viewer', tag: 'Clients', summary: 'Saved versions of a client record', h: async c => S.recordVersions(db, c.p.firmId, 'client', c.params.key) },
    { method: 'GET', path: '/v1/clients/:key/proposal', role: 'viewer', tag: 'Clients', summary: 'The client\'s portfolio proposal and holdings', h: async c => must(await S.getRecord(db, c.p.firmId, 'proposal', c.params.key, int(c.q.get('version'))), 'proposal') },
    { method: 'PUT', path: '/v1/clients/:key/proposal', role: 'analyst', tag: 'Clients', summary: 'Save the portfolio proposal and holdings (new version)', body: 'proposal record',
      h: async c => {
        const b = await c.body(); if (!b || typeof b.cma !== 'string' || !Array.isArray(b.W)) throw new HttpError(400, 'A proposal needs cma (set id) and W (allocations).');
        if (!(await S.getRecord(db, c.p.firmId, 'client', c.params.key))) throw new HttpError(404, `No client ${c.params.key}; save the client first.`);
        return S.putRecord(db, c.p.firmId, 'proposal', c.params.key, b, c.p.actor, { ifVersion: c.params.ifMatch ? +c.params.ifMatch : undefined, source: c.p.kind === 'key' ? `api:${c.p.actor}` : 'manual' });
      } },

    // ---- runs -----------------------------------------------------------------------------------
    { method: 'POST', path: '/v1/clients/:key/runs', role: 'viewer', tag: 'Runs', summary: `Run the engine on a client: ${RUN_TYPES.join(', ')}. Saved with the versions used (?save=false to skip saving)`, body: '{type, settings?, overrides?, montecarlo?, ladder? (rung policies: {stress, operating:{basis, days|months|amount}, opReserve:{…}, strategic:{…}}), cash? (monthly timing: {fyStart, timing:{line: pattern or 12 weights Jan–Dec}, actuals, restricted}), year?, stress?, portfolio?}',
      h: async c => {
        const b = (await c.body()) as RunRequest; if (!b || !RUN_TYPES.includes(b.type)) throw new HttpError(400, `type must be one of ${RUN_TYPES.join(', ')}.`);
        if (!(await S.getRecord(db, c.p.firmId, 'client', c.params.key))) throw new HttpError(404, `No client ${c.params.key}.`);
        return runAndSave(db, c.p.firmId, c.params.key, b, c.p.actor, c.q.get('save') !== 'false');
      } },
    { method: 'GET', path: '/v1/clients/:key/runs', role: 'viewer', tag: 'Runs', summary: 'Saved runs for a client, newest first', h: async c => S.listRuns(db, c.p.firmId, c.params.key) },
    { method: 'GET', path: '/v1/runs/:id', role: 'viewer', tag: 'Runs', summary: 'One saved run with its inputs and result', h: async c => ({ ...must(await S.getRun(db, c.p.firmId, c.params.id), 'run'), label: LABEL }) },
    { method: 'GET', path: '/v1/defaults/settings', role: 'viewer', tag: 'Runs', summary: 'Starting settings a run uses when none are given', h: async () => DEFAULT_SETTINGS },

    { method: 'GET', path: '/v1/defaults/cash-timing', role: 'viewer', tag: 'Runs', summary: 'Lines and ready-made patterns for monthly cash timing', h: async () => ({ lines: CASH_LINES, patterns: TIMING_PRESETS, months: MONTHS }) },

    // ---- firm market data -----------------------------------------------------------------------
    { method: 'GET', path: '/v1/firm-data', role: 'viewer', tag: 'Firm data', summary: 'Every kind of firm market data, its versions and status',
      h: async c => ({ kinds: Object.fromEntries(Object.entries(FIRM_DATA_KINDS).map(([k, v]) => [k, { title: v.title, required: v.required }])), versions: await S.listFirmData(db, c.p.firmId) }) },
    { method: 'GET', path: '/v1/firm-data/:kind', role: 'viewer', tag: 'Firm data', summary: 'The approved version in use (?version= for any version)', h: async c => must(await S.getFirmData(db, c.p.firmId, c.params.kind, int(c.q.get('version'))), 'approved version') },
    { method: 'POST', path: '/v1/firm-data/:kind', role: 'analyst', tag: 'Firm data', summary: 'Upload a new draft; it is checked and waits for approval', body: '{data, asOf?, note?}',
      h: async c => { const b = await c.body(); return S.draftFirmData(db, c.p.firmId, c.params.kind, b?.data, c.p.actor, { asOf: b?.asOf, note: b?.note, source: c.p.kind === 'key' ? `api:${c.p.actor}` : 'manual' }); } },
    { method: 'POST', path: '/v1/firm-data/:kind/versions/:version/approve', role: 'admin', tag: 'Firm data', summary: 'Approve a draft (a second person, when the firm requires it)',
      h: async c => S.decideFirmData(db, c.p.firmId, c.params.kind, int(c.params.version)!, true, c.p.actor, await twoPeople(c.p.firmId)) },
    { method: 'POST', path: '/v1/firm-data/:kind/versions/:version/reject', role: 'admin', tag: 'Firm data', summary: 'Reject a draft',
      h: async c => S.decideFirmData(db, c.p.firmId, c.params.kind, int(c.params.version)!, false, c.p.actor, false) },

    // ---- connectors -----------------------------------------------------------------------------
    { method: 'GET', path: '/v1/connectors', role: 'viewer', tag: 'Connectors', summary: 'Ways to bring data in, and what each expects',
      h: async () => Object.values(CONNECTORS).map(({ id, title, dataKind, format, help }) => ({ id, title, dataKind, format, help, endpoint: `/v1/imports/${id}` })) },
    { method: 'POST', path: '/v1/imports/:connector', role: 'analyst', tag: 'Connectors', summary: 'Upload a file through a connector (?client=, ?set=, ?kind=, ?asof=, ?name=; ?dry=true to check without saving). Client records save at once; market data becomes a draft for approval', body: 'file contents (JSON or CSV text)',
      h: async c => {
        const conn = CONNECTORS[c.params.connector]; if (!conn) throw new HttpError(404, `No connector ${c.params.connector}.`);
        const body = await c.raw(), dry = c.q.get('dry') === 'true';
        const ctx: any = { client: c.q.get('client') || undefined, set: c.q.get('set') || undefined, kind: c.q.get('kind') || undefined, asOf: c.q.get('asof') || undefined, name: c.q.get('name') || undefined,
          getRecord: async (k: 'client' | 'proposal', key: string) => (await S.getRecord(db, c.p.firmId, k, key))?.data,
          activeFirmData: async (k: string) => (await S.getFirmData(db, c.p.firmId, k))?.data };
        const P = await conn.parse(body, ctx);
        const draftChecks = await Promise.all(P.firmData.map(async f => ({ kind: f.kind, checks: (await import('./firmdata.ts')).checkFirmData(f.kind, f.data) })));
        const summary: any = { connector: conn.id, dry, errors: P.errors, warnings: P.warnings, records: P.records.map(r => ({ kind: r.kind, key: r.key })), firmData: draftChecks };
        if (P.errors.length) { if (!dry) await logImport(c, conn.id, 'rejected', summary); throw new HttpError(422, 'The file has problems; nothing was saved.', summary); }
        if (dry) return summary;
        const source = `upload:${conn.id}`;
        summary.saved = await db.tx(async t => {
          const out: any[] = [];
          for (const r of P.records) out.push({ kind: r.kind, ...(await S.putRecord(t, c.p.firmId, r.kind, r.key, r.data, c.p.actor, { source })) });
          for (const f of P.firmData) out.push(await S.draftFirmData(t, c.p.firmId, f.kind, f.data, c.p.actor, { source, asOf: f.asOf, note: f.note }));
          return out;
        });
        await logImport(c, conn.id, 'applied', summary);
        return summary;
      } },
  ];

  async function logImport(c: Ctx, connector: string, status: string, summary: unknown) {
    await db.run('INSERT INTO imports (id, firm_id, connector, status, summary, created_by, created_at) VALUES (?,?,?,?,?,?,?)', [newId(), c.p.firmId, connector, status, JSON.stringify(summary), c.p.actor, now()]);
    await S.audit(db, c.p.firmId, c.p.actor, `import.${status}`, connector);
  }

  const compiled = routes.map(r => ({ r, re: new RegExp('^' + r.path.replace(/:[a-z]+/g, '([^/]+)') + '$'), names: [...r.path.matchAll(/:([a-z]+)/g)].map(m => m[1]) }));

  return async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url || '/', 'http://x'), origin = req.headers.origin;
    const ip = (opt.trustProxy && String(req.headers['x-forwarded-for'] || '').split(',').pop()?.trim()) || req.socket.remoteAddress || '';
    const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };
    if (origin && opt.allowOrigins?.includes(origin)) Object.assign(headers, { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'authorization, content-type, if-match', 'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE', vary: 'Origin' });
    const send = (status: number, body: unknown, extra: Record<string, string | string[]> = {}) => { res.writeHead(status, { ...headers, ...extra }); res.end(toJson(body)); };
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204, headers); return res.end(); }
      let hit: (typeof compiled)[number] | undefined, m: RegExpExecArray | null = null, pathOk = false;
      for (const x of compiled) { const mm = x.re.exec(url.pathname); if (mm) { pathOk = true; if (x.r.method === req.method) { hit = x; m = mm; break; } } }
      if (!hit) return send(pathOk ? 405 : 404, { error: pathOk ? 'Method not allowed.' : 'Not found.' });
      let p: Principal | null = null;
      if (hit.r.role) {
        p = await authenticate(db, req.headers.authorization, req.headers.cookie);
        if (!p) return send(401, { error: 'Sign in or send an API key.' });
        if (!can(p, hit.r.role)) return send(403, { error: `Needs the ${hit.r.role} role.` });
      }
      const params: Record<string, string> = {}; hit.names.forEach((n, i) => (params[n] = decodeURIComponent(m![i + 1])));
      if (req.headers['if-match']) params.ifMatch = String(req.headers['if-match']).replace(/"/g, '');
      let rawP: Promise<string> | null = null;
      const raw = () => (rawP ??= readBody(req));
      const body = async () => { const t = await raw(); if (!t) return undefined; try { return JSON.parse(t); } catch { throw new HttpError(400, 'Body is not valid JSON.'); } };
      const out = await hit.r.h({ p: p as Principal, params, q: url.searchParams, body, raw, ip });
      const secure = req.headers['x-forwarded-proto'] === 'https' || (req.socket as any).encrypted ? '; Secure' : '';
      if (out && out.__cookie) { const { __cookie, ...rest } = out; return send(200, rest, { 'set-cookie': `ia_session=${__cookie.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${12 * 3600}${secure}` }); }
      if (out && out.__logout) {
        const tok = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '')?.[1] || /(?:^|;\s*)ia_session=([^;]+)/.exec(req.headers.cookie || '')?.[1];
        if (tok) await endSession(db, tok);
        return send(200, { ok: true }, { 'set-cookie': `ia_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}` });
      }
      send(req.method === 'POST' && /\/(clients\/[^/]+\/runs|users|api-keys)$/.test(url.pathname) ? 201 : 200, out ?? null);
    } catch (e: any) {
      if (e instanceof HttpError) return send(e.status, { error: e.message, detail: e.detail });
      if (/UNIQUE|duplicate key/i.test(String(e?.message))) return send(409, { error: 'That already exists.' });
      console.error(e);
      send(500, { error: 'Something went wrong on the server.' });
    }
  };
}

function must<T>(x: T | undefined | null, what: string): T { if (x == null) throw new HttpError(404, `No such ${what}.`); return x; }

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((ok, no) => {
    let n = 0; const parts: Buffer[] = [];
    req.on('data', (b: Buffer) => { n += b.length; if (n > MAX_BODY) { no(new HttpError(413, 'Upload is larger than 8 MB.')); req.destroy(); } else parts.push(b); });
    req.on('end', () => ok(Buffer.concat(parts).toString('utf8')));
    req.on('error', no);
  });
}

function openapi(routes: Route[]) {
  const paths: Record<string, any> = {};
  for (const r of routes) {
    const p = r.path.replace(/:([a-z]+)/g, '{$1}');
    const params = [...r.path.matchAll(/:([a-z]+)/g)].map(m => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }));
    (paths[p] ||= {})[r.method.toLowerCase()] = {
      tags: [r.tag], summary: r.summary, parameters: params.length ? params : undefined,
      security: r.role ? [{ bearer: [] }, { cookie: [] }] : [],
      'x-required-role': r.role ?? 'none',
      requestBody: r.body ? { description: r.body, content: { [r.path.startsWith('/v1/imports') ? 'text/plain' : 'application/json']: { schema: {} } } } : undefined,
      responses: { 200: { description: 'OK' }, 400: { description: 'Bad request' }, 401: { description: 'Not signed in' }, 403: { description: 'Role too low' }, 404: { description: 'Not found' }, 409: { description: 'Conflict' }, 422: { description: 'Checks failed' } },
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Institutional Enterprise Risk & Financial Consulting API', version: API_VERSION, description: `${LABEL} Firm data stays inside the caller's firm. Sign in for a session token, or use a system key (Authorization: Bearer iak_…).` },
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' }, cookie: { type: 'apiKey', in: 'cookie', name: 'ia_session' } } },
    paths,
  };
}
