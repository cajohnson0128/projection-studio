// Through the API end to end: each reference workspace is loaded into its own firm by upload (client
// records) and approved firm data, then every captured scenario is run over HTTP. The figures must
// match the current tool exactly, the same bar as the engine tests.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startApi, addFirm, login, diff } from './helpers.ts';

const FIX = path.join(import.meta.dirname, '..', '..', 'parity', 'fixtures');
const load = (f: string) => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));
const REF = load('_proposal-variants.json').ref, REV = load('_reviews.json');
const FIELDS = ['end', 'dist', 'ret', 'inc', 'rs', 'days', 'gap', 'dscr', 'na', 'chk', 'sweep', 'sb', 'tax', 'pret', 'ppay', 'allP', 'hit', 'pen'];
const close = (a: any, b: any) => (typeof b === 'string' ? String(a) === b : b == null ? a == null : Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-9));
let api: Awaited<ReturnType<typeof startApi>>;
const firms: Record<string, any> = {};

before(async () => {
  api = await startApi();
  for (const f of fs.readdirSync(FIX).filter(f => f.endsWith('.json') && !f.startsWith('_')).sort()) {
    const fx = load(f), F = await addFirm(api.db, fx.id.replace(/[^a-z0-9-]/g, '-'), { twoPersonApproval: false }), A = await login(api.base, F.email);
    const data: Record<string, unknown> = { cma_sets: fx.ws.sets, primary_cma: fx.pension.cmaFC, proposal_ref: REF, simple_portfolios: fx.ws.simplePorts };
    for (const [kind, d] of Object.entries(data)) {
      const r = await A.post(`/v1/firm-data/${kind}`, { data: d, asOf: '2026-09-30' }); assert.equal(r.status, 200, JSON.stringify(r.body));
      const ok = await A.post(`/v1/firm-data/${kind}/versions/${r.body.version}/approve`); assert.equal(ok.status, 200, JSON.stringify(ok.body));
    }
    const up = await A.post('/v1/imports/client-json', JSON.stringify({ clients: fx.ws.clients, proposals: fx.ws.proposals }));
    assert.equal(up.status, 200, JSON.stringify(up.body));
    firms[fx.id] = { fx, A };
  }
});
after(async () => api.stop());

test('every reference scenario matches the current tool when run through the API', async t => {
  for (const { fx, A } of Object.values(firms)) for (const [cn, c] of Object.entries<any>(fx.cases)) await t.test(`${fx.id} / ${cn}`, async () => {
    const { client, ...settings } = c.settings;
    const r = await A.post(`/v1/clients/${encodeURIComponent(client)}/runs`, { type: 'forecast', settings });
    assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 300));
    const res = r.body.result.res, bad: string[] = [];
    assert.deepEqual(res.map((x: any) => x.name), c.res.map((x: any) => x.n));
    res.forEach((p: any, i: number) => p.rows.forEach((row: any, y: number) => { for (const k of FIELDS) if (!close(row[k], c.res[i].rows[y][k])) bad.push(`${p.name} ${row.yr} ${k}: ${row[k]} vs ${c.res[i].rows[y][k]}`); }));
    assert.deepEqual(bad.slice(0, 6), []);
    assert.ok(r.body.inputs.firmData.cma_sets >= 1 && r.body.inputs.records[`client:${client}`] >= 1, 'run records the versions it used');
    if (c.ht) {
      const h = await A.post(`/v1/clients/${encodeURIComponent(client)}/runs?save=false`, { type: 'headline', settings });
      assert.equal(h.status, 201);
      const rk = h.body.result.ranking;
      assert.deepEqual({ order: rk.order, cls: rk.cls, title: rk.title }, { order: c.ht.rank.order, cls: c.ht.rank.cls, title: c.ht.rank.title });
    }
  });
});

test('insurance and pension reviews through the API match the current tool', async () => {
  const { fx, A } = firms['test-11-icc-holdings'] || Object.values(firms).at(-1);
  for (const c of REV.insurance.filter((c: any) => fx.ws.clients[c.key])) {
    const r = await A.post(`/v1/clients/${c.key}/runs`, { type: 'insurance' });
    assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 200));
    assert.deepEqual(diff(r.body.result, c.res, 'ins'), []);
  }
  let n = 0;
  for (const { fx: F, A: FA } of Object.values(firms)) {
    const P = F.pension; if (!P || !(P.pen || P.opeb)) continue;
    const key = Object.keys(F.ws.clients).find(k => JSON.stringify(F.ws.clients[k].pen ?? null) === JSON.stringify(P.pen ?? null) && JSON.stringify(F.ws.clients[k].opeb ?? null) === JSON.stringify(P.opeb ?? null));
    assert.ok(key, `pension client in ${F.id}`);
    if (P.pen) { const r = await FA.post(`/v1/clients/${key}/runs`, { type: 'pension' }); assert.equal(r.status, 201); assert.deepEqual(diff(r.body.result, P.penResult, 'pen'), []); n++; }
    if (P.opeb) { const r = await FA.post(`/v1/clients/${key}/runs`, { type: 'veba' }); assert.equal(r.status, 201); assert.deepEqual(diff(r.body.result, P.opebResult, 'veba'), []); n++; }
  }
  assert.ok(n >= 3, 'pension and VEBA reviews checked');
});
