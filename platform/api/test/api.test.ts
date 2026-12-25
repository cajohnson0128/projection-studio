// The API's rules: sign-in, roles, system keys, firm separation, versioning, approval of market data,
// uploads, and the audit trail.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startApi, addFirm, login, client, PW } from './helpers.ts';

const FIX = path.join(import.meta.dirname, '..', '..', 'parity', 'fixtures');
const load = (f: string) => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));
const LK = load('larkspur.json'), REF = load('_proposal-variants.json').ref;
const LKEY = LK.cases.base.settings.client;
let api: Awaited<ReturnType<typeof startApi>>, A: ReturnType<typeof client>, A2: ReturnType<typeof client>, B: ReturnType<typeof client>;

before(async () => {
  api = await startApi();
  const fa = await addFirm(api.db, 'alpha'), fb = await addFirm(api.db, 'beta');
  A = await login(api.base, fa.email); B = await login(api.base, fb.email);
  assert.equal((await A.post('/v1/users', { email: 'second@alpha.example', name: 'Second', role: 'admin', password: PW })).status, 201);
  A2 = await login(api.base, 'second@alpha.example');
});
after(async () => api.stop());

test('health and the API description are public; everything else needs sign-in', async () => {
  const anon = client(api.base);
  assert.equal((await anon.get('/v1/health')).status, 200);
  const o = await anon.get('/v1/openapi.json'); assert.equal(o.status, 200); assert.equal(o.body.openapi, '3.1.0');
  assert.ok(Object.keys(o.body.paths).length > 20);
  assert.equal((await anon.get('/v1/clients')).status, 401);
  assert.equal((await client(api.base, 'ses_forged').get('/v1/clients')).status, 401);
  assert.equal((await client(api.base, 'iak_000000000000_nope').get('/v1/clients')).status, 401);
});

test('repeated wrong passwords are slowed down', async () => {
  const anon = client(api.base);
  for (let i = 0; i < 5; i++) assert.equal((await anon.post('/v1/auth/login', { email: 'nobody@x.example', password: 'wrong-password-123' })).status, 401);
  assert.equal((await anon.post('/v1/auth/login', { email: 'nobody@x.example', password: 'wrong-password-123' })).status, 429);
});

test('market data: checked on upload, approved by a second person, and runs refuse until approved', async () => {
  // Load a client first: running it fails while the firm has no approved market data.
  assert.equal((await A.put(`/v1/clients/${LKEY}`, LK.ws.clients[LKEY])).status, 200);
  const r0 = await A.post(`/v1/clients/${LKEY}/runs`, { type: 'forecast' });
  assert.equal(r0.status, 409); assert.match(r0.body.error, /not yet approved/);

  const bad = structuredClone(LK.ws.sets); bad.fc.C[0][1] = 0.99; // breaks symmetry
  const d0 = await A.post('/v1/firm-data/cma_sets', { data: bad });
  assert.ok(d0.body.checks.some((c: any) => c.level === 'error' && /symmetric/.test(c.msg)));
  assert.equal((await A2.post(`/v1/firm-data/cma_sets/versions/${d0.body.version}/approve`)).status, 422);

  const data: Record<string, unknown> = { cma_sets: LK.ws.sets, primary_cma: LK.pension.cmaFC, proposal_ref: REF, simple_portfolios: LK.ws.simplePorts };
  for (const [kind, d] of Object.entries(data)) {
    const r = await A.post(`/v1/firm-data/${kind}`, { data: d, asOf: '2026-09-30' });
    assert.deepEqual(r.body.checks.filter((c: any) => c.level === 'error'), [], kind);
    const self = await A.post(`/v1/firm-data/${kind}/versions/${r.body.version}/approve`);
    assert.equal(self.status, 403, 'the uploader cannot approve their own market data');
    assert.equal((await A2.post(`/v1/firm-data/${kind}/versions/${r.body.version}/approve`)).status, 200);
  }
  assert.equal((await A.post(`/v1/clients/${LKEY}/proposal`.replace('/proposal', '/proposal'), undefined)).status, 405);
  assert.equal((await A.put(`/v1/clients/${LKEY}/proposal`, LK.ws.proposals[LKEY])).status, 200);
  const r1 = await A.post(`/v1/clients/${LKEY}/runs`, { type: 'forecast' });
  assert.equal(r1.status, 201);
  assert.equal(r1.body.label, 'Prototype, not for client use.');
  assert.equal(r1.body.inputs.firmData.cma_sets, 2, 'run records the approved version it used');
  const saved = await A.get(`/v1/runs/${r1.body.id}`);
  assert.equal(saved.body.result.res[1].rows[4].end, r1.body.result.res[1].rows[4].end);
});

