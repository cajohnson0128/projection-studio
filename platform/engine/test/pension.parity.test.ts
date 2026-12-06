// Parity: pension and VEBA reviews and the contributions that feed the forecast match the current tool.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pensionEngine } from '../src/pension.ts';

const FIX = path.join(import.meta.dirname, '..', '..', 'parity', 'fixtures');
/** Deep compare with relative tolerance on numbers; returns the first few differences. */
export function diff(a: any, b: any, at = '', out: string[] = [], tol = 1e-9): string[] {
  if (out.length > 8) return out;
  if (typeof b === 'number' || typeof a === 'number') { if (!(typeof a === 'number' && typeof b === 'number' && (a === b || Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * tol)))) out.push(`${at}: ${a} vs ${b}`); return out; }
  if (b === null || typeof b !== 'object') { if (a !== b && !(a == null && b == null)) out.push(`${at}: ${JSON.stringify(a)?.slice(0, 60)} vs ${JSON.stringify(b)?.slice(0, 60)}`); return out; }
  if (a == null || typeof a !== 'object') { out.push(`${at}: missing`); return out; }
  for (const k of Object.keys(b)) diff(a[k], b[k], at + '.' + k, out, tol);
  return out;
}
const J = (x: any) => JSON.parse(JSON.stringify(x));

for (const f of fs.readdirSync(FIX).filter(f => f.endsWith('.json') && !f.startsWith('_')).sort()) {
  const fx = JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8')), P = fx.pension;
  if (!P || !(P.pen || P.opeb)) continue;
  test(`pension ${fx.id}`, () => {
    const E = pensionEngine(P.cmaFC), d = { pen: P.pen, opeb: P.opeb } as any;
    assert.deepEqual(diff(J(E.pension(d)), P.penResult, 'pension'), []);
    assert.deepEqual(diff(J(E.veba(d)), P.opebResult, 'veba'), []);
    for (const c of P.contrib) {
      assert.deepEqual(diff(E.contributionsNet(d, c.o), c.net, 'net'), []);
      assert.deepEqual(diff(E.contributions(d, c.o), c.gross, 'gross'), []);
    }
  });
}
