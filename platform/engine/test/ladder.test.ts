// The four-rung liquidity ladder (new in the rebuild; Andy approved the design 7 Dec 2026).
// Checks the rules it promises, and that its defaults agree with the current tool's liquidity tiers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ladderReview, pickMix, rungOf, LADDER_DEFAULTS, RUNGS, worstLoss } from '../src/ladder.ts';
import { tierReview } from '../src/liquidity.ts';
import type { Workspace } from '../src/client.ts';

const FIX = path.join(import.meta.dirname, '..', '..', 'parity', 'fixtures');
const REF = JSON.parse(fs.readFileSync(path.join(FIX, '_proposal-variants.json'), 'utf8')).ref;
const all = fs.readdirSync(FIX).filter(f => f.endsWith('.json') && !f.startsWith('_')).sort().map(f => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8')));
const wsOf = (fx: any): Workspace => ({ clients: fx.ws.clients, proposals: fx.ws.proposals, sets: fx.ws.sets, ref: REF, firmCma: fx.pension.cmaFC, simplePorts: fx.ws.simplePorts });
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= Math.max(tol, Math.abs(b) * 1e-9);

test("Andy's example: 180 days in operating and one year in the operating reserve", () => {
  for (const fx of all) {
    const ws = wsOf(fx), S = fx.cases.base.settings, k = S.client;
    const L = ladderReview(ws, k, S, { policy: { operating: { basis: 'policy', days: 180 }, opReserve: { basis: 'policy', months: 12 } } });
    const op = L.rungs[0], res = L.rungs[1];
    assert.ok(near(op.policyTarget!, 180 * L.expensesPerDay), `${fx.id} operating = 180 days of cash expenses`);
    assert.ok(near(res.policyTarget!, 365 * L.expensesPerDay), `${fx.id} reserve = one year of cash expenses`);
    assert.ok(near(op.target + op.unfunded, op.policyTarget!) && near(res.target + res.unfunded, res.policyTarget!));
    // Nothing is created or lost: targets add back to what the ladder holds, and transfers cover every change.
    assert.ok(near(L.rungs.reduce((a, r) => a + r.target, 0), L.total, 1e-3), `${fx.id} money adds up`);
    for (const r of L.rungs) {
      const net = L.transfers.reduce((a, t) => a + (t.to === r.rung ? t.amt : 0) - (t.from === r.rung ? t.amt : 0), 0);
      assert.ok(near(net, r.change, 1e-3), `${fx.id} ${r.rung} transfers ${net} vs change ${r.change}`);
    }
    assert.ok(L.rungs[3].target >= -1e-6, 'long-term never goes negative');
  }
});

test('defaults reproduce the current tool: cash policy in operating, stress-sized operating reserve', () => {
  for (const fx of all) {
    const ws = wsOf(fx), S = fx.cases.base.settings, k = S.client;
    for (const stress of ['gfc', 'covid', 'infl22', 'gfc3']) {
      const T = tierReview(ws, k, S, { stress }), L = ladderReview(ws, k, S, { policy: { stress } });
      const want = T.opT + T.resT, got = L.rungs[0].target + L.rungs[0].unfunded + L.rungs[1].target + L.rungs[1].unfunded;
      assert.ok(near(got, want, 1e-6), `${fx.id} ${stress}: ladder ${got} vs tiers ${want}`);
      assert.ok(near(L.rungs[0].policyTarget!, T.opT), `${fx.id} operating = cash policy days`);
    }
  }
});

test('each rung gets the highest-returning mix that passes its three rules', () => {
  const F = LADDER_DEFAULTS;
  for (const k of ['operating', 'opReserve', 'strategic'] as const) {
    const rule = F.rules[k], P = pickMix(rule, F);
    assert.ok(P.passes, k);
    assert.ok(P.pick.daysToCash <= rule.timeToCashDays && worstLoss(P.pick) <= rule.maxLoss + 1e-12 && P.pick.minHorizonYears <= rule.horizonYears, `${k} pick obeys its rules`);
    for (const c of P.considered) if (c.pass) assert.ok(c.ret <= P.ret + 1e-12, `${k}: ${c.id} passes and earns more than the pick`);
  }
  assert.equal(pickMix(F.rules.operating, F).pick.id, 'tbill');
  assert.equal(pickMix(F.rules.opReserve, F).pick.id, 'stfi');
  const none = pickMix({ timeToCashDays: 0, maxLoss: 0, horizonYears: 0 }, { ...F, candidates: F.candidates.filter(c => c.daysToCash > 0) });
  assert.equal(none.passes, false, 'flags when nothing passes');
});

test('the stress walk agrees with the current tool on whether today’s cash rides out the stress', () => {
  let agree = 0, n = 0;
  for (const fx of all) {
    const ws = wsOf(fx), S = fx.cases.base.settings, k = S.client;
    for (const stress of ['gfc', 'covid', 'gfc3']) {
      const T = tierReview(ws, k, S, { stress, ri: 0 }), L = ladderReview(ws, k, S, { policy: { stress }, ri: 0 });
      n++; if ((T.gapS > 0.5) === !L.stressWalk.today.holds) agree++;
      const w = L.stressWalk.recommended;
      assert.equal(w.holds, w.forcedSale < 0.5 && w.minDays >= L.floorDays - 0.5);
      // A fully funded stress-sized ladder holds, or the tool says how much more reserve would make it hold.
      if (L.rungs.every(r => r.unfunded < 0.5) && !w.holds) assert.ok((w as any).topUp != null || L.rungs[3].target < 0.5 * L.rungs[3].held, `${fx.id} ${stress}: no top-up found`);
      if (!w.holds) assert.ok(L.notes.some(x => /would still need|would still fall/.test(x)));
    }
  }
  assert.ok(agree / n >= 0.9, `agreement ${agree}/${n}`);
});

test('the cost of holding more than the stress needs', () => {
  const fx = all.find(f => f.id === 'larkspur'), ws = wsOf(fx), S = fx.cases.base.settings, k = S.client;
  const L = ladderReview(ws, k, S, { policy: { operating: { basis: 'policy', days: 180 }, opReserve: { basis: 'policy', days: 365 } } });
  const policy = L.rungs[0].policyTarget! + L.rungs[1].policyTarget!;
  assert.ok(near(L.overHold.policyExcess, policy - Math.max(L.floor, L.stressNeed), 1e-6));
  assert.ok(near(L.overHold.policyCost, L.overHold.policyExcess * L.overHold.spread));
  assert.ok(L.overHold.policyCost > 0 && L.notes.some(x => /more than a .* needs/.test(x)));
  const S2 = ladderReview(ws, k, S, { policy: { operating: { basis: 'larger', days: 30 }, opReserve: { basis: 'larger', days: 0 } } });
  assert.ok(near(S2.rungs[0].target + S2.rungs[1].target, Math.max(S2.floor, S2.stressNeed) + 0 * 1, 1e-3) || S2.rungs[1].target >= S2.rungs[1].stressTarget! - 1e-6, '"larger" never goes below the stress need');
});

test('pools land on the right rung; walled-off money is never counted', () => {
  assert.equal(rungOf({ bal: 1, pk: 'opcash' }), 'operating');
  assert.equal(rungOf({ bal: 1, pk: 'opres' }), 'opReserve');
  for (const pk of ['strat', 'grantres', 'capres']) assert.equal(rungOf({ bal: 1, pk }), 'strategic');
  assert.equal(rungOf({ bal: 1, pk: 'quasi' }), 'longTerm');
  for (const pk of ['endow', 'temp', 'split', 'pens', 'veba', 'selfins', 'captive', 'bondproc', 'dsrf', 'trustee', 'defcomp', 'dc']) assert.equal(rungOf({ bal: 1, pk }), 'walled', pk);
  assert.equal(rungOf({ bal: 1, pk: 'opcash', ent: 'fdn1' }), 'walled', 'related entity');
  assert.equal(rungOf({ bal: 1, pk: 'endow', rung: 'strategic' }), 'strategic', 'an explicit choice wins');
  for (const fx of all) {
    const ws = wsOf(fx), S = fx.cases.base.settings, L = ladderReview(ws, S.client, S);
    const d: any = ws.clients[S.client], pools = (d.pools || []).filter((q: any) => +q.bal > 0);
    const onLadder = pools.filter((q: any) => rungOf(q) !== 'walled').reduce((a: number, q: any) => a + +q.bal, 0);
    assert.ok(near(L.total, onLadder + (+d.port || 0) + L.rungs[0].pools[0].bal, 1e-3), `${fx.id} total`);
    assert.ok(near(L.walled.reduce((a, w) => a + w.bal, 0), pools.reduce((a: number, q: any) => a + +q.bal, 0) - onLadder, 1e-3));
    assert.deepEqual(L.rungs.map(r => r.rung), [...RUNGS]);
  }
});

test('before and after for the deck: ladder, liquidity in days, stress result and return', () => {
  for (const fx of all) {
    const ws = wsOf(fx), S = fx.cases.base.settings;
    const L = ladderReview(ws, S.client, S, { policy: { operating: { basis: 'policy', days: 180 }, opReserve: { basis: 'policy', days: 365 } } }), B = L.beforeAfter;
    assert.equal(B.rungs.length, 4);
    B.rungs.forEach((r, i) => { assert.ok(near(r.before, L.rungs[i].held) && near(r.after, L.rungs[i].target)); assert.ok(near(r.daysAfter * L.expensesPerDay, r.after, 1e-6)); });
    assert.ok(near(B.returns.after$ - B.returns.before$, L.returnGain, 1e-6));
    assert.ok(near(B.liquidity.operatingDays.after, L.rungs[0].target / L.expensesPerDay));
    for (let i = 1; i < B.liquidity.reach.length; i++) assert.ok(B.liquidity.reach[i].now >= B.liquidity.reach[i - 1].now - 1e-9 && B.liquidity.reach[i].proposed >= B.liquidity.reach[i - 1].proposed - 1e-9, 'reach grows with time');
    const lastR = B.liquidity.reach.at(-1)!; assert.ok(near(lastR.proposed, L.rungs[0].target + L.rungs[1].target + L.rungs[2].target, 1e-3));
    assert.equal(B.liquidity.stress.after.holds, L.stressWalk.recommended.holds);
  }
});
