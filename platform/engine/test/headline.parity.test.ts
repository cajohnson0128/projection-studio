// Parity: headline tests (every test, every portfolio) and their ranking match the current tool.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { allHeadlineTests, rankHeadlineTests } from '../src/headline.ts';
import { inputFromFixture } from './forecast.parity.test.ts';

const FIX = path.join(import.meta.dirname, '..', '..', 'parity', 'fixtures');
// Tests that need the pension / VEBA review and pool-stress engines; they join when those modules are ported.
const PENDING = new Set(['tierstress', 'penfund', 'pencost', 'opebfund', 'opebyrs', 'opebcost']);
const near = (a: any, b: any) => (typeof b !== 'number' ? a === b || (a == null && b == null) : Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-9));

for (const f of fs.readdirSync(FIX).filter(f => f.endsWith('.json') && !f.startsWith('_')).sort()) {
  const fx = JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));
  for (const [cn, c] of Object.entries<any>(fx.cases)) {
    if (!c.ht) continue;
    test(`headline ${fx.id} / ${cn}`, () => {
      const inp = inputFromFixture(c) as any;
      const all = allHeadlineTests(inp), bad: string[] = [];
      const want = new Map(c.ht.all.tests.map((t: any) => [t.t, t]));
      for (const t of all.tests as any[]) {
        if (PENDING.has(t.t)) continue;
        const w: any = want.get(t.t); if (!w) { bad.push(`extra test ${t.t}`); continue; }
        if (t.err || w.err) { if (String(t.err) !== String(w.err)) bad.push(`${t.t} error ${t.err} vs ${w.err}`); continue; }
        t.res.forEach((r: any, i: number) => { for (const k of ['ok', 'na', 'mg', 'mr', 's']) if (!near(r[k], w.res[i][k])) bad.push(`${t.t}[${i}].${k}: ${r[k]} vs ${w.res[i][k]}`); });
      }
      for (const k of want.keys()) if (!PENDING.has(k as string) && !all.tests.some((t: any) => t.t === k)) bad.push(`missing test ${k}`);
      const sel = (c.client.head && c.client.head.sel) || [];
      if (sel.some((t: string) => PENDING.has(t))) { assert.deepEqual(bad.slice(0, 6), []); return; }
      const rk = rankHeadlineTests(inp);
      assert.deepEqual(bad.slice(0, 6), []);
      assert.deepEqual({ order: rk.order, cls: rk.cls, title: rk.title }, { order: c.ht.rank.order, cls: c.ht.rank.cls, title: c.ht.rank.title });
    });
  }
}
