// Monthly cash: the months must add back to the yearly forecast, and the low month must be right by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { monthlyCash, monthsOfYear, yearLines, checkCashProfile, CASH_LINES, TIMING_PRESETS, type CashProfile } from '../src/monthly.ts';
import { ladderReview } from '../src/ladder.ts';
import { netCash } from '../src/liquidity.ts';
import { forecastClient, type Workspace } from '../src/client.ts';
import { Rules } from '../src/forecast.ts';

const FIX = path.join(import.meta.dirname, '..', '..', 'parity', 'fixtures');
const REF = JSON.parse(fs.readFileSync(path.join(FIX, '_proposal-variants.json'), 'utf8')).ref;
const all = fs.readdirSync(FIX).filter(f => f.endsWith('.json') && !f.startsWith('_')).sort().map(f => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8')));
const wsOf = (fx: any): Workspace => ({ clients: fx.ws.clients, proposals: fx.ws.proposals, sets: fx.ws.sets, ref: REF, firmCma: fx.pension.cmaFC, simplePorts: fx.ws.simplePorts });
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= Math.max(tol, Math.abs(b) * 1e-9);
const UNEVEN: CashProfile = { fyStart: 7, timing: { core: 'twoTerm', gifts: 'yearEndGiving', spending: 'quarterly', debtPrincipal: 'jan', debtInterest: 'semiannual', capex: [0, 0, 0, 0, 0, 5, 5, 2, 0, 0, 0, 0] } };
const signed = (l: any) => Object.entries(CASH_LINES).reduce((a, [k, v]) => a + l[k] * v.sign, 0);

test('every line and every year adds back to the yearly forecast, on every reference client and scenario', () => {
  let n = 0;
  for (const fx of all) for (const [cn, cs] of Object.entries<any>(fx.cases)) {
    const ws = wsOf(fx), S = cs.settings, k = S.client, d = ws.clients[k], M = forecastClient(ws, k, S, cs.overrides ?? null), fl = new Rules(d, S, null).floorDays;
    M.res.forEach((r, ri) => r.rows.forEach((x: any, t) => {
      const at = `${fx.id} ${cn} p${ri} FY${x.yr}`, L = yearLines(d, M, ri, t), Y = monthsOfYear(d, M, ri, t, fl, UNEVEN);
      // Lines = the forecast's net cash, plus what operating pools earn less what they pay (that stays inside operating cash).
      const op = x.pools.filter((p: any) => p.op).reduce((a: number, p: any) => a + p.ret - p.pay, 0);
      assert.ok(near(signed(L), netCash(x) + op, 1e-5), `${at}: lines ${signed(L)} vs forecast ${netCash(x) + op}`);
      for (const key of Object.keys(CASH_LINES) as (keyof typeof CASH_LINES)[]) assert.ok(near(Y.months.reduce((a, m) => a + m.lines[key], 0), L[key], 1e-5), `${at} ${key}`);
      assert.ok(near(Y.yearEnd, x.rs + x.opP, 1e-5) && near(Y.closeBeforeTransfers + Y.yearEndTransfers, Y.yearEnd, 1e-5), `${at} year end`);
      if (x.rs + x.opP > 0) assert.ok(near(Y.yearEndDays, x.days, 1e-5), `${at} days ${Y.yearEndDays} vs ${x.days}`);
      if (t) assert.ok(near(Y.open, monthsOfYear(d, M, ri, t - 1, fl, UNEVEN).yearEnd, 1e-5), `${at} opens where last year closed`);
      n++;
    }));
  }
  assert.ok(n > 500, String(n));
});

test('a client that looks fine at year-end can still show a mid-year low', () => {
  // By hand: $1,200K in, all in December; $1,200K out, $100K a month; opens with $500K; fiscal year from July.
  const row: any = { yr: 2026, rs: 500, opP: 0, pools: [], dist: 0, ppay: 0, rint: 0, ds: {}, hit: 0, pen: 0, dsi: 0, capex: 0 };
  const M: any = { ops: [{ yr: 2026, core: 1200, gifts: 0, other: 0, direct: 1200, admin: 0, cashOpex: 1200 }], res: [{ open: { rs: 500 }, rows: [row] }] };
  const Y = monthsOfYear({ core: [1], gifts: [1], other: [0], direct: [1], admin: [0], type: 'np' }, M, 0, 0, 30, { fyStart: 7, timing: { core: 'dec' } });
  assert.deepEqual(Y.months.map(m => Math.round(m.balance)), [400, 300, 200, 100, 0, 1100, 1000, 900, 800, 700, 600, 500]);
  assert.equal(Y.low.month, 'Nov 2025'); assert.equal(Y.months[11].month, 'Jun 2026');
  assert.ok(near(Y.yearEnd, 500) && near(Y.hiddenDip, 500) && near(Y.openingNeeded, 30 * 1200 / 365 + 500));
  assert.deepEqual(Y.monthsBelowFloor, ['Nov 2025']);
  // Actuals replace the plan for closed months and carry through.
  const A = monthsOfYear({ core: [1], gifts: [1], other: [0], direct: [1], admin: [0], type: 'np' }, M, 0, 0, 30, { fyStart: 7, timing: { core: 'dec' }, actuals: { 2026: { direct: [null, null, null, null, null, null, 130, null, null, null, null, null] } } });
  assert.ok(near(A.varianceFromForecast, -30) && near(A.yearEnd, 470) && near(A.low.balance, -30) && A.months[0].actual && !A.months[1].actual);
});

test('restricted cash is kept apart from operating cash and is not counted twice', () => {
  const fx = all.find(f => f.id === 'larkspur'), ws = wsOf(fx), S = fx.cases.base.settings, k = S.client;
  const plain = monthlyCash(ws, k, S, { cash: { fyStart: 7 } }).year;
  const rel = Array(12).fill(0), rec = Array(12).fill(0); rec[8] = 300; rel[2] = 200;
  const Y = monthlyCash(ws, k, S, { cash: { fyStart: 7, restricted: { [plain.yr]: { open: 50, received: rec, released: rel } } } }).year;
  assert.ok(near(Y.yearEnd, plain.yearEnd, 1e-5), 'releases time the gifts, they do not add to them');
  assert.ok(near(Y.months[11].restricted!, 150) && near(Y.months[11].totalCash!, Y.months[11].balance + 150));
});

test('bad timing is refused with a plain message', () => {
  assert.deepEqual(checkCashProfile(UNEVEN), []);
  for (const bad of [{ fyStart: 13 }, { timing: { core: 'nope' } }, { timing: { tuition: 'even' } }, { timing: { core: [1, 2] } }, { timing: { core: Array(12).fill(0) } }, { timing: { core: 'constructor' } }, { timing: { toString: 'even' } }, { restricted: { 2026: { received: [1] } } }, { actuals: { 2026: { core: Array(12).fill('x') } } }]) assert.equal(checkCashProfile(bad).length, 1, JSON.stringify(bad));
  for (const p of Object.values(TIMING_PRESETS)) assert.ok(p.w.length === 12 && p.w.every(v => v >= 0));
});

test('no timing entered: says so instead of implying a smooth year', () => {
  const fx = all.find(f => f.id === 'larkspur'), ws = wsOf(fx), S = fx.cases.base.settings;
  const r = monthlyCash(ws, S.client, S);
  assert.equal(r.timingEntered, false); assert.match(r.headline, /^Enter when/); assert.ok(r.notes.some(x => /No timing/.test(x)) && r.notes.some(x => /assumed to start/.test(x)));
});

test('the ladder: a low month raises the operating target, and nothing changes until timing is entered', () => {
  let raised = 0;
  for (const fx of all) {
    const ws = wsOf(fx), S = fx.cases.base.settings, k = S.client, before = ladderReview(ws, k, S);
    assert.equal(before.seasonal, null);
    const ws2: Workspace = { ...ws, clients: { ...ws.clients, [k]: { ...ws.clients[k], cash: UNEVEN } } }, after = ladderReview(ws2, k, S), s = after.seasonal!;
    const Y = monthlyCash(ws2, k, S).year; assert.ok(near(s.openingNeeded, Y.openingNeeded, 1e-5) && near(s.hiddenDip, Y.hiddenDip, 1e-5));
    const want = (L: typeof after, i: number) => L.rungs[i].target + L.rungs[i].unfunded;
    assert.ok(near(want(after, 0), Math.max(want(before, 0), s.openingNeeded), 1e-5), `${fx.id} operating target covers the low month`);
    if (want(after, 0) > want(before, 0) + 1) raised++;
    assert.ok(want(after, 0) + want(after, 1) >= before.stressNeed + s.hiddenDip - 1e-5, `${fx.id} both rungs cover the stress plus the dip`);
    // A policy the client chose is kept, with a warning when a month would break the floor.
    const pol = ladderReview(ws2, k, S, { policy: { operating: { basis: 'policy', days: 5 } } });
    assert.ok(near(want(pol, 0), 5 * pol.expensesPerDay, 1e-5) && pol.notes.some(x => /policy/.test(x) && /month/.test(x)), fx.id);
  }
  assert.ok(raised > 0, 'at least one reference client needs more than its cash policy');
});
