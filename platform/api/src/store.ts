// Firm-scoped data access. Every function takes the caller's firm id first and filters on it, so one
// firm can never read or change another firm's records, whether the site holds one firm or many.
import type { Db, Row } from './db.ts';
import { now, newId } from './auth.ts';
import { toJson } from './json.ts';
import { checkFirmData, FIRM_DATA_KINDS, type ActiveFirmData, type Check } from './firmdata.ts';

import { HttpError } from './errors.ts';
export { HttpError };
const parse = (r: Row | undefined) => (r ? { ...r, data: JSON.parse(r.data) } : undefined);

export async function audit(db: Db, firmId: string | null, actor: string, action: string, target = '', detail: unknown = {}) {
  await db.run('INSERT INTO audit_log (id, firm_id, actor, action, target, detail, at) VALUES (?,?,?,?,?,?,?)', [newId(), firmId, actor, action, target, JSON.stringify(detail), now()]);
}

// ---- firms -------------------------------------------------------------------------------------
export async function createFirm(db: Db, slug: string, name: string, settings: Record<string, unknown> = {}) {
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) throw new HttpError(400, 'Firm slug: lowercase letters, digits and dashes.');
  const id = newId();
  await db.run('INSERT INTO firms (id, slug, name, settings, created_at) VALUES (?,?,?,?,?)', [id, slug, name, JSON.stringify(settings), now()]);
  return { id, slug, name, settings };
}
export async function getFirm(db: Db, firmId: string) {
  const f = await db.get('SELECT * FROM firms WHERE id = ?', [firmId]);
  return f && { id: f.id, slug: f.slug, name: f.name, settings: JSON.parse(f.settings) };
}
export async function updateFirmSettings(db: Db, firmId: string, patch: Record<string, unknown>) {
  const f = await getFirm(db, firmId); if (!f) throw new HttpError(404, 'No such firm.');
  const settings = { ...f.settings, ...patch };
  await db.run('UPDATE firms SET settings = ? WHERE id = ?', [JSON.stringify(settings), firmId]);
  return { ...f, settings };
}

// ---- records (clients and proposals) -----------------------------------------------------------
export type Kind = 'client' | 'proposal';
export async function listRecords(db: Db, firmId: string, kind: Kind) {
  return db.all('SELECT rkey, name, version, source, updated_at, updated_by FROM records WHERE firm_id = ? AND kind = ? AND deleted_at IS NULL ORDER BY name, rkey', [firmId, kind]);
}
export async function getRecord(db: Db, firmId: string, kind: Kind, key: string, version?: number) {
  if (version) return parse(await db.get('SELECT rkey, version, data, source, created_at AS updated_at, created_by AS updated_by FROM record_versions WHERE firm_id = ? AND kind = ? AND rkey = ? AND version = ?', [firmId, kind, key, version]));
  return parse(await db.get('SELECT * FROM records WHERE firm_id = ? AND kind = ? AND rkey = ? AND deleted_at IS NULL', [firmId, kind, key]));
}
/** Saves a new version. ifVersion guards against two people overwriting each other. */
export async function putRecord(db: Db, firmId: string, kind: Kind, key: string, data: any, actor: string, o: { ifVersion?: number; source?: string } = {}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/.test(key)) throw new HttpError(400, 'Record key: letters, digits, dot, dash or underscore (max 80).');
  return db.tx(async t => {
    const cur = await t.get('SELECT version, deleted_at FROM records WHERE firm_id = ? AND kind = ? AND rkey = ?', [firmId, kind, key]);
    if (o.ifVersion != null && (cur?.version ?? 0) !== o.ifVersion) throw new HttpError(409, `Someone saved a newer version (${cur?.version ?? 0}); reload and try again.`);
    const version = (cur?.version ?? 0) + 1, at = now(), src = o.source || 'manual', body = JSON.stringify(data), name = String(data?.name ?? key);
    if (cur) await t.run('UPDATE records SET name = ?, version = ?, data = ?, source = ?, updated_at = ?, updated_by = ?, deleted_at = NULL WHERE firm_id = ? AND kind = ? AND rkey = ?', [name, version, body, src, at, actor, firmId, kind, key]);
    else await t.run('INSERT INTO records (firm_id, kind, rkey, name, version, data, source, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?)', [firmId, kind, key, name, version, body, src, at, actor]);
    await t.run('INSERT INTO record_versions (firm_id, kind, rkey, version, data, source, created_at, created_by) VALUES (?,?,?,?,?,?,?,?)', [firmId, kind, key, version, body, src, at, actor]);
    await audit(t, firmId, actor, `${kind}.save`, key, { version, source: src });
    return { rkey: key, version };
  });
}
export async function deleteRecord(db: Db, firmId: string, kind: Kind, key: string, actor: string) {
  const r = await db.run('UPDATE records SET deleted_at = ? WHERE firm_id = ? AND kind = ? AND rkey = ? AND deleted_at IS NULL', [now(), firmId, kind, key]);
  if (!r.changes) throw new HttpError(404, `No ${kind} ${key}.`);
  await audit(db, firmId, actor, `${kind}.delete`, key);
}
export async function recordVersions(db: Db, firmId: string, kind: Kind, key: string) {
  return db.all('SELECT version, source, created_at, created_by FROM record_versions WHERE firm_id = ? AND kind = ? AND rkey = ? ORDER BY version DESC', [firmId, kind, key]);
}

