// Connectors bring data in. Each one turns an outside format into the tool's own records, with the
// problems it found, before anything is saved. File upload is the first source; a live feed (custodian,
// accounting system, market data vendor) is another connector with the same output, added per firm later.
import { parseCsv, num, norm } from './csv.ts';
import { FIRM_DATA_KINDS } from '../firmdata.ts';

export interface ImportPlan {
  records: { kind: 'client' | 'proposal'; key: string; data: any }[];
  firmData: { kind: string; data: any; asOf?: string; note?: string }[];
  warnings: string[]; errors: string[];
}
export interface ConnectorContext {
  client?: string; set?: string; kind?: string; asOf?: string;
  getRecord: (kind: 'client' | 'proposal', key: string) => Promise<any | undefined>;
  activeFirmData: (kind: string) => Promise<any | undefined>;
}
export interface Connector {
  id: string; title: string; dataKind: 'client' | 'market'; format: 'json' | 'csv'; help: string;
  parse(body: string, ctx: ConnectorContext): Promise<ImportPlan>;
}
const plan = (): ImportPlan => ({ records: [], firmData: [], warnings: [], errors: [] });
const KEY = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/;
const SERIES = ['core', 'gifts', 'other', 'direct', 'admin'] as const;

function jsonBody(body: string, P: ImportPlan) { try { return JSON.parse(body); } catch (e: any) { P.errors.push(`Not valid JSON: ${e.message}`); return undefined; } }

function checkClient(key: string, c: any, P: ImportPlan) {
  if (!KEY.test(key)) { P.errors.push(`Client key "${key}": letters, digits, dot, dash or underscore.`); return false; }
  if (!c || typeof c !== 'object') { P.errors.push(`Client ${key}: record must be an object.`); return false; }
  if (!c.name) P.warnings.push(`Client ${key}: no name.`);
  const yrs = Array.isArray(c.yrs) ? c.yrs.length : null;
  for (const k of SERIES) {
    if (!Array.isArray(c[k])) { P.errors.push(`Client ${key}: ${k} must be a list of yearly figures.`); return false; }
    if (yrs != null && c[k].length !== yrs) P.errors.push(`Client ${key}: ${k} has ${c[k].length} years but yrs lists ${yrs}.`);
    if (c[k].some((x: any) => typeof x !== 'number' || !isFinite(x))) P.errors.push(`Client ${key}: ${k} must hold numbers only.`);
  }
  return true;
}