test('firms cannot see or change each other\'s data', async () => {
  assert.equal((await B.get(`/v1/clients/${LKEY}`)).status, 404);
  assert.deepEqual((await B.get('/v1/clients')).body, []);
  assert.equal((await B.post(`/v1/clients/${LKEY}/runs`, { type: 'forecast' })).status, 404);
  assert.equal((await B.get('/v1/firm-data/cma_sets')).status, 404);
  const runs = (await A.get(`/v1/clients/${LKEY}/runs`)).body;
  assert.ok(runs.length >= 1);
  assert.equal((await B.get(`/v1/runs/${runs[0].id}`)).status, 404);
  // Same client key in another firm is a separate record.
  assert.equal((await B.put(`/v1/clients/${LKEY}`, { ...LK.ws.clients[LKEY], name: 'Beta copy' })).status, 200);
  assert.notEqual((await A.get(`/v1/clients/${LKEY}`)).body.data.name, 'Beta copy');
  const users = (await B.get('/v1/users')).body;
  assert.ok(users.every((u: any) => u.email.endsWith('@beta.example')));
});

test('saves keep every version and refuse to overwrite a newer one', async () => {
  const cur = (await A.get(`/v1/clients/${LKEY}`)).body;
  const ok = await A.put(`/v1/clients/${LKEY}`, { ...cur.data, name: 'Larkspur renamed' }, { 'if-match': String(cur.version) });
  assert.equal(ok.status, 200); assert.equal(ok.body.version, cur.version + 1);
  const stale = await A.put(`/v1/clients/${LKEY}`, cur.data, { 'if-match': String(cur.version) });
  assert.equal(stale.status, 409);
  const old = await A.get(`/v1/clients/${LKEY}?version=${cur.version}`);
  assert.equal(old.body.data.name, cur.data.name);
  assert.ok((await A.get(`/v1/clients/${LKEY}/versions`)).body.length >= 2);
});

test('system keys: shown once, limited by role, revocable, never admin', async () => {
  assert.equal((await A.post('/v1/api-keys', { name: 'warehouse', role: 'admin' })).status, 400);
  const k = await A.post('/v1/api-keys', { name: 'crm', role: 'analyst' }), v = await A.post('/v1/api-keys', { name: 'reports', role: 'viewer' });
  assert.equal(k.status, 201); assert.match(k.body.key, /^iak_[0-9a-f]{12}_/);
  assert.ok(!JSON.stringify((await A.get('/v1/api-keys')).body).includes(k.body.key.split('_')[2]), 'secret is not listed');
  const K = client(api.base, k.body.key), V = client(api.base, v.body.key);
  assert.equal((await K.put('/v1/clients/crm-1', { ...LK.ws.clients[LKEY], name: 'From CRM' })).status, 200);
  assert.equal((await A.get('/v1/clients/crm-1')).body.source, 'api:key:crm');
  assert.equal((await V.get('/v1/clients/crm-1')).status, 200);
  assert.equal((await V.put('/v1/clients/crm-1', {})).status, 403);
  assert.equal((await K.get('/v1/users')).status, 403);
  assert.equal((await A.del(`/v1/api-keys/${k.body.id}`)).status, 200);
  assert.equal((await K.get('/v1/clients')).status, 401);
});

