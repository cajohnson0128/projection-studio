// End to end: from the saved client records, proposals and firm data alone (no captured side inputs),
// forecastClient reproduces the current tool's results on every reference client and scenario.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { forecastClient, type Workspace } from '../src/client.ts';

const FIX = path.join(import.meta.dirname, '..', '..', 'parity', 'fixtures');
const REF = JSON.parse(fs.readFileSync(path.join(FIX, '_proposal-variants.json'), 'utf8')).ref;
const close = (a: any, b: any) => (typeof b === 'string' ? String(a) === b : b == null ? a == null : Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-9));
const FIELDS = ['end', 'dist', 'ret', 'inc', 'rs', 'days', 'gap', 'dscr', 'na', 'chk', 'sweep', 'sb', 'tax', 'pret', 'ppay', 'allP', 'hit', 'pen'];

export function workspaceFromFixture(fx: any): Workspace {
  return { clients: fx.ws.clients, proposals: fx.ws.proposals, sets: fx.ws.sets, ref: REF, firmCma: fx.pension.cmaFC, simplePorts: fx.ws.simplePorts };
}

for (const f of fs.readdirSync(FIX).filter(f => f.endsWith('.json') && !f.startsWith('_')).sort()) {
  const fx = JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8')), ws = workspaceFromFixture(fx);
  for (const [cn, c] of Object.entries<any>(fx.cases)) {
    test(`e2e ${fx.id} / ${cn}`, () => {
      const out = forecastClient(ws, c.settings.client, c.settings), bad: string[] = [];
      assert.deepEqual(out.res.map(r => r.name), c.res.map((r: any) => r.n), 'portfolios');
      out.res.forEach((r, i) => r.rows.forEach((row, t) => { for (const k of FIELDS) if (!close(row[k], c.res[i].rows[t][k])) bad.push(`${r.name} ${row.yr} ${k}: ${row[k]} vs ${c.res[i].rows[t][k]}`); }));
      assert.deepEqual(bad.slice(0, 6), []);
    });
  }
}