export const CONNECTORS: Record<string, Connector> = {
  'client-json': {
    id: 'client-json', title: 'Client records (JSON)', dataKind: 'client', format: 'json',
    help: 'One object {key, client, proposal?}, a list of them, or the saved-workspace shape {clients: {key: record}, proposals: {key: proposal}}.',
    async parse(body) {
      const P = plan(), j = jsonBody(body, P); if (j === undefined) return P;
      const items: { key: string; client?: any; proposal?: any }[] = [];
      if (j && j.clients && typeof j.clients === 'object' && !Array.isArray(j.clients)) {
        for (const k of Object.keys(j.clients)) items.push({ key: k, client: j.clients[k], proposal: j.proposals?.[k] });
        for (const k of Object.keys(j.proposals || {})) if (!j.clients[k]) items.push({ key: k, proposal: j.proposals[k] });
      } else for (const x of Array.isArray(j) ? j : [j]) items.push(x || {});
      for (const it of items) {
        const key = String(it.key || '');
        if (it.client !== undefined && checkClient(key, it.client, P)) P.records.push({ kind: 'client', key, data: it.client });
        if (it.proposal !== undefined) {
          if (!it.proposal || typeof it.proposal.cma !== 'string' || !Array.isArray(it.proposal.W)) P.errors.push(`Proposal ${key}: needs cma (set id) and W (allocations).`);
          else P.records.push({ kind: 'proposal', key, data: it.proposal });
        }
      }
      if (!P.records.length && !P.errors.length) P.errors.push('Nothing to import.');
      return P;
    },
  },

  'financials-csv': {
    id: 'financials-csv', title: 'Audited financials by year (CSV)', dataKind: 'client', format: 'csv',
    help: 'First row: "line" then the fiscal years (e.g. line,2022,2023,2024). Rows: core, gifts, other, direct, admin (required) and any balance-sheet lines the tool reads (port, cash, debt, ppe, …). Accounting negatives and commas are fine. Needs ?client=<key>; creates the client if new (add ?name=).',
    async parse(body, ctx) {
      const P = plan(), key = ctx.client || '';
      if (!KEY.test(key)) { P.errors.push('Add ?client=<key> to say which client these figures belong to.'); return P; }
      const rows = parseCsv(body); if (rows.length < 2) { P.errors.push('Needs a header row and at least one line.'); return P; }
      const yrs = rows[0].slice(1).map(y => Number(y.replace(/^fy\s*/i, '')));
      if (!yrs.length || yrs.some(y => !Number.isInteger(y) || y < 1900 || y > 2200)) { P.errors.push('Header must be "line" followed by fiscal years, e.g. line,2023,2024.'); return P; }
      if (yrs.some((y, i) => i && y !== yrs[i - 1] + 1)) P.errors.push('Years must be consecutive and in order (oldest first).');
      const cur = (await ctx.getRecord('client', key)) || { name: (ctx as any).name || key };
      const c = { ...cur, yrs, hist: { ...(cur.hist || {}) } };
      const seen = new Set<string>();
      for (const r of rows.slice(1)) {
        const line = norm(r[0]); if (!line) continue;
        const vals = yrs.map((_, i) => num(r[i + 1]));
        if (vals.some(v => Number.isNaN(v))) { P.errors.push(`Line ${r[0]}: a value is not a number.`); continue; }
        seen.add(line);
        if ((SERIES as readonly string[]).includes(line)) c[line] = vals.map(v => v ?? 0);
        else c.hist[line] = vals;
      }
      for (const k of SERIES) if (!seen.has(k)) P.errors.push(`Missing required line "${k}".`);
      for (const k of ['port', 'res', 'noncash', 'capex', 'principal', 'interest']) { const h = c.hist[k]; if (h && h[h.length - 1] != null) c[k] = h[h.length - 1]; }
      if (!P.errors.length) P.records.push({ kind: 'client', key, data: c });
      return P;
    },
  },

  'holdings-csv': {
    id: 'holdings-csv', title: 'Holdings statement (CSV)', dataKind: 'client', format: 'csv',
    help: 'Columns: ticker or id, description, market_value, asset_class (class id such as FC-LCG, or a blend BL:LC), optional expense_ratio, pool. Replaces the holdings on the client\'s proposal. Needs ?client=<key>; add ?asof=YYYY-MM-DD.',
    async parse(body, ctx) {
      const P = plan(), key = ctx.client || '';
      if (!KEY.test(key)) { P.errors.push('Add ?client=<key>.'); return P; }
      const prop = await ctx.getRecord('proposal', key);
      if (!prop) { P.errors.push(`Client ${key} has no portfolio proposal yet; save one first.`); return P; }
      const sets = await ctx.activeFirmData('cma_sets'), set = sets?.[prop.cma], ref = await ctx.activeFirmData('proposal_ref');
      const rows = parseCsv(body); if (rows.length < 2) { P.errors.push('Needs a header row and at least one holding.'); return P; }
      const h = rows[0].map(norm), col = (...n: string[]) => h.findIndex(x => n.includes(x));
      const ci = { id: col('ticker', 'id', 'symbol', 'cusip'), desc: col('description', 'desc', 'name', 'security'), mv: col('market_value', 'mv', 'value', 'amount'),
        sl: col('asset_class', 'sl', 'class'), er: col('expense_ratio', 'er', 'fee'), pool: col('pool') };
      if (ci.mv < 0) { P.errors.push('Needs a market_value column.'); return P; }
      const ids = new Set((set?.sl || []).map((s: any) => s.id)), blends = ref?.blends || {};
      const out: any[] = [];
      rows.slice(1).forEach((r, i) => {
        const mv = num(r[ci.mv]); if (mv == null) return;
        if (Number.isNaN(mv)) { P.errors.push(`Row ${i + 2}: market value "${r[ci.mv]}" is not a number.`); return; }
        const sl = ci.sl >= 0 ? r[ci.sl] : '', er = ci.er >= 0 ? num(r[ci.er]) : null;
        const known = !sl || ids.has(sl) || (sl.startsWith('BL:') && blends[sl.slice(3)]);
        if (!known) P.warnings.push(`Row ${i + 2}: asset class "${sl}" is not in set ${prop.cma}; it will count as unclassified.`);
        const row: any = { id: ci.id >= 0 ? r[ci.id] : '', desc: ci.desc >= 0 ? r[ci.desc] : '', mv, ok: true };
        if (sl) row.sl = sl; if (er != null && !Number.isNaN(er)) { row.er = er > 0.2 ? er / 100 : er; row.erSrc = 'upload'; }
        if (ci.pool >= 0 && r[ci.pool]) row.pool = r[ci.pool];
        out.push(row);
      });
      if (!out.length && !P.errors.length) P.errors.push('No holdings with a market value.');
      if (!P.errors.length) P.records.push({ kind: 'proposal', key, data: { ...prop, H: { ...(prop.H || {}), rows: out, asof: ctx.asOf ?? prop.H?.asof ?? null } } });
      return P;
    },
  },

  'cma-csv': {
    id: 'cma-csv', title: 'Capital market assumptions (CSV)', dataKind: 'market', format: 'csv',
    help: 'One row per asset class: id, name, group, return, volatility, optional yield, duration; then optional correlation columns headed by each class id (full matrix). Percent or decimals. Needs ?set=<set id>; creates a draft of the CMA sets with this set replaced, for approval. Add ?asof=YYYY-MM-DD.',
    async parse(body, ctx) {
      const P = plan(), sid = ctx.set || '';
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(sid)) { P.errors.push('Add ?set=<set id>.'); return P; }
      const rows = parseCsv(body); if (rows.length < 2) { P.errors.push('Needs a header row and at least one asset class.'); return P; }
      const raw = rows[0], h = raw.map(norm), col = (...n: string[]) => h.findIndex(x => n.includes(x));
      const ci = { id: col('id'), n: col('name', 'n', 'asset_class'), g: col('group', 'g'), r: col('return', 'expected_return', 'r'), v: col('volatility', 'risk', 'sd', 'v'), y: col('yield', 'y'), d: col('duration', 'd') };
      if (ci.id < 0 || ci.r < 0 || ci.v < 0) { P.errors.push('Needs id, return and volatility columns.'); return P; }
      const body_ = rows.slice(1), ids = body_.map(r => r[ci.id]);
      const sl = body_.map(r => {
        const o: any = { id: r[ci.id], n: ci.n >= 0 ? r[ci.n] : r[ci.id], g: ci.g >= 0 ? r[ci.g] : '', r: num(r[ci.r]), v: num(r[ci.v]), y: ci.y >= 0 ? num(r[ci.y]) : null, d: ci.d >= 0 ? num(r[ci.d]) : null, src: 'upload' };
        return o;
      });
      const cc = ids.map(id => raw.findIndex(x => x === id));
      let C: number[][] | null = null;
      if (cc.every(i => i >= 0)) C = body_.map(r => cc.map(i => num(r[i]) as number));
      else if (cc.some(i => i >= 0)) P.errors.push('Correlation columns must cover every class id, or be left out.');
      const cur = (await ctx.activeFirmData('cma_sets')) || {};
      if (cur[sid]) P.warnings.push(`Replaces set ${sid} (${cur[sid].sl.length} classes) in a new draft.`);
      P.firmData.push({ kind: 'cma_sets', data: { ...cur, [sid]: { sl, C } }, asOf: ctx.asOf, note: `Upload: set ${sid}` });
      return P;
    },
  },

  'firm-data-json': {
    id: 'firm-data-json', title: 'Firm data (JSON)', dataKind: 'market', format: 'json',
    help: `Any one kind of firm data as JSON, saved as a draft for approval. Needs ?kind= one of ${Object.keys(FIRM_DATA_KINDS).join(', ')}.`,
    async parse(body, ctx) {
      const P = plan();
      if (!ctx.kind || !FIRM_DATA_KINDS[ctx.kind]) { P.errors.push(`Add ?kind= one of ${Object.keys(FIRM_DATA_KINDS).join(', ')}.`); return P; }
      const j = jsonBody(body, P); if (j !== undefined) P.firmData.push({ kind: ctx.kind, data: j, asOf: ctx.asOf });
      return P;
    },
  },
};
