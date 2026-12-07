// Liquidity: how an organization's pools of money line up from day-to-day cash to long-term assets.
// This file carries over the current tool's two liquidity views exactly (parity-tested):
//  - tierReview: "Liquidity tiers" (operating and reserve cash sized against a chosen stress, the cost of
//    extra cash, a year-by-year stress walk, and how much money can be reached within a week … a year);
//  - allPoolsTogether: "All pools together in one bad year" on the Organization map (one severe market
//    year hits every pool; cash calls are met from the money the organization can use, tapped in order).
// The four-rung ladder that replaces them in the rebuilt tool is in ladder.ts and builds on these.
import { forecastInputFor, poolMix, type Workspace } from './client.ts';
import { runForecast, Rules, shockWeights } from './forecast.ts';
import type { Client, Pool, Settings, ForecastResult } from './types.ts';

// ---- pool taxonomy (Organization map) ------------------------------------------------------------
/** [kind, label, tier, starting mix, why]. Tier: operating | reserve | longterm | restricted | pension | insurance | other. */
export const POOL_KINDS: [string, string, string, string, string][] = [
  ['opcash', 'Operating cash', 'operating', 'stfi', ''],
  ['opres', 'Operating reserve (board policy: days or months of expenses)', 'reserve', 'stfi', "Operating reserve: the first money used in a bad year, so cash and short-term bonds; sized to the board's days-of-expenses target."],
  ['strat', 'Strategic reserve (growth, acquisitions, capital)', 'reserve', '', 'Strategic reserve: board-designated for a planned use with no regular draw; invested by its horizon.'],
  ['grantres', 'Grant payment reserve (approved grants not yet paid)', 'reserve', 'stfi', 'Grant payment reserve: grants already approved and due within a year or two, so short-term bonds.'],
  ['capres', 'Funded depreciation or capital reserve', 'reserve', 'itfi', 'Set aside for planned capital spending: intermediate bonds timed to the capital plan.'],
  ['quasi', 'Board-designated (quasi) endowment', 'longterm', '', ''],
  ['endow', 'Donor-restricted endowment', 'restricted', '', 'Donor-restricted endowment: invested for the long term under the spending policy (UPMIFA); principal cannot be spent.'],
  ['temp', 'Purpose- or time-restricted gifts', 'restricted', 'itfi', 'Restricted for near-term use: capital preserved until it is spent.'],
  ['split', 'Split-interest gifts (gift annuities, remainder trusts)', 'restricted', 'cons', 'Split-interest gifts: payments owed to donors come first, so a conservative mix sized to the payout obligations; state reserve rules apply to gift annuities.'],
  ['pens', 'Defined benefit pension', 'pension', 'core', ''],
  ['veba', 'VEBA', 'pension', 'cons', 'VEBA: liability-driven like a pension, with health-care cost inflation and benefit payments; a conservative mix as the starting point.'],
  ['selfins', "Self-insurance trust (malpractice, workers' comp, health plan)", 'insurance', 'itfi', "Self-insurance trust: bonds matched to expected claim payments; the actuary's payout pattern should set the duration."],
  ['captive', 'Captive insurer reserves', 'insurance', 'core', ''],
  ['bondproc', 'Bond proceeds or construction fund', 'restricted', 'stfi', "Bond proceeds: short horizon, limited to the indenture's permitted investments; earnings above the bond yield may be subject to arbitrage rebate (check with bond counsel)."],
  ['dsrf', 'Debt service reserve fund', 'restricted', 'stfi', "Debt service reserve: held under the indenture's permitted investments and valuation rules; usually short to intermediate high-quality bonds; arbitrage limits may apply."],
  ['trustee', 'Other trustee-held funds', 'restricted', 'stfi', 'Held by a trustee under an agreement: invested within its permitted investments.'],
  ['defcomp', 'Nonqualified deferred compensation (457(f), rabbi trust)', 'restricted', 'ns', "Deferred compensation: usually mirrors participants' notional investment choices, so no allocation recommendation here."],
  ['dc', 'Participant-directed retirement plan (403(b), 401(k))', 'other', 'ns', 'Participant-directed plan: listed for completeness; participants choose the investments, so out of scope for an allocation recommendation.'],
  ['other', 'Other pool', 'other', '', ''],
];
const kindRow = (k: string) => POOL_KINDS.find(x => x[0] === k);
const isOpReserveName = (n: string) => /reserve/i.test(n) && !/^operating reserves \(short/i.test(n);

/** The pool's kind on the Organization map (explicit, else inferred from its older type field and name). */
export function poolKind(q: Pool): string {
  if (q.pk && kindRow(q.pk as string)) return q.pk as string;
  const t = (q.mtier as string) || '';
  return q.type === 'pens' ? 'pens' : q.type === 'restr' ? 'endow' : q.type === 'endow' ? 'quasi'
    : q.type === 'op' ? (t === 'reserve' || isOpReserveName(String(q.n || '')) ? 'opres' : 'opcash') : 'other';
}
/** The pool's tier on the Organization map. */
export function poolTier(q: Pool): string {
  if (q.mtier) return q.mtier as string;
  if (q.tier === 'res') return 'reserve'; if (q.tier === 'lt') return 'longterm'; if (q.tier === 'rx' && q.type !== 'pens') return 'restricted';
  const n = String(q.n || '');
  return q.type === 'op' ? (isOpReserveName(n) ? 'reserve' : 'operating') : q.type === 'endow' ? 'longterm' : q.type === 'restr' ? 'restricted' : q.type === 'pens' ? 'pension' : 'other';
}

// ---- stresses ------------------------------------------------------------------------------------
/** Preset stresses: [name, shock levels, years spread over]. */
export const STRESS_PRESETS: Record<string, [string, Record<string, number>, number?]> = {
  gfc: ['2008-style financial crisis', { eq: 3, rev: 2, give: 3, grant: 1 }],
  covid: ['2020-style pandemic', { eq: 2, rev: 3, give: 2, cost: 1 }],
  infl22: ['2022-style inflation', { infl: 3, rate: 2, debt: 2, eq: 2 }],
  gfc3: ['2008–2010 style, spread over three years', { eq: 3, rev: 2, give: 3, grant: 1 }, 3],
};
const STRESS_SHORT: Record<string, string> = { gfc: '2008-style crisis', covid: '2020-style pandemic', infl22: '2022-style inflation', gfc3: '2008–2010 style crisis over three years' };
export const stressName = (k: string) => STRESS_SHORT[k] || STRESS_PRESETS[k][0];
const TIER_OF_TYPE: Record<string, string> = { op: 'op', other: 'res', endow: 'lt', restr: 'rx', pens: 'rx' };
const TIER_NAMES: Record<string, string> = { op: 'Operating', res: 'Reserve', lt: 'Long-term', rx: 'Restricted' };
/** Tier on the Liquidity tiers view: op | res | lt | rx. */
export const liquidityTier = (q: Pool) => (q.tier && TIER_NAMES[q.tier as string] ? q.tier as string : TIER_OF_TYPE[q.type as string] || (q.op ? 'op' : q.avail ? 'res' : 'rx'));

/** Cash generated by the year's operations after capital spending, debt and draws (the tool's tierNet). */
export function netCash(x: any) {
  return x.cfo - x.capex + x.dist + ((x.ds && x.ds.draw) || 0) - ((x.ds && x.ds.principal) || 0) + (x.ppay || 0) - (x.tax || 0) - (x.odist || 0);
}
const K = (v: number) => { const x = Math.abs(v), g = v < 0 && x >= 0.5 ? '−' : ''; return x < 0.5 ? '$0' : g + (x >= 1000 ? '$' + (x / 1000).toFixed(1) + 'M' : '$' + Math.round(x) + 'K'); };

export interface TierOptions { stress?: string; ri?: number; calls?: number }

/** Liquidity tiers, as the current tool computes them. ri: portfolio (default the recommendation when there is one). */
export function tierReview(ws: Workspace, key: string, S: Settings, o: TierOptions = {}) {
  const d = ws.clients[key], input = forecastInputFor(ws, key, S, null), M = runForecast(input), R = new Rules(d, S, null), WB = R.workbook;
  const cfgStress = d.tiers && STRESS_PRESETS[(d.tiers as any).stress] ? (d.tiers as any).stress : 'gfc3';
  const stress = o.stress && STRESS_PRESETS[o.stress] ? o.stress : cfgStress;
  const ri = o.ri ?? (M.res.length > 1 ? 1 : 0), r = M.res[ri], fl = R.floorDays, pol = Math.max(fl, +S.sweep || 0);
  const SK = STRESS_PRESETS[stress], Ms = runForecast(forecastInputFor(ws, key, S, { shk: SK[1], shkc: {}, shlen: SK[2] || 1 })), rs = Ms.res[Math.min(ri, Ms.res.length - 1)];
  const side = ri === 0 && !M.nobase ? 'cur' : 'rec';
  const P = (d.pools || []).filter(q => +q.bal > 0).map(q => ({ q, t: liquidityTier(q), bal: +q.bal, liq: Math.max(0, Math.min(1, (q.liq as number) ?? 1)), cap: +q.cap! > 0 ? +q.cap! : Infinity, mx: poolMix(ws, key, q, side) }));
  const geo = (m: any) => (WB ? m.r : m.r - m.v * m.v / 2) - (m.fee || 0), cy = input.market.cashYield;
  const cur: Record<string, number> = { op: r.open.rs!, res: 0, lt: +d.port! || 0, rx: 0 }, av: Record<string, number> = { op: r.open.rs!, res: 0, lt: 0, rx: 0 }, ret = { op: r.open.rs! * cy, res: 0 };
  P.forEach(p => { cur[p.t] += p.bal; if (p.t === 'op') { av.op += p.bal; ret.op += p.bal * geo(p.mx); } if (p.t === 'res') { av.res += Math.min(p.bal * p.liq, p.cap); ret.res += p.bal * geo(p.mx); } });
  // Need: cash at the start that keeps operating cash at or above the floor every year, with no draws beyond the spending rule.
  const need = (Mx: ForecastResult, rr: any) => {
    let c = 0, mx = 0, yr: number | null = null;
    rr.rows.forEach((x: any, t: number) => {
      c += netCash(x) + x.pools.reduce((a: number, p: any, j: number) => a + (P[j] && (P[j].t === 'op' || P[j].t === 'res') ? p.ret : 0), 0);
      const f = fl * Mx.ops[t].cashOpex / 365, n = f - c; if (n > mx) { mx = n; yr = x.yr; }
    });
    return { amt: mx, yr };
  };
  const calls = o.calls || 0, opEx1 = M.ops[0].cashOpex, opT = pol * opEx1 / 365, nS = need(Ms, rs), nB = need(M, r);
  const resT = Math.max(0, nS.amt - opT) + calls, resB = Math.max(0, nB.amt - opT) + calls;
  const gapS = Math.max(...rs.rows.map(x => x.gap)), gapY = (rs.rows.find(x => x.gap >= gapS - 0.5 && x.gap > 0) || ({} as any)).yr;
  const ltDown = Math.min(...rs.rows.map(x => (x.open > 0 ? x.ret / x.open : 0)));
  const tot = av.op + av.res, want = opT + resT, ex = Math.max(0, cur.op + cur.res - opT - resT), rT = (ret.op + ret.res) / Math.max(1, cur.op + cur.res), rL = WB ? r.st.r : r.rg, N = M.ops.length;
  const exYr = gapS > 0.5 ? 0 : ex * (rL - rT), exN = gapS > 0.5 ? 0 : ex * (Math.pow(1 + rL, N) - Math.pow(1 + rT, N));
  const walk = rs.rows.map((x: any, t: number) => {
    const op = x.pools.filter((p: any) => p.op), nop = x.pools.filter((p: any) => !p.op);
    return { yr: x.yr, net: netCash(x), opOut: op.reduce((a: number, p: any) => a + p.out, 0), resOut: nop.reduce((a: number, p: any) => a + p.out, 0), gap: x.gap, opBal: x.rs + x.opP,
      resBal: x.pools.reduce((a: number, p: any, j: number) => a + (P[j] && P[j].t === 'res' ? p.bal : 0), 0), lt: x.end, ltr: x.open > 0 ? x.ret / x.open : 0, days: x.days, floor: fl * Ms.ops[t].cashOpex / 365 };
  });
  // Money reachable within each period against cash operating costs over that period.
  const PW = shockWeights(r.p), pub = Math.max(0, 1 - (PW.priv || 0)), day = opEx1 / 365;
  const L1 = av.op, L2 = L1 + av.res, L3 = L2 + (+d.port! || 0) * pub + P.filter(p => p.t === 'lt').reduce((a, p) => a + p.bal * p.liq, 0), L4 = L3 + P.filter(p => p.t === 'res').reduce((a, p) => a + p.bal, 0) - av.res;
  const lad = ([['Within a week', L1, 7], ['Within a month', L2, 30], ['Within a quarter', L3, 91], ['Within a year', L4, 365]] as [string, number, number][]).map(([n, v, dd]) => ({ n, v, days: v / day, need: dd * day }));
  const locked = cur.rx + (+d.port! || 0) * (1 - pub) + P.filter(p => p.t !== 'rx').reduce((a, p) => a + p.bal * (1 - p.liq), 0);
  const sn = stressName(stress);
  const head = gapS > 0.5 ? `A ${sn} would leave operating cash ${K(gapS)} below the ${fl}-day floor in FY${gapY}`
    : ex > Math.max(50, 0.1 * want) ? `Reserves cover a ${sn} with about ${K(ex)} to spare` : `Operating and reserve cash cover a ${sn} without selling long-term assets`;
  return { stress, sn, head, callN: calls, ri, fl, pol, P: P.map(p => ({ id: p.q.id, t: p.t, bal: p.bal, liq: p.liq, cap: p.cap, mx: p.mx })), cur, av, opT, resT, resB, nS, nB, gapS, gapY, ltDown, ex, exYr, exN, rT, rL, walk, lad, tot, want, locked, rName: r.p.n, rOpen: r.open, ltPrivate: 1 - pub, M, Ms };
}

// ---- all pools together in one severe market year -------------------------------------------------
export const SEVERE_YEAR = { eq: -0.35, dy: -0.01, amort: 15, n: 'Severe market, 2008 style: stocks fall 35% and high-quality bond yields fall 1 point in the same year' };
const WALLED: Record<string, string> = {
  endow: 'donor-restricted (UPMIFA); only the approved spending can be used', temp: "restricted to the donor's purpose or time", split: 'owed to donors first',
  pens: 'held in trust for plan members', veba: 'held in trust for retiree benefits', selfins: 'held to pay claims', captive: "insurer's capital, regulated",
  bondproc: 'bond proceeds: only for the financed project', dsrf: 'pledged to bondholders under the indenture', trustee: 'held by a trustee under its agreement',
  defcomp: "earmarked for participants (a rabbi trust's assets stay reachable by creditors, not by operations)", dc: "participants' own money",
};
const M$ = (v: number | null | undefined) => (v == null || !isFinite(v) ? '–' : (v < 0 ? '−' : '') + '$' + (Math.abs(v) >= 1000 ? (Math.abs(v) / 1000).toFixed(Math.abs(v) >= 1e5 ? 0 : 1) + 'M' : Math.round(Math.abs(v)) + 'K'));
const pc = (v: number, d = 1) => (v == null || !isFinite(v) ? 'n/a' : (v * 100).toFixed(d) + '%');

const linkIn = (ws: Workspace, k: string) => { const out: { from: string; l: any }[] = []; for (const g in ws.clients) { if (g === k) continue; (ws.clients[g].links || []).forEach(l => { if (l.to === k) out.push({ from: g, l }); }); } return out; };
const linkedOrgs = (ws: Workspace, k: string) => { const s = new Set<string>(); (ws.clients[k]?.links || []).forEach(l => { if (ws.clients[l.to]) s.add(l.to); }); linkIn(ws, k).forEach(x => s.add(x.from)); s.delete(k); return [...s]; };
const captivesOf = (ws: Workspace, k: string) => Object.keys(ws.clients).filter(x => x !== k && (ws.clients[x] as any).ins && (ws.clients[x] as any).ins.parent === k);
/** The organization and its related entities, as listed on the Organization map. */
export function entities(ws: Workspace, k: string) {
  const d = ws.clients[k] as any; if (!d) return [];
  const E: any[] = [{ id: 'self', n: d.name, kind: 'self' }], keys = new Set<string>();
  (d.ents || []).forEach((e: any) => { const x = { ...e }; if (x.key && !ws.clients[x.key]) delete x.key; E.push(x); if (x.key) keys.add(x.key); });
  linkedOrgs(ws, k).forEach(x => { if (!keys.has(x)) { keys.add(x); const g = ws.clients[x] as any; E.push({ id: 'k:' + x, n: g.name, kind: g.kind === 'found' || (g.fdn && g.fdn.on) ? 'fdn' : 'other', key: x, auto: 1 }); } });
  captivesOf(ws, k).forEach(x => { if (!keys.has(x)) { keys.add(x); E.push({ id: 'k:' + x, n: ws.clients[x].name, kind: 'cap', key: x, auto: 1 }); } });
  const hasVeba = (id: string) => (d.pools || []).some((q: Pool) => poolKind(q) === 'veba' && q.ent === id);
  if (d.pen && !E.some(e => e.kind === 'pen')) E.push({ id: 'pen', n: d.pen.name || 'Pension plan', kind: 'pen', auto: 1 });
  if (d.opeb && !E.some(e => e.kind === 'trust' && hasVeba(e.id))) E.push({ id: 'opeb', n: d.opeb.name || 'VEBA', kind: 'trust', auto: 1, opeb: 1 });
  return E;
}

export function allPoolsTogether(ws: Workspace, k: string, S: Settings, w: 'cur' | 'rec' = 'cur') {
  const d = ws.clients[k] as any; if (!d) return null;
  const X = SEVERE_YEAR, R0 = new Rules(d, S, null);
  let M: ForecastResult | null = null; try { M = runForecast(forecastInputFor(ws, k, S, null)); } catch { M = null; }
  const R = M && M.res[w === 'cur' ? 0 : Math.min(1, M.res.length - 1)], P: Pool[] = d.pools || [];
  const out: any = { rows: [], calls: [], tap: [], wall: [], notes: [] };
  const mix = (q: Pool) => poolMix(ws, k, q, w), eqDur = (q: Pool) => { try { const m = mix(q); return { eq: +m.eq || 0, dur: +m.dur || 0 }; } catch { return { eq: 0, dur: 0 }; } };
  const mixLoss = (q: Pool) => { const m = eqDur(q); let fi = 0; try { fi = +mix(q).fi || 0; } catch { /* none */ } return m.eq * X.eq + fi * (m.dur * -X.dy); };
  const planHit = (p: any, ml: number) => {
    if (!p || !(+p.A > 0)) return null;
    const A = +p.A, L = +p.L > 0 ? +p.L : null, dur = +p.dur > 0 ? +p.dur : 12, dA = A * ml, dL = L ? L * dur * -X.dy : null, fs0 = L ? A / L : null, fs1 = L ? (A + dA) / (L + dL!) : null;
    const gap = L ? Math.max(0, (L + dL!) - (A + dA)) - Math.max(0, L - A) : null, rt = ((x: number) => (x > 1 ? x / 100 : x))(+p.dr || +p.rate || 0.05) + X.dy, af = rt > 0 ? rt / (1 - Math.pow(1 + rt, -X.amort)) : 1 / X.amort;
    return { A, L, dA, dL, fs0, fs1, extra: gap != null ? Math.max(0, gap) * af : null };
  };
  const pw: any = R && R.p ? shockWeights(R.p) : { eq: 0.6, priv: 0, fi: 0.4, dur: 6 }, eqm = (+pw.eq || 0) + (+pw.priv || 0), ms = eqm * X.eq + (+pw.fi || 0) * (+pw.dur || 6) * -X.dy;
  out.rows.push({ n: 'Investment portfolio', own: 'The organization', bal: +d.port || 0, loss: (+d.port || 0) * ms, eq: Math.min(1, eqm), eqEst: !(R && R.p) });
  const E = entities(ws, k);
  P.forEach(q => {
    const kd = poolKind(q), b = +q.bal || 0, l = b * mixLoss(q);
    out.rows.push({ n: q.n || kindRow(kd)![1], own: (q.ent || 'self') === 'self' ? 'The organization' : (E.find(e => e.id === q.ent) || { n: 'Related entity' }).n, bal: b, loss: l, eq: eqDur(q).eq, kd, qid: q.id });
    if (WALLED[kd] || (q.ent || 'self') !== 'self') out.wall.push({ n: q.n || kindRow(kd)![1], bal: b, why: WALLED[kd] || 'held by a related entity, not by the organization' });
  });
  const ppool = (t: string) => P.find(q => poolKind(q) === t), dflt = 0.4 * X.eq + 0.6 * 6 * -X.dy;
  const pen = planHit(d.pen, ppool('pens') ? mixLoss(ppool('pens')!) : dflt), opb = planHit(d.opeb, ppool('veba') ? mixLoss(ppool('veba')!) : dflt);
  if (pen && !ppool('pens')) out.rows.push({ n: 'Pension plan assets', own: d.pen.name || 'Pension plan', bal: pen.A, loss: pen.dA, eq: 0.4, eqEst: 1 });
  if (opb && !ppool('veba')) out.rows.push({ n: 'VEBA assets', own: d.opeb.name || 'VEBA', bal: opb.A, loss: opb.dA, eq: 0.4, eqEst: 1 });
  if (pen) { out.plan = out.plan || []; out.plan.push(['Pension', pen]); if (pen.extra! > 0) out.calls.push({ n: 'Pension: extra contribution a year (the added shortfall paid in level amounts over ' + X.amort + ' years at the plan’s discount rate, as single-employer funding rules allow; the pension review has the full schedule)', v: pen.extra }); }
  if (opb) { out.plan = out.plan || []; out.plan.push(['VEBA', opb]); if (opb.extra! > 0) out.calls.push({ n: 'VEBA: extra funding a year if the added shortfall is paid in level amounts over ' + X.amort + ' years', v: opb.extra }); }
  captivesOf(ws, k).forEach(x => {
    const p = (ws.clients[x] as any).ins; if (!p || !(+p.A > 0)) return;
    const S0 = (+p.A || 0) + (+p.LB || 0) - (+p.R || 0) - (+p.UPR || 0) - (+p.OL || 0), loss = (+p.A) * (0.15 * X.eq + 0.85 * 4 * -X.dy), min = +p.minS || 0, call = min > 0 ? Math.max(0, min - (S0 + loss)) : 0;
    const nm = ws.clients[x].name;
    out.rows.push({ n: 'Captive invested assets', own: nm, bal: +p.A, loss, eq: 0.15, eqEst: 1 }); out.wall.push({ n: nm, bal: +p.A, why: "insurer's capital, regulated" });
    if (call > 0) out.calls.push({ n: `${nm}: capital to restore its minimum surplus`, v: call });
    else out.notes.push(`${nm}: surplus ${S0 > 0 ? `falls from ${M$(S0)} to ${M$(S0 + loss)}` : 'not entered'}${min > 0 ? `, ${S0 + loss >= min ? 'still above' : 'below'} its ${M$(min)} minimum` : ''} (rough: 15% stocks assumed; the insurance review runs the full shock).`);
  });
  linkIn(ws, k).forEach(x => {
    const l = x.l, g = ws.clients[x.from];
    if (l.mode === 'pct' && g && +g.port! > 0) {
      const Rg = new Rules(g, S, null), sp = Rg.spendPolicy, n = sp.rule === 'income' ? 1 : Rg.spendYears || 3, gl = -(0.6 * X.eq + 0.4 * 6 * -X.dy);
      const cut = (+l.pct || 0) / 100 * (+sp.pct || 0.05) * (+g.port!) * gl / n;
      if (cut > 0) out.calls.push({ n: `Less support from ${g.name} (its gift is ${l.pct}% of grants; its portfolio falls about ${Math.round(gl * 100)}% and its ${n}-year average spending rule passes about 1/${n} of that into next year’s grants)`, v: cut });
    }
  });
  linkedOrgs(ws, k).forEach(x => {
    const g = ws.clients[x] as any; if (!g || g.ins || !(+g.port > 0)) return;
    out.rows.push({ n: 'Investment portfolio', own: g.name, bal: +g.port, loss: +g.port * (0.6 * X.eq + 0.4 * 6 * -X.dy), eq: 0.6, eqEst: 1 });
    out.wall.push({ n: g.name, bal: +g.port, why: 'a separate legal entity: its money is not the organization’s, even when it supports it' });
  });
  // Money the organization can use, in the order it would be tapped.
  const own = (q: Pool) => (q.ent || 'self') === 'self', after = (q: Pool) => (+q.bal || 0) * (1 + mixLoss(q));
  const sel = (t: string) => P.filter(q => own(q) && poolTier(q) === t), kin = (...K: string[]) => P.filter(q => own(q) && K.includes(poolKind(q))).reduce((a, q) => a + after(q), 0);
  const cash = +d.res || 0, ops = sel('operating').reduce((a, q) => a + after(q), 0), opr = kin('opres'), resv = sel('reserve').reduce((a, q) => a + after(q), 0) - opr;
  const lt = (+d.port || 0) * (1 + ms) + sel('longterm').reduce((a, q) => a + after(q), 0);
  const need = out.calls.reduce((a: number, c: any) => a + c.v, 0); let left = need;
  ([['Operating cash', cash + ops], ['Operating reserve', opr], ['Strategic and other board-designated reserves', resv], ['Long-term investments (board-designated, a decision of the board)', lt]] as [string, number][])
    .forEach(([n, v]) => { const use = Math.min(left, Math.max(0, v)); out.tap.push({ n, avail: v, use }); left -= use; });
  const co = (M && M.ops && M.ops[0] && (M.ops[0].cashOpex || M.ops[0].cost)) || 0;
  out.need = need; out.liq = cash + ops + opr + resv; out.cover = need > 0 ? out.liq / need : null;
  out.days = co > 0 ? (cash + ops - Math.min(need, cash + ops)) / co * 365 : null; out.days0 = co > 0 ? (cash + ops) / co * 365 : null; out.short = left;
  const tot = out.rows.reduce((a: number, r: any) => a + r.bal, 0), eqT = out.rows.reduce((a: number, r: any) => a + r.bal * r.eq, 0);
  out.tot = tot; out.eqShare = tot > 0 ? eqT / tot : 0; out.loss = out.rows.reduce((a: number, r: any) => a + r.loss, 0);
  const weakPlan = (out.plan || []).some(([, h]: any) => h.fs1 != null && h.fs1 < 0.8);
  if (need > 0 && out.cover != null && out.cover < 1) out.notes.unshift('Reserves do not cover the combined cash calls in this year: the long-term pool should not take more risk until reserves are built, or the calls would force selling after the fall.');
  else if (out.cover != null && out.cover >= 2 && !weakPlan) out.notes.unshift('Reserves cover the combined cash calls at least twice: they support the long-term pool carrying its recommended risk.');
  if (weakPlan) out.notes.push('A benefit plan falls below 80% funded in this year: its contributions compete with the long-term pool for the same cash, an argument for less risk in the long-term pool or the plan, not more.');
  if (out.eqShare > 0.55) out.notes.push(`Stocks are about ${pc(out.eqShare, 0)} of all pools together: the pools share the same risk, so a fall hits them all in the same year.`);
  void R0;
  return out;
}
