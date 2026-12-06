// Parity: portfolio Monte Carlo and historical-factor stress tests match the current tool exactly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { monteCarlo } from '../src/montecarlo.ts';
import { stressOf } from '../src/stress.ts';

const FIX = path.join(import.meta.dirname, '..', '..', 'parity', 'fixtures');
const load = (f: string) => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));
const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-12);

load('_montecarlo.json').forEach((c: any, i: number) => test(`monte carlo case ${i + 1}`, () => {
  const got = monteCarlo(c.ps, c.o);
  got.forEach((r, j) => {
    const w = c.res[j];
    for (const k of ['endMed', 'end5', 'end95', 'pKeep', 'pDD', 'spMed', 'sp5', 'first'] as const) assert.ok(near(r[k] as number, w[k]), `${r.n} ${k}: ${r[k]} vs ${w[k]}`);
    r.band.forEach((b, t) => b.forEach((x, q) => assert.ok(near(x, w.band[t][q]), `${r.n} band ${t}/${q}`)));
  });
}));

const S = load('_stress.json');
S.cases.forEach((c: any) => test(`stress ${c.side}`, () => {
  const got = stressOf(c.sub, S.table, S.wb2fc);
  got.v.forEach((x, i) => assert.ok(near(x, c.res.v[i]), `factor ${i}: ${x} vs ${c.res.v[i]}`));
  assert.ok(near(got.cov, c.res.cov)); assert.deepEqual(got.miss, c.res.miss);
}));
