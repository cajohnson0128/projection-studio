// Parity: proposal portfolio statistics (what the forecast runs on) match the current tool on every
// captured proposal variant (holdings, weights, blends, reference 60/40, fees, bad inputs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { forecastPortfolios, holdingsSummary } from '../src/portfolio.ts';

const FIX = path.join(import.meta.dirname, '..', '..', 'parity', 'fixtures');
const V = JSON.parse(fs.readFileSync(path.join(FIX, '_proposal-variants.json'), 'utf8'));
const near = (a: any, b: any) => (b == null ? a == null : Math.abs(a - b) <= Math.max(1e-12, Math.abs(b) * 1e-10));

/** Current comes from holdings when any holding maps to a class (the tool's mixCalc(st,'cur').ok). */
function currentFromHoldings(st: any, set: any) {
  const Hs = holdingsSummary(st.H, set.sl, V.ref);
  return Hs.tot > 0 && Hs.w.slice(0, set.sl.length).some((x: number) => isFinite(x) && x > 0);
}

for (const c of V.cases) {
  test(`proposal ${c.id}`, () => {
    assert.equal(currentFromHoldings(c.st, c.set), c.curOk, 'current-from-holdings flag');
    const got = forecastPortfolios(c.st, c.set, V.ref, { currentFromHoldings: c.curOk, slots: c.ix });
    assert.equal(got.ok, c.out.ok);
    if (!got.ok) { assert.equal(got.why, c.out.why); return; }
    assert.equal(got.list.length, c.out.list.length);
    got.list.forEach((p: any, i: number) => {
      const w = c.out.list[i];
      assert.equal(p.n, w.n);
      for (const k of ['r', 'gross', 'fee', 'y', 'v']) assert.ok(near(p.st[k], w.st[k]), `${p.n} ${k}: ${p.st[k]} vs ${w.st[k]}`);
      assert.ok(near(p.stress, w.stress), `${p.n} stress ${p.stress} vs ${w.stress}`);
      for (const g of Object.keys(w.grp)) assert.ok(near(p.grp[g], w.grp[g]), `${p.n} group ${g}`);
    });
  });
}
