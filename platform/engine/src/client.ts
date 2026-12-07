// One call that runs a whole client: works out the portfolios, pool mixes, pension/VEBA contributions and
// money from linked organizations, then runs the forecast. This is what the API calls. Everything it
// reads is in the Workspace (the firm's data plus the clients the user can see); nothing global.
import { runForecast, Rules } from './forecast.ts';
import { forecastPortfolios, holdingsSummary, partsOf, correlation, type CmaSet, type ProposalRefData, type ProposalState } from './portfolio.ts';
import { pensionEngine, type FirmCma } from './pension.ts';
import { SIMPLE_CMA, SIMPLE_COR } from './defaults.ts';
import type { Pool, Client, ForecastInput, ForecastResult, Overrides, PoolMix, Settings, PortfolioInput } from './types.ts';

export interface Workspace {
  clients: Record<string, Client>;
  proposals: Record<string, ProposalState>;
  sets: Record<string, CmaSet>;                       // CMA sets by id (firm data)
  ref: ProposalRefData;                               // blends, base set, default stresses (firm data)
  firmCma: FirmCma | null;                            // the firm's primary set, for pension/insurance
  simplePorts: { n: string; w: { eq: number; bd: number; cs: number }; stress: number }[]; // fallback portfolios
  cashYield?: number;
}

/** Three-asset statistics for the fallback portfolios (when no proposal is ready). */
export function simpleStats(w: { eq: number; bd: number; cs: number }) {
  const C = SIMPLE_CMA, K = SIMPLE_COR;
  const r = w.eq * C.eq.r + w.bd * C.bd.r + w.cs * C.cs.r, y = w.eq * C.eq.y + w.bd * C.bd.y + w.cs * C.cs.y;
  const a = w.eq * C.eq.v, b = w.bd * C.bd.v, c = w.cs * C.cs.v;
  return { r, y, v: Math.sqrt(a * a + b * b + c * c + 2 * a * b * K.eqbd + 2 * a * c * K.eqcs + 2 * b * c * K.bdcs) };
}

/** Standard pool mixes (placeholders until the firm supplies its own); balanced mixes use the simple CMA. */
export const POOL_MIXES: Record<string, PoolMix> = (() => {
  const M: Record<string, any> = {
    mm: { n: 'Money market', r: 0.030, v: 0.005, eq: 0, fi: 0, dur: 0.1 },
    stfi: { n: 'Short-term fixed income (1–3 yr)', r: 0.036, v: 0.02, eq: 0, fi: 1, dur: 1.8 },
    itfi: { n: 'Intermediate fixed income', r: 0.041, v: 0.045, eq: 0, fi: 1, dur: 4.5 },
    core: { n: 'Core bonds', r: 0.04375, v: 0.065, eq: 0, fi: 1, dur: 6 },
    cons: { n: 'Conservative 30/70', eq: 0.3, fi: 0.7, dur: 6 },
    bal: { n: 'Balanced 60/40', eq: 0.6, fi: 0.4, dur: 6 },
    grow: { n: 'Growth 80/20', eq: 0.8, fi: 0.2, dur: 6 },
  };
  for (const k of ['cons', 'bal', 'grow']) { const s = simpleStats({ eq: M[k].eq, bd: M[k].fi, cs: 0 }); M[k].r = s.r; M[k].v = s.v; }
  return M;
})();

/** Pool mix from the holdings tagged to that pool in the client's proposal (null when none). */
export function poolMixFromHoldings(st: ProposalState, set: CmaSet, ref: ProposalRefData, poolId: string): PoolMix | null {
  const sl = set.sl, N = sl.length, C = correlation(sl, set.C), w = Array(N).fill(0);
  let tot = 0, un = 0, fmv = 0, fk = true;
  st.H.rows.filter(h => h.pool === poolId && typeof h.mv === 'number' && isFinite(h.mv) && h.mv > 0).forEach(h => {
    const pp = partsOf(h.sl, sl, ref); tot += h.mv!;
    if (!pp) un += h.mv!; else pp.forEach(([id, f]) => (w[sl.findIndex(s => s.id === id)] += h.mv! * f));
    if (typeof h.er === 'number' && isFinite(h.er)) fmv += h.mv! * h.er; else fk = false;
  });
  if (tot <= 0) return null;
  const x = w.map(v => v / tot); let r = 0, v2 = 0, eq = 0, fi = 0, ds = 0, dk = true;
  x.forEach((a, i) => { r += a * sl[i].r; if (sl[i].g === 'Public equity') eq += a; if (sl[i].g === 'Fixed income') { fi += a; if (sl[i].d != null) ds += a * sl[i].d!; else if (a > 0) dk = false; } });
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) v2 += x[i] * x[j] * C[i][j] * sl[i].v * sl[j].v;
  const cs = sl.find(s => /cash/i.test(s.n)); r += (un / tot) * (cs ? cs.r : 0.03);
  return { n: 'From holdings', r, v: Math.sqrt(Math.max(0, v2)), eq, fi, dur: fi > 0 && dk && ds > 0 ? ds / fi : 4, fee: fk ? fmv / tot : 0 };
}

