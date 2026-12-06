// Parity: the rebuilt forecast engine must reproduce the current tool's year-by-year results on every
// reference client and scenario captured in parity/fixtures (see parity/capture.cjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runForecast } from '../src/forecast.ts';

const FIX = path.join(import.meta.dirname, '..', '..', 'parity', 'fixtures');
const TOL = 1e-9; // relative; both sides do the same floating-point arithmetic
const FIELDS = ['end', 'dist', 'ret', 'inc', 'rs', 'days', 'gap', 'dscr', 'na', 'A', 'Lb', 'chk', 'sweep', 'sb', 'tax', 'odist', 'pret', 'ppay', 'opP', 'allP', 'ppe', 'debt', 'dsi', 'hit', 'pen', 'daysAll', 'spend'];

function close(a: any, b: any) {
  if (typeof b === 'string') return String(a) === b; // Infinity captured as text
  if (b == null) return a == null;
  return Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * TOL);
}

export function inputFromFixture(c: any) {
  const mixes: any = {};
  for (const m of c.poolMixes) mixes[m.id] = { cur: m.cur, rec: m.rec };
  const keys = new Set<string>(c.clientKeys || []);
  return {
    client: c.client, settings: c.settings, market: { cashYield: 0.03 },
    portfolios: c.ports, poolMixes: mixes, pensionContrib: c.penCF,
    linkIn: { flows: c.linkIn || [], receivable: c.linkRecv || 0 },
    knownClient: (k: string) => keys.has(k),
  };
}

for (const f of fs.readdirSync(FIX).filter(f => f.endsWith('.json') && !f.startsWith('_')).sort()) {
  const fx = JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));
  for (const [cn, c] of Object.entries<any>(fx.cases)) {
    test(`${fx.id} / ${cn}`, () => {
      assert.ok(!c.err, 'capture error: ' + c.err);
      const out = runForecast(inputFromFixture(c) as any);
      const bad: string[] = [];
      out.ops.forEach((o, t) => { for (const k of ['rev', 'cost', 'surplus', 'cashOpex', 'dep', 'capex'] as const) if (!close(o[k], c.ops[t][k])) bad.push(`ops[${t}].${k} ${o[k]} vs ${c.ops[t][k]}`); });
      assert.equal(out.res.length, c.res.length, 'portfolio count');
      out.res.forEach((r, i) => {
        const want = c.res[i];
        if (!close(r.inc5, want.inc5)) bad.push(`${r.name} inc5 ${r.inc5} vs ${want.inc5}`);
        if (r.breach !== want.breach) bad.push(`${r.name} breach ${r.breach} vs ${want.breach}`);
        r.rows.forEach((row, t) => { for (const k of FIELDS) if (!close(row[k], want.rows[t][k])) bad.push(`${r.name} ${row.yr} ${k}: ${row[k]} vs ${want.rows[t][k]}`); });
      });
      assert.deepEqual(bad.slice(0, 8), []);
    });
  }
}
