// Portfolio statistics: expected return, volatility, yield, duration, fees and one-year stress for the
// Current, Recommended and variation portfolios, from the firm's capital market assumptions (CMA set).
// Ported from the current tool's Portfolio proposal module (calc, holdings, portfolio, curFeeFix, IAM.prop).

/** One asset class in a CMA set. h/q are the two-factor loadings used when no full correlation matrix is given. */
export interface AssetClass {
  id: string; n: string; g: string; r: number; v: number; y?: number | null; yp?: number | null; d?: number | null; st?: number | null;
  h?: number; q?: number; grp?: string; src?: string; [k: string]: unknown;
}
export interface CmaSet { sl: AssetClass[]; C: number[][] | null }
export interface Holding { id?: string; desc?: string; mv?: number; sl?: string; er?: number; pool?: string; [k: string]: unknown }
export interface HoldingsBook { stmt?: number | null; rows: Holding[]; asof?: string | null; adv?: unknown }
/** A client's proposal: which CMA set, the four allocations (last slot = unclassified), fees per class, holdings. */
export interface ProposalState {
  cma: string; W: number[][]; FEE: number[]; H: HoldingsBook; HR?: HoldingsBook | null; basis?: string; rbasis?: string;
  cmp: number; curRef?: boolean; [k: string]: unknown;
}
/** Firm-level reference data the proposal math needs besides the CMA set itself. */
export interface ProposalRefData {
  blends: Record<string, { n: string; fc: [string, number][]; wb: [string, number][] }>;
  baseSet: AssetClass[];                       // the firm's primary set, used to match blend parts by name
  stressDefaults: Record<string, number[]>;    // [one-year stress, yield] by class id when a set leaves them blank
}

const SLOT_NAMES = ['Current', 'Recommended', 'Variation 1', 'Variation 2'];
const normN = (s: unknown) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

export function correlation(sl: AssetClass[], C: number[][] | null): number[][] {
  if (C) return C;
  const n = sl.length, ok = sl.map(s => isFinite(s.h!) && isFinite(s.q!) && s.h! * s.h! + s.q! * s.q! <= 1.00000001), M: number[][] = [];
  for (let i = 0; i < n; i++) { M.push([]); for (let j = 0; j < n; j++) M[i].push(i === j ? 1 : ok[i] && ok[j] ? sl[i].h! * sl[j].h! + sl[i].q! * sl[j].q! : NaN); }
  return M;
}

/** "Valid" when the matrix is positive semi-definite (Cholesky with tolerance), else the reason. */
export function psdStatus(C: number[][], tol = 1e-8): string {
  const n = C.length, L = C.map(() => Array(n).fill(0));
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    if (!isFinite(C[i][j])) return 'Missing values';
    let s = C[i][j]; for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
    if (i === j) { if (s < -tol) return 'Not PSD'; L[i][i] = s <= tol ? 0 : Math.sqrt(s); }
    else { if (L[j][j] > tol) L[i][j] = s / L[j][j]; else if (Math.abs(s) <= tol) L[i][j] = 0; else return 'Not PSD'; }
  }
  return 'Valid';
}

export function weightStatus(w: number[]): string {
  const t = w.reduce((a, b) => a + b, 0);
  if (w.some(x => !isFinite(x)) || Math.abs(t - 1) > 1e-6 || Math.min(...w) < 0 || Math.max(...w) > 1) return 'Check weights';
  if (w[w.length - 1] > 1e-6) return 'Unclassified weight';
  return 'Ready';
}

/** Class id (or blend "BL:xx") -> parts in this set, or null when it does not map. */
export function partsOf(id: string | undefined, sl: AssetClass[], ref: ProposalRefData): [string, number][] | null {
  if (!id || id === 'UNCL') return null;
  const ids = sl.map(s => s.id);
  if (id.startsWith('BL:')) {
    const b = ref.blends[id.slice(3)]; if (!b) return null;
    for (const k of ['fc', 'wb'] as const) if (b[k].every(([x]) => ids.includes(x))) return b[k];
    const m = b.fc.map(([x, f]) => {
      const fc = ref.baseSet.find(s => s.id === x), t = fc && sl.find(s => normN(s.n.replace(/\(.*\)/, '')) === normN(fc.n.replace(/\(.*\)/, '')));
      return t ? ([t.id, f] as [string, number]) : null;
    });
    return m.every(Boolean) ? (m as [string, number][]) : null;
  }
  return ids.includes(id) ? [[id, 1]] : null;
}