// ---- firm data ----------------------------------------------------------------------------------
export async function draftFirmData(db: Db, firmId: string, kind: string, data: unknown, actor: string, o: { source?: string; asOf?: string; note?: string } = {}) {
  const checks = checkFirmData(kind, data);
  if (!FIRM_DATA_KINDS[kind]) throw new HttpError(400, checks[0].msg);
  return db.tx(async t => {
    const v = ((await t.get('SELECT MAX(version) AS v FROM firm_data WHERE firm_id = ? AND kind = ?', [firmId, kind]))?.v ?? 0) + 1;
    await t.run('INSERT INTO firm_data (firm_id, kind, version, status, data, checks, source, as_of, note, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [firmId, kind, v, 'draft', JSON.stringify(data), JSON.stringify(checks), o.source || 'manual', o.asOf ?? null, o.note || '', actor, now()]);
    await audit(t, firmId, actor, 'firm_data.draft', `${kind}@${v}`, { errors: checks.filter(c => c.level === 'error').length });
    return { kind, version: v, status: 'draft', checks };
  });
}
export async function decideFirmData(db: Db, firmId: string, kind: string, version: number, approve: boolean, actor: string, twoPeople: boolean) {
  return db.tx(async t => {
    const r = await t.get('SELECT * FROM firm_data WHERE firm_id = ? AND kind = ? AND version = ?', [firmId, kind, version]);
    if (!r) throw new HttpError(404, `No ${kind} version ${version}.`);
    if (r.status !== 'draft') throw new HttpError(409, `Version ${version} is already ${r.status}.`);
    const checks: Check[] = JSON.parse(r.checks);
    if (approve && checks.some(c => c.level === 'error')) throw new HttpError(422, 'This version has errors and cannot be approved.', checks);
    if (approve && twoPeople && r.created_by === actor) throw new HttpError(403, 'Your firm requires a second person to approve market data.');
    await t.run('UPDATE firm_data SET status = ?, decided_by = ?, decided_at = ? WHERE firm_id = ? AND kind = ? AND version = ?', [approve ? 'approved' : 'rejected', actor, now(), firmId, kind, version]);
    await audit(t, firmId, actor, approve ? 'firm_data.approve' : 'firm_data.reject', `${kind}@${version}`);
    return { kind, version, status: approve ? 'approved' : 'rejected' };
  });
}
export async function listFirmData(db: Db, firmId: string, kind?: string) {
  const rows = await db.all(`SELECT kind, version, status, checks, source, as_of, note, created_by, created_at, decided_by, decided_at FROM firm_data WHERE firm_id = ?${kind ? ' AND kind = ?' : ''} ORDER BY kind, version DESC`, kind ? [firmId, kind] : [firmId]);
  return rows.map(r => ({ ...r, checks: JSON.parse(r.checks) }));
}
export async function getFirmData(db: Db, firmId: string, kind: string, version?: number) {
  const r = version
    ? await db.get('SELECT * FROM firm_data WHERE firm_id = ? AND kind = ? AND version = ?', [firmId, kind, version])
    : await db.get("SELECT * FROM firm_data WHERE firm_id = ? AND kind = ? AND status = 'approved' ORDER BY version DESC LIMIT 1", [firmId, kind]);
  return r && { kind: r.kind, version: r.version, status: r.status, as_of: r.as_of, source: r.source, checks: JSON.parse(r.checks), data: JSON.parse(r.data) };
}
/** Newest approved version of every kind; errors if a required kind has never been approved. */
export async function activeFirmData(db: Db, firmId: string): Promise<ActiveFirmData> {
  const got: Record<string, any> = {}, versions: Record<string, number> = {}, missing: string[] = [];
  for (const [k, def] of Object.entries(FIRM_DATA_KINDS)) {
    const r = await getFirmData(db, firmId, k);
    if (r) { got[k] = r.data; versions[k] = r.version; } else if (def.required) missing.push(k);
  }
  if (missing.length) throw new HttpError(409, `Firm data not yet approved: ${missing.join(', ')}.`, { missing });
  return { sets: got.cma_sets, firmCma: got.primary_cma, ref: got.proposal_ref, simplePorts: got.simple_portfolios, market: got.market || {}, ladder: got.ladder_rules, versions };
}

// ---- runs ---------------------------------------------------------------------------------------
export async function saveRun(db: Db, firmId: string, key: string, type: string, inputs: unknown, result: unknown, engineVersion: string, actor: string) {
  const id = newId(), at = now();
  await db.run('INSERT INTO runs (id, firm_id, rkey, type, inputs, result, engine_version, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    [id, firmId, key, type, JSON.stringify(inputs), toJson(result), engineVersion, actor, at]);
  return { id, created_at: at };
}
export async function getRun(db: Db, firmId: string, id: string) {
  const r = await db.get('SELECT * FROM runs WHERE firm_id = ? AND id = ?', [firmId, id]);
  return r && { id: r.id, client: r.rkey, type: r.type, inputs: JSON.parse(r.inputs), result: JSON.parse(r.result), engine_version: r.engine_version, created_by: r.created_by, created_at: r.created_at };
}
export async function listRuns(db: Db, firmId: string, key: string) {
  return db.all('SELECT id, type, engine_version, created_by, created_at FROM runs WHERE firm_id = ? AND rkey = ? ORDER BY created_at DESC LIMIT 100', [firmId, key]);
}