test('uploads: financials, holdings and market data, with problems caught before saving', async () => {
  const csv = 'line,FY2023,FY2024,FY2025\ncore,"10,000,000","10,400,000","10,900,000"\ngifts,0,0,0\nother,"500,000","520,000","(40,000)"\ndirect,"6,000,000","6,200,000","6,500,000"\nadmin,"3,000,000","3,100,000","3,250,000"\nport,"25,000,000","26,000,000","27,500,000"\ncash,"2,000,000","2,100,000","2,300,000"\n';
  const dry = await A.post('/v1/imports/financials-csv?client=new-org&name=New%20Org&dry=true', csv);
  assert.equal(dry.status, 200); assert.equal((await A.get('/v1/clients/new-org')).status, 404, 'dry run saves nothing');
  const up = await A.post('/v1/imports/financials-csv?client=new-org&name=New%20Org', csv);
  assert.equal(up.status, 200, JSON.stringify(up.body));
  const c = (await A.get('/v1/clients/new-org')).body;
  assert.deepEqual(c.data.yrs, [2023, 2024, 2025]); assert.deepEqual(c.data.other, [500000, 520000, -40000]); assert.equal(c.data.port, 27500000);
  assert.equal(c.source, 'upload:financials-csv');
  const run = await A.post('/v1/clients/new-org/runs', { type: 'forecast', settings: { psrc: 'simple' } });
  assert.equal(run.status, 201, JSON.stringify(run.body).slice(0, 300)); assert.ok(run.body.result.res.length >= 1);

  const broken = await A.post('/v1/imports/financials-csv?client=bad-org', 'line,2024,2025\ncore,1,x\n');
  assert.equal(broken.status, 422); assert.ok(broken.body.detail.errors.length >= 2);
  assert.equal((await A.get('/v1/clients/bad-org')).status, 404);

  const hold = 'Ticker,Description,Market Value,Asset Class,Expense Ratio\nRGAGX,Growth Fund of America,"$30,000,000",FC-LCG,0.29%\nXYZ,Mystery fund,"1,000,000",NOPE,\n';
  const h = await A.post(`/v1/imports/holdings-csv?client=${LKEY}&asof=2026-11-30`, hold);
  assert.equal(h.status, 200, JSON.stringify(h.body)); assert.equal(h.body.warnings.length, 1);
  const p = (await A.get(`/v1/clients/${LKEY}/proposal`)).body.data;
  assert.equal(p.H.rows.length, 2); assert.equal(p.H.rows[0].mv, 30000000); assert.ok(Math.abs(p.H.rows[0].er - 0.0029) < 1e-12); assert.equal(p.H.asof, '2026-11-30');
  assert.equal((await A.post(`/v1/clients/${LKEY}/runs?save=false`, { type: 'forecast' })).status, 201);

  const cma = 'id,name,group,return,volatility,EQ,BD\nEQ,Equity,Public equity,7.5%,16%,1,0.2\nBD,Bonds,Fixed income,4.2%,5.5%,0.2,1\n';
  const m = await A.post('/v1/imports/cma-csv?set=simple2&asof=2026-12-31', cma);
  assert.equal(m.status, 200, JSON.stringify(m.body));
  const v = m.body.saved[0]; assert.equal(v.status, 'draft'); assert.deepEqual(v.checks.filter((x: any) => x.level === 'error'), []);
  const draft = (await A.get(`/v1/firm-data/cma_sets?version=${v.version}`)).body.data;
  assert.ok(draft.fc && draft.simple2); assert.equal(draft.simple2.sl[0].r, 0.075);
  assert.equal((await A.get('/v1/firm-data/cma_sets')).body.version, 2, 'the approved set stays in use until the draft is approved');

  assert.equal((await A.post('/v1/imports/client-json', '{not json')).status, 422);
  assert.equal((await A.post('/v1/imports/nope', 'x')).status, 404);
});

test('roles: viewers read and run, cannot change anything', async () => {
  assert.equal((await A.post('/v1/users', { email: 'viewer@alpha.example', role: 'viewer', password: PW })).status, 201);
  assert.equal((await A.post('/v1/users', { email: 'short@alpha.example', role: 'viewer', password: 'short' })).status, 400);
  const V = await login(api.base, 'viewer@alpha.example');
  assert.equal((await V.get(`/v1/clients/${LKEY}`)).status, 200);
  assert.equal((await V.post(`/v1/clients/${LKEY}/runs?save=false`, { type: 'montecarlo', montecarlo: { n: 500 } })).status, 201);
  assert.equal((await V.put(`/v1/clients/${LKEY}`, {})).status, 403);
  assert.equal((await V.post('/v1/firm-data/market', { data: { cashYield: 0.04 } })).status, 403);
  assert.equal((await V.post('/v1/imports/client-json', '{}')).status, 403);
  assert.equal((await V.patch('/v1/firm/settings', { productName: 'x' })).status, 403);
});

test('signing out ends the session; turning a person off ends theirs', async () => {
  const u = await A.post('/v1/users', { email: 'temp@alpha.example', role: 'analyst', password: PW });
  const T = await login(api.base, 'temp@alpha.example');
  assert.equal((await T.get('/v1/me')).status, 200);
  assert.equal((await A.patch(`/v1/users/${u.body.id}`, { disabled: true })).status, 200);
  assert.equal((await T.get('/v1/me')).status, 401);
  assert.equal((await client(api.base).post('/v1/auth/login', { email: 'temp@alpha.example', password: PW })).status, 401);
  const S = await login(api.base, 'viewer@alpha.example');
  assert.equal((await S.post('/v1/auth/logout')).status, 200);
  assert.equal((await S.get('/v1/me')).status, 401);
});