/** Holdings roll-up: mapping status per row, total, class weights (last slot unclassified), weighted fund fee. */
export function holdingsSummary(H: HoldingsBook, sl: AssetClass[], ref: ProposalRefData) {
  const ids = sl.map(s => s.id); let tot = 0, uncl = 0, bad = 0, feeMV = 0, feeKnown = true;
  const N = sl.length, by = Array(N + 1).fill(0);
  const rows = H.rows.map(h => {
    const blank = !h.id && !h.desc && !(h.mv! > 0) && !h.sl; if (blank) return { ...h, st: '' };
    let st: string; const pp = partsOf(h.sl, sl, ref);
    if ((!h.id && !h.desc) || typeof h.mv !== 'number' || !isFinite(h.mv) || h.mv < 0) st = 'Check holding'; else if (!pp) st = 'Unclassified'; else st = 'Mapped';
    if (h.pool && st !== 'Check holding') return { ...h, st: 'Other pool' };
    if (st === 'Check holding') bad++;
    else {
      tot += h.mv!;
      if (st === 'Mapped') pp!.forEach(([id, f]) => (by[ids.indexOf(id)] += h.mv! * f)); else { by[N] += h.mv!; uncl += h.mv!; }
      if (typeof h.er === 'number' && isFinite(h.er) && h.er >= 0) feeMV += h.mv! * h.er; else feeKnown = false;
    }
    return { ...h, st };
  });
  const n = rows.filter(r => r.st !== '').length;
  const status = n === 0 ? 'No holdings' : bad > 0 || !(tot > 0) ? 'Check holdings'
    : typeof H.stmt === 'number' && isFinite(H.stmt) && Math.abs(H.stmt - tot) > 0.01 ? 'Does not reconcile' : uncl > 0 ? 'Unclassified holdings' : 'Ready';
  return { rows, tot, uncl, status, w: tot > 0 ? by.map(x => x / tot) : Array(N + 1).fill(NaN), fee: tot > 0 && feeKnown ? feeMV / tot : null, feeKnown };
}

export interface PortfolioStatsRow { n: string; w: number[]; st: string; grp: Record<string, number>; r: number | null; y: number | null; v: number | null; d: number | null; real: number | null; fee: number | null; net: number | null; feeAssumed?: boolean }

/** Return, yield, volatility, duration and turnover vs Current for each named allocation. */
export function portfolioStats(sl: AssetClass[], W: Record<string, number[]>, corrStatus: string, C: number[][], opt: { curStatus?: string | null; fees?: (number | null)[] } = {}): PortfolioStatsRow[] {
  const names = Object.keys(W), cur = W[names[0]], curSt = opt.curStatus && opt.curStatus !== 'Ready' ? opt.curStatus : weightStatus(cur);
  const groups = [...new Set(sl.map(s => s.g)), 'Unclassified'];
  return names.map((n, k) => {
    const w = W[n], st = k === 0 ? curSt : weightStatus(w), ready = st === 'Ready';
    const N = sl.length, grp: Record<string, number> = {}; groups.forEach(g => (grp[g] = 0)); w.forEach((x, i) => (grp[i < N ? sl[i].g : 'Unclassified'] += x));
    let r: number | null = null, y: number | null = null, v: number | null = null, d: number | null = null, real: number | null = null;
    if (ready) {
      r = 0; y = 0;
      sl.forEach((s, i) => { r! += w[i] * s.r; if (w[i] > 0 && s.y == null) y = NaN; else if (w[i] > 0) y! += w[i] * s.y!; });
      if (!isFinite(y!)) y = null;
      if (corrStatus === 'Valid') { let q = 0; for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) q += w[i] * w[j] * C[i][j] * sl[i].v * sl[j].v; v = Math.sqrt(Math.max(0, q)); }
      const fi = grp['Fixed income'];
      if (fi > 0) { let s = 0, ok = true; sl.forEach((x, i) => { if (x.g === 'Fixed income' && w[i] > 0) { if (x.d == null) ok = false; else s += w[i] * x.d; } }); d = ok ? s / fi : null; }
      if (curSt === 'Ready') real = Array.from({ length: Math.max(w.length, cur.length) }, (_, i) => Math.abs((+w[i] || 0) - (+cur[i] || 0))).reduce((a, b) => a + b, 0) / 2;
    }
    const fee = opt.fees && isFinite(opt.fees[k]!) ? opt.fees[k]! : null, net = r != null && fee != null ? r - fee : null;
    return { n: n === 'Proposed' ? 'Recommended' : n, w, st, grp, r, y, v, d, real, fee, net };
  });
}

