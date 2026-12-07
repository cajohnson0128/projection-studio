// Parity: liquidity tiers and "all pools together in one bad year" match the current tool on every
// reference client, every stress, current and recommended, and a few setting variants.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tierReview, allPoolsTogether } from '../src/liquidity.ts';
import { workspaceFromFixture } from './client.e2e.test.ts';

const FIX = path.join(import.meta.dirname, '..', '..', 'parity', 'fixtures');
const L = JSON.parse(fs.readFileSync(path.join(FIX, '_liquidity.json'), 'utf8'));
const J = (x: any) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === 'number' && !isFinite(v) ? String(v) : v)));
export function diff(a: any, b: any, at = '', out: string[] = []): string[] {
  if (out.length > 8) return out;
  if (typeof b === 'number' || typeof a === 'number') { if (!(typeof a === 'number' && typeof b === 'number' && (a === b || Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-9)))) out.push(`${at}: ${a} vs ${b}`); return out; }
  if (b === null || typeof b !== 'object') { if (a !== b && !(a == null && b == null)) out.push(`${at}: ${JSON.stringify(a)?.slice(0, 80)} vs ${JSON.stringify(b)?.slice(0, 80)}`); return out; }
  if (a == null || typeof a !== 'object') { out.push(`${at}: missing`); return out; }
  for (const k of Object.keys(b)) diff(a[k], b[k], at + '.' + k, out);
  return out;
}
const files = Object.fromEntries(fs.readdirSync(FIX).filter(f => f.endsWith('.json') && !f.startsWith('_')).map(f => { const x = JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8')); return [x.id, x]; }));

for (const c of L.clients) {
  const fx = files[c.id], ws = workspaceFromFixture(fx), base = fx.cases.base.settings;
  test(`liquidity tiers ${c.id}`, () => {
    for (const k of c.cases) {
      const S = { ...base, ...(k.ov || {}) }, T: any = tierReview(ws, c.key, S, { stress: k.stress, ri: k.ri, calls: k.calls });
      const { cfg, sk, M, Ms, ...want } = k.T;
      const got = J({ ...T, M: undefined, Ms: undefined });
      assert.deepEqual(diff(got, want, `${k.name || k.stress}/${k.ri}`), []);
      assert.equal(T.head, k.head);
    }
  });
  test(`all pools together ${c.id}`, () => {
    for (const w of ['cur', 'rec'] as const) assert.deepEqual(diff(J(allPoolsTogether(ws, c.key, base, w)), c.together[w], w), []);
  });
}
