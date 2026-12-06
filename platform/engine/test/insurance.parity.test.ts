// Parity: insurance/captive reviews and the built-in pension example match the current tool.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { insuranceEngine } from '../src/insurance.ts';
import { pensionEngine } from '../src/pension.ts';
import { diff } from './pension.parity.test.ts';

const R = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'parity', 'fixtures', '_reviews.json'), 'utf8'));
const J = (x: any) => JSON.parse(JSON.stringify(x));
for (const c of R.insurance) test(`insurance ${c.name || c.key}`, () => {
  assert.deepEqual(diff(J(insuranceEngine(R.cmaFC).review(c.ins)), c.res, 'ins'), []);
});
test('pension example (golden figures)', () => {
  const got = J(pensionEngine(R.cmaFC).pension({ pen: R.pensionExample.pen } as any));
  assert.deepEqual(diff(got, R.pensionExample.res, 'pen'), []);
  assert.ok(Math.abs(got.fr0 - 0.920635) < 1e-6 && Math.abs(got.ldv01 - 146.16) < 0.01);
});