/** All four proposal portfolios for a client, with holdings-based Current/Recommended where chosen. */
export function proposalStats(st: ProposalState, set: CmaSet, ref: ProposalRefData, opts: { currentFromHoldings: boolean }) {
  const sl = set.sl, n = sl.length;
  const Hs = holdingsSummary(st.H, sl, ref), hb = st.basis === 'holdings';
  const HsR = st.rbasis === 'holdings' && st.HR && st.HR.rows.length ? holdingsSummary(st.HR, sl, ref) : null;
  const W = st.W.map((w, i) => (i === 0 && hb ? Hs.w : i === 1 && HsR ? HsR.w : w));
  const fr = (w: number[]) => w.slice(0, n).reduce((a, x, i) => a + x * st.FEE[i], 0);
  const C = correlation(sl, set.C), corr = psdStatus(C);
  const named: Record<string, number[]> = {}; ['Current', 'Proposed', 'Variation 1', 'Variation 2'].forEach((k, i) => (named[k] = W[i]));
  let ports = portfolioStats(sl, named, corr, C, { curStatus: hb ? Hs.status : null, fees: W.map((w, i) => (i === 0 && hb ? Hs.fee : i === 1 && HsR ? HsR.fee : fr(w))) });
  // No current holdings: Current is an estimate or a reference, so it borrows the recommendation's fee.
  if (!opts.currentFromHoldings) {
    const rc = ports[st.cmp], p0 = ports[0];
    if (rc && rc.fee != null && p0.r != null) { ports = ports.slice(); ports[0] = { ...p0, fee: rc.fee, net: p0.r - rc.fee, feeAssumed: true }; }
  }
  return { ports, Hs, HsR, corr };
}

/** The portfolios the Financial forecast runs on (IAM.prop): stats net of fees, yield, one-year stress, group split. */
export function forecastPortfolios(st: ProposalState, set: CmaSet, ref: ProposalRefData, opts: { currentFromHoldings: boolean; slots?: number[] | null }) {
  const { ports } = proposalStats(st, set, ref, opts);
  const sl = set.sl, N = sl.length, IX = opts.slots || [0, st.cmp], list: any[] = [];
  for (const i of IX) {
    const p = ports[i]; if (!p) continue;
    if (p.r == null || p.v == null) {
      if (IX.indexOf(i) > 1) continue;
      return { ok: false as const, why: `${p.n} allocation: ${p.st !== 'Ready' ? p.st.toLowerCase() : 'volatility not available'}${i === 0 && st.basis === 'holdings' ? " (enter the client's holdings)" : ''}.` };
    }
    const w = p.w.slice(0, N);
    const sd = (j: number) => ref.stressDefaults[sl[j].id] || [];
    const y = p.y != null ? p.y : w.reduce((a, x, j) => a + x * (sl[j].y != null ? sl[j].y! : sl[j].yp != null ? sl[j].yp! : sd(j)[1] || 0), 0);
    const sh = w.reduce((a, x, j) => a + x * (sl[j].st != null ? sl[j].st! : (sd(j)[0] ?? 0)), 0);
    list.push({ n: i === 0 && st.curRef && st.basis !== 'holdings' ? '60/40 reference' : p.n, st: { r: p.net != null ? p.net : p.r, gross: p.r, fee: p.fee, y, v: p.v }, stress: sh, grp: p.grp, yProxy: p.y == null });
  }
  return { ok: true as const, list };
}

export { SLOT_NAMES };
