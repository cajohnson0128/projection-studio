// Firm data: the market and product inputs each firm supplies (capital market assumptions, blends,
// fallback portfolios, the primary set for pension and insurance reviews, cash yield). Each kind is
// versioned: a draft is checked on the way in, approved by an admin (by a second person when the firm
// requires it), and runs use the newest approved version, recording which one.
import { psdStatus, correlation, type CmaSet, type ProposalRefData } from '../../engine/src/portfolio.ts';
import type { FirmCma } from '../../engine/src/pension.ts';

export interface Check { level: 'error' | 'warning'; msg: string }
type Checker = (d: any) => Check[];
const num = (x: unknown) => typeof x === 'number' && isFinite(x);
const err = (msg: string): Check => ({ level: 'error', msg }), warn = (msg: string): Check => ({ level: 'warning', msg });

function checkSet(name: string, s: any): Check[] {
  const out: Check[] = [];
  if (!s || !Array.isArray(s.sl) || !s.sl.length) return [err(`${name}: needs a list of asset classes (sl).`)];
  const ids = new Set<string>();
  s.sl.forEach((a: any, i: number) => {
    const at = `${name} class ${i + 1}${a && a.n ? ` (${a.n})` : ''}`;
    if (!a || typeof a.id !== 'string' || !a.id) out.push(err(`${at}: missing id.`));
    else if (ids.has(a.id)) out.push(err(`${at}: duplicate id ${a.id}.`)); else ids.add(a.id);
    if (!num(a?.r)) out.push(err(`${at}: expected return (r) must be a number.`));
    if (!num(a?.v) || a.v < 0) out.push(err(`${at}: volatility (v) must be a number of zero or more.`));
    if (num(a?.r) && Math.abs(a.r) > 0.5) out.push(warn(`${at}: expected return ${a.r} looks like a percent, not a decimal.`));
  });
  if (s.C != null) {
    const n = s.sl.length;
    if (!Array.isArray(s.C) || s.C.length !== n || s.C.some((r: any) => !Array.isArray(r) || r.length !== n)) out.push(err(`${name}: correlation matrix must be ${n} x ${n}.`));
    else {
      for (let i = 0; i < n; i++) {
        if (Math.abs(s.C[i][i] - 1) > 1e-9) out.push(err(`${name}: correlation diagonal must be 1 (row ${i + 1}).`));
        for (let j = 0; j < i; j++) if (Math.abs(s.C[i][j] - s.C[j][i]) > 1e-9) { out.push(err(`${name}: correlation matrix is not symmetric (${i + 1},${j + 1}).`)); break; }
      }
      if (!out.some(c => c.level === 'error')) { const st = psdStatus(s.C); if (st !== 'Valid') out.push(err(`${name}: correlation matrix: ${st}.`)); }
    }
  } else {
    const st = psdStatus(correlation(s.sl, null));
    if (st !== 'Valid') out.push(warn(`${name}: no correlation matrix and the factor loadings give: ${st}.`));
  }
  return out;
}