/** How a pool is invested today ('cur') or as recommended ('rec'): a standard mix, or its tagged holdings. */
export function poolMix(ws: Workspace, key: string, q: Pool, side: 'cur' | 'rec'): PoolMix {
  const c = q[side] as string, st = ws.proposals[key], set = st && ws.sets[st.cma];
  if (c === 'hold' && st && set) { const m = poolMixFromHoldings(st, set, ws.ref, q.id!); if (m) return m; }
  return POOL_MIXES[c === 'hold' ? (side === 'cur' ? 'mm' : 'stfi') : c] || POOL_MIXES.mm;
}

/** Which proposal slots the forecast shows (Current + chosen recommendation, or the team's picks). */
function proposalSlots(d: Client, st: ProposalState): number[] | null {
  const ps = d.pset || { base: 'cur' }, cmp = st.cmp;
  const sh = (ps.show && ps.show.length ? ps.show : [cmp]).map(Number).filter((i, j, a) => i >= 1 && i <= 3 && a.indexOf(i) === j);
  if (ps.base === 'none') return sh.length ? sh : [cmp];
  if (!ps.show) return null;
  return [0, ...sh];
}

export function portfoliosFor(ws: Workspace, key: string, S: Settings): { linked: boolean; list: PortfolioInput[]; why?: string } {
  const fallback = () => ws.simplePorts.map(p => ({ n: p.n, w: p.w as any, st: simpleStats(p.w), stress: p.stress }));
  if (S.psrc !== 'linked') return { linked: false, list: fallback() };
  const st = ws.proposals[key], set = st && ws.sets[st.cma];
  if (!st || !set) return { linked: false, list: fallback(), why: 'Portfolio proposal not ready.' };
  const Hs = holdingsSummary(st.H, set.sl, ws.ref);
  const curHold = Hs.tot > 0 && Hs.w.slice(0, set.sl.length).some((x: number) => isFinite(x) && x > 0);
  const L = forecastPortfolios(st, set, ws.ref, { currentFromHoldings: curHold, slots: proposalSlots(ws.clients[key], st) });
  if (L.ok) return { linked: true, list: L.list };
  return { linked: false, list: fallback(), why: L.why };
}

/** Everything the forecast needs for one client, assembled from the workspace (also what headline tests take). */
export function forecastInputFor(ws: Workspace, key: string, S: Settings, overrides: Overrides | null = null, depth = 0): ForecastInput {
  const d = ws.clients[key]; if (!d) throw new Error(`no client ${key}`);
  const R = new Rules(d, S, overrides), WB = R.workbook, st = ws.proposals[key], set = st && ws.sets[st.cma];
  const poolMixes: ForecastInput['poolMixes'] = {};
  for (const q of (d.pools || []).filter(q => +q.bal > 0)) poolMixes[q.id!] = { cur: poolMix(ws, key, q, 'cur'), rec: poolMix(ws, key, q, 'rec') };
  let pensionContrib: number[] | null = null;
  if (!WB) { try { const SK = R.shocks(); pensionContrib = pensionEngine(ws.firmCma).contributionsNet(d, { eq: SK.eq || 0, rate: SK.rate || 0, shlen: R.shockYears, N: 10 }); } catch { pensionContrib = null; } }
  const n = R.horizon, flows = Array(n).fill(0); let receivable = 0;
  if (!WB && depth === 0) {
    for (const g of Object.keys(ws.clients)) {
      if (g === key) continue;
      (ws.clients[g].links || []).forEach(l => {
        if (l.to !== key) return;
        receivable += +l.inrcv! || 0;
        try {
          const m = forecastClient(ws, g, { ...S, client: g }, overrides, depth + 1), r = m.res[Math.min(1, m.res.length - 1)];
          r.rows.map(x => ((x.lout || []).find((z: any) => z.to === key)?.amt) || 0).slice(0, n).forEach((v: number, t: number) => (flows[t] += v));
        } catch { /* a giver that cannot be forecast sends nothing, as today */ }
      });
    }
  }
  return {
    client: d, settings: S, overrides, market: { cashYield: ws.cashYield ?? SIMPLE_CMA.cs.y },
    portfolios: portfoliosFor(ws, key, S), poolMixes, pensionContrib,
    linkIn: { flows, receivable }, knownClient: k => !!ws.clients[k],
  };
}

export function forecastClient(ws: Workspace, key: string, S: Settings, overrides: Overrides | null = null, depth = 0): ForecastResult {
  return runForecast(forecastInputFor(ws, key, S, overrides, depth));
}