test('the audit trail records who did what, for the firm\'s admins only', async () => {
  const log = (await A.get('/v1/audit?limit=500')).body;
  const acts = new Set(log.map((x: any) => x.action));
  for (const a of ['auth.login', 'client.save', 'proposal.save', 'firm_data.draft', 'firm_data.approve', 'key.create', 'key.revoke', 'import.applied', 'user.add']) assert.ok(acts.has(a), a);
  assert.ok(log.every((x: any) => !String(x.actor).includes('beta.example')));
});

test("liquidity ladder over the API: the client's policy, firm rules, and a saved run", async () => {
  // Andy's example as the client's saved policy.
  const c = (await A.get(`/v1/clients/${LKEY}`)).body;
  assert.equal((await A.put(`/v1/clients/${LKEY}`, { ...c.data, ladder: { operating: { basis: 'policy', days: 180 }, opReserve: { basis: 'policy', months: 12 } } })).status, 200);
  const r = await A.post(`/v1/clients/${LKEY}/runs`, { type: 'ladder' });
  assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 300));
  const L = r.body.result;
  assert.deepEqual(L.rungs.map((x: any) => x.rung), ['operating', 'opReserve', 'strategic', 'longTerm']);
  assert.ok(Math.abs(L.rungs[0].policyTarget - 180 * L.expensesPerDay) < 1e-6 && Math.abs(L.rungs[1].policyTarget - 365 * L.expensesPerDay) < 1e-6);
  assert.equal(L.rungs[0].recommended.id, 'tbill');
  // Firm rules are firm data: a stricter operating rule (no T-bills: same-day cash only) changes the pick once approved.
  const d = await A.post('/v1/firm-data/ladder_rules', { data: { rules: { operating: { timeToCashDays: 0, maxLoss: 0, horizonYears: 0.25 } } } });
  assert.deepEqual(d.body.checks, []);
  assert.equal((await A2.post(`/v1/firm-data/ladder_rules/versions/${d.body.version}/approve`)).status, 200);
  const r2 = await A.post(`/v1/clients/${LKEY}/runs?save=false`, { type: 'ladder', ladder: { stress: 'covid' } });
  assert.equal(r2.body.result.rungs[0].recommended.id, 'dep');
  assert.equal(r2.body.result.stress, 'covid');
  assert.equal(r2.body.inputs.firmData.ladder_rules, d.body.version);
  assert.equal((await A.post(`/v1/clients/${LKEY}/runs?save=false`, { type: 'ladder', ladder: { stress: 'nope' } })).status, 400);
  assert.equal((await A.post(`/v1/firm-data/ladder_rules`, { data: { rules: { operating: { maxLoss: -1 } } } })).body.checks[0].level, 'error');
  for (const type of ['liquidity', 'pools']) assert.equal((await A.post(`/v1/clients/${LKEY}/runs?save=false`, { type })).status, 201, type);
});

test('monthly cash over the API: saved timing, a stress, the ladder link, and plain refusals', async () => {
  const c = (await A.get(`/v1/clients/${LKEY}`)).body, cash = { fyStart: 7, timing: { core: 'twoTerm', gifts: 'yearEndGiving' } };
  assert.equal((await A.put(`/v1/clients/${LKEY}`, { ...c.data, cash })).status, 200);
  const r = await A.post(`/v1/clients/${LKEY}/runs`, { type: 'monthlycash', stress: 'covid' });
  assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 300));
  const m = r.body.result;
  assert.equal(m.year.months.length, 12); assert.equal(m.timingEntered, true); assert.equal(m.stress.key, 'covid');
  assert.equal((await A.post(`/v1/clients/${LKEY}/runs?save=false`, { type: 'ladder' })).body.result.seasonal.lowMonth, m.year.low.month);
  for (const bad of [{ cash: { fyStart: 0 } }, { cash: { timing: { core: [1] } } }, { stress: 'nope' }, { year: 1999 }]) assert.equal((await A.post(`/v1/clients/${LKEY}/runs?save=false`, { type: 'monthlycash', ...bad })).status, 400, JSON.stringify(bad));
  assert.ok((await A.get('/v1/defaults/cash-timing')).body.patterns.twoTerm);
  assert.equal((await A.put(`/v1/clients/${LKEY}`, c.data)).status, 200);
});