export const FIRM_DATA_KINDS: Record<string, { title: string; check: Checker; required: boolean }> = {
  cma_sets: {
    title: 'Capital market assumption sets (asset classes, returns, risk, correlations), by set id', required: true,
    check: d => (d && typeof d === 'object' && Object.keys(d).length ? Object.entries(d).flatMap(([k, s]) => checkSet(`Set ${k}`, s)) : [err('Needs at least one set.')]),
  },
  primary_cma: {
    title: 'The firm\'s primary set, used by pension, VEBA and insurance reviews', required: true,
    check: d => checkSet('Primary set', d),
  },
  proposal_ref: {
    title: 'Blends, base set and default stress figures used by portfolio proposals', required: true,
    check: d => {
      const o: Check[] = [];
      if (!d || typeof d.blends !== 'object') o.push(err('blends is required.'));
      else for (const [k, b] of Object.entries<any>(d.blends)) {
        for (const side of ['fc', 'wb']) if (!Array.isArray(b?.[side])) o.push(err(`Blend ${k}: ${side} must be a list of [class id, weight].`));
          else { const t = b[side].reduce((s: number, x: any) => s + (+x[1] || 0), 0); if (b[side].length && Math.abs(t - 1) > 1e-6) o.push(warn(`Blend ${k}: ${side} weights add to ${t.toFixed(4)}, not 1.`)); }
      }
      if (!Array.isArray(d?.baseSet)) o.push(err('baseSet must be a list of asset classes.'));
      if (!d || typeof d.stressDefaults !== 'object') o.push(err('stressDefaults is required.'));
      return o;
    },
  },
  simple_portfolios: {
    title: 'Fallback portfolios used when a client has no proposal yet (equity / bonds / cash weights)', required: true,
    check: d => !Array.isArray(d) || !d.length ? [err('Needs a list of portfolios.')] : d.flatMap((p: any, i: number) => {
      const w = p?.w || {}, t = (+w.eq || 0) + (+w.bd || 0) + (+w.cs || 0), o: Check[] = [];
      if (!p?.n) o.push(err(`Portfolio ${i + 1}: needs a name (n).`));
      if (Math.abs(t - 1) > 1e-6) o.push(err(`Portfolio ${p?.n || i + 1}: weights add to ${t.toFixed(4)}, not 1.`));
      if (!num(p?.stress)) o.push(err(`Portfolio ${p?.n || i + 1}: one-year stress must be a number.`));
      return o;
    }),
  },
  ladder_rules: {
    title: 'Liquidity ladder: rules per rung (time to cash, worst one-year loss, horizon), candidate mixes with their rates, refill rules', required: false,
    check: d => {
      const o: Check[] = []; if (!d || typeof d !== 'object') return [err('Send an object.')];
      for (const [k, r] of Object.entries<any>(d.rules || {})) {
        if (!['operating', 'opReserve', 'strategic', 'longTerm'].includes(k)) o.push(err(`Unknown rung ${k}.`));
        for (const f of ['timeToCashDays', 'maxLoss', 'horizonYears']) if (r[f] != null && (!num(r[f]) || r[f] < 0)) o.push(err(`${k}.${f} must be a number of zero or more.`));
        if (num(r.maxLoss) && r.maxLoss > 1) o.push(warn(`${k}.maxLoss ${r.maxLoss} looks like a percent, not a decimal.`));
      }
      if (d.candidates != null) {
        if (!Array.isArray(d.candidates) || !d.candidates.length) o.push(err('candidates must be a non-empty list.'));
        else d.candidates.forEach((c: any, i: number) => { for (const f of ['r', 'v', 'eq', 'fi', 'dur', 'daysToCash', 'minHorizonYears']) if (!num(c?.[f])) o.push(err(`Candidate ${c?.id || i + 1}: ${f} must be a number.`)); if (!c?.id || !c?.n) o.push(err(`Candidate ${i + 1}: needs id and n (name).`)); });
      }
      return o;
    },
  },
  market: {
    title: 'Market rates the forecast uses (cash yield)', required: false,
    check: d => (d && d.cashYield != null && !num(d.cashYield) ? [err('cashYield must be a number (decimal, e.g. 0.03).')] : []),
  },
};

export function checkFirmData(kind: string, data: unknown): Check[] {
  const k = FIRM_DATA_KINDS[kind];
  if (!k) return [err(`Unknown firm data kind "${kind}". Known: ${Object.keys(FIRM_DATA_KINDS).join(', ')}.`)];
  try { return k.check(data); } catch (e: any) { return [err(`Could not read the data: ${e.message}`)]; }
}

export interface ActiveFirmData {
  sets: Record<string, CmaSet>; firmCma: FirmCma; ref: ProposalRefData;
  simplePorts: { n: string; w: { eq: number; bd: number; cs: number }; stress: number }[];
  market: { cashYield?: number };
  ladder?: any;
  versions: Record<string, number>;
}
