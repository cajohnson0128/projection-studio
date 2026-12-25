// The liquidity ladder (rebuilt tool; Andy approved the design 7 Dec 2026). Every dollar the organization
// can use sits on one of four rungs, tapped in this order in a bad stretch and refilled in reverse:
//   1 Operating assets      day-to-day cash: pays the bills
//   2 Operating reserve     the first money used in a bad year
//   3 Strategic reserve     board-designated for planned uses (growth, capital, grants approved)
//   4 Long-term assets      invested for the long run; only the spending rule draws on it
// Restricted gifts, pension and VEBA trusts, insurance reserves and related entities' money are walled off.
//
// For each rung the team sets how its target is sized: the client's policy (days of expenses or dollars),
// the tool's stress test, or the larger of the two. The tool turns days into dollars from the forecast's
// cash expenses, compares with what is held, proposes the transfers, picks the highest-returning mix that
// passes the rung's three rules (time to cash, worst one-year loss, horizon), and walks the ladder through
// the stress to show whether it holds without selling long-term assets. Rule values, candidate mixes and
// their rates are firm settings; the defaults below are placeholders, like every market assumption here.
import { forecastInputFor, poolMix, type Workspace } from './client.ts';
import { runForecast, Rules } from './forecast.ts';
import { poolKind, poolTier, STRESS_PRESETS, stressName, netCash, tierReview } from './liquidity.ts';
import { hasTiming, monthsOfYear } from './monthly.ts';
import type { Pool, PoolMix, Settings, ForecastResult } from './types.ts';

export const RUNGS = ['operating', 'opReserve', 'strategic', 'longTerm'] as const;
export type Rung = typeof RUNGS[number];
export const RUNG_NAMES: Record<Rung, string> = { operating: 'Operating assets', opReserve: 'Operating reserve', strategic: 'Strategic reserve', longTerm: 'Long-term assets' };

export interface RungRules { timeToCashDays: number; maxLoss: number; horizonYears: number }
export interface Refill { years: number; from: 'surplus' | 'longTerm' | 'surplusThenLongTerm'; waitForRecovery: boolean }
export interface CandidateMix { id: string; n: string; r: number; v: number; eq: number; fi: number; dur: number; fee?: number; daysToCash: number; minHorizonYears: number; worstLoss?: number }
export interface LadderFirmSettings {
  rules: Record<Rung, RungRules>;
  refill: Partial<Record<Rung, Refill>>;
  candidates: CandidateMix[];
  confidence: number;           // z for the worst one-year loss (1.645 = 1 year in 20)
  tapOrder: Rung[];
}

/** Placeholder defaults (firm settings). Rates sit with the firm's other placeholder market assumptions. */
export const LADDER_DEFAULTS: LadderFirmSettings = {
  rules: {
    operating: { timeToCashDays: 1, maxLoss: 0.0025, horizonYears: 0.25 },
    opReserve: { timeToCashDays: 5, maxLoss: 0.02, horizonYears: 1 },
    strategic: { timeToCashDays: 30, maxLoss: 0.08, horizonYears: 3 },
    longTerm: { timeToCashDays: 365, maxLoss: 0.30, horizonYears: 10 },
  },
  refill: {
    opReserve: { years: 3, from: 'surplusThenLongTerm', waitForRecovery: true },
    strategic: { years: 5, from: 'surplus', waitForRecovery: true },
  },
  candidates: [
    { id: 'dep', n: 'Bank deposits', r: 0.025, v: 0, eq: 0, fi: 0, dur: 0, daysToCash: 0, minHorizonYears: 0 },
    { id: 'mm', n: 'Money market', r: 0.030, v: 0.005, eq: 0, fi: 0, dur: 0.1, daysToCash: 1, minHorizonYears: 0 },
    { id: 'tbill', n: 'Treasury bills (laddered, under 1 year)', r: 0.034, v: 0.006, eq: 0, fi: 1, dur: 0.4, daysToCash: 1, minHorizonYears: 0 },
    { id: 'stfi', n: 'Short-term fixed income (1–3 yr), laddered by quarter', r: 0.036, v: 0.02, eq: 0, fi: 1, dur: 1.8, daysToCash: 2, minHorizonYears: 1 },
    { id: 'itfi', n: 'Intermediate fixed income', r: 0.041, v: 0.045, eq: 0, fi: 1, dur: 4.5, daysToCash: 2, minHorizonYears: 3 },
    { id: 'core', n: 'Core bonds', r: 0.04375, v: 0.065, eq: 0, fi: 1, dur: 6, daysToCash: 2, minHorizonYears: 5 },
    { id: 'cons', n: 'Conservative 30/70', r: 0.0543, v: 0.0687, eq: 0.3, fi: 0.7, dur: 6, daysToCash: 2, minHorizonYears: 5 },
    { id: 'bal', n: 'Balanced 60/40', r: 0.0649, v: 0.1092, eq: 0.6, fi: 0.4, dur: 6, daysToCash: 2, minHorizonYears: 7 },
    { id: 'grow', n: 'Growth 80/20', r: 0.0719, v: 0.1407, eq: 0.8, fi: 0.2, dur: 6, daysToCash: 2, minHorizonYears: 10 },
  ],
  confidence: 1.645,
  tapOrder: ['operating', 'opReserve', 'strategic', 'longTerm'],
};

export type Basis = 'policy' | 'stress' | 'larger' | 'held';
export interface RungPolicy { basis?: Basis; days?: number; months?: number; amount?: number }
/** What the client asks for (saved on the client record as `ladder`). Anything left out uses the default. */
export interface LadderPolicy { stress?: string; operating?: RungPolicy; opReserve?: RungPolicy; strategic?: RungPolicy; rules?: Partial<Record<Rung, Partial<RungRules>>> }

/** Which rung a pool sits on, or 'walled' (restricted, trusts, insurance, related entities). An explicit `rung` on the pool wins. */
export function rungOf(q: Pool): Rung | 'walled' {
  if (q.rung && (RUNGS as readonly string[]).includes(q.rung as string)) return q.rung as Rung;
  if (q.rung === 'walled' || (q.ent || 'self') !== 'self') return 'walled';
  const k = poolKind(q), t = poolTier(q);
  if (k === 'opres') return 'opReserve';
  if (k === 'opcash' || t === 'operating') return 'operating';
  if (k === 'quasi' || t === 'longterm') return 'longTerm';
  if (['strat', 'grantres', 'capres'].includes(k) || t === 'reserve' || (k === 'other' && t === 'other')) return 'strategic';
  return 'walled';
}

const geo = (m: { r: number; v: number; fee?: number }, wb = false) => (wb ? m.r : m.r - m.v * m.v / 2) - (m.fee || 0);
/** Worst one-year loss (positive number), 1 year in 20 by default: the firm's figure when given, else from return and risk. */
export const worstLoss = (m: CandidateMix | (PoolMix & { worstLoss?: number }), z = 1.645) => (m.worstLoss != null ? m.worstLoss : Math.max(0, -(m.r - z * m.v)));

/** The highest-returning mix that passes all three rules; the safest one, flagged, when none passes. */
export function pickMix(rule: RungRules, F: LadderFirmSettings) {
  const checks = F.candidates.map(c => {
    const loss = worstLoss(c, F.confidence), why: string[] = [];
    if (c.daysToCash > rule.timeToCashDays) why.push(`takes ${c.daysToCash} days to turn to cash (limit ${rule.timeToCashDays})`);
    if (loss > rule.maxLoss + 1e-12) why.push(`could lose ${(loss * 100).toFixed(1)}% in a bad year (limit ${(rule.maxLoss * 100).toFixed(1)}%)`);
    if (c.minHorizonYears > rule.horizonYears) why.push(`needs a ${c.minHorizonYears}-year horizon (rung has ${rule.horizonYears})`);
    return { mix: c, loss, ret: geo(c), pass: !why.length, why };
  });
  const ok = checks.filter(c => c.pass).sort((a, b) => b.ret - a.ret);
  const best = ok[0] || checks.slice().sort((a, b) => a.loss - b.loss || a.mix.daysToCash - b.mix.daysToCash)[0];
  return { pick: best.mix, ret: best.ret, loss: best.loss, passes: !!ok[0], considered: checks.map(c => ({ id: c.mix.id, n: c.mix.n, ret: c.ret, loss: c.loss, pass: c.pass, why: c.why })) };
}

function mergeFirm(F?: Partial<LadderFirmSettings>): LadderFirmSettings {
  const D = LADDER_DEFAULTS;
  const fr: any = (F && F.rules) || {}, ff: any = (F && F.refill) || {};
  return { ...D, ...(F || {}), rules: Object.fromEntries(RUNGS.map(k => [k, { ...D.rules[k], ...(fr[k] || {}) }])) as Record<Rung, RungRules>, refill: Object.fromEntries([...new Set([...Object.keys(D.refill), ...Object.keys(ff)])].map(k => [k, { ...((D.refill as any)[k] || {}), ...(ff[k] || {}) }])) as any, candidates: (F && F.candidates) || D.candidates, tapOrder: (F && F.tapOrder) || D.tapOrder };
}

export interface LadderOptions { policy?: LadderPolicy; firm?: Partial<LadderFirmSettings>; ri?: number; calls?: number }

export function ladderReview(ws: Workspace, key: string, S: Settings, o: LadderOptions = {}) {
  const d = ws.clients[key] as any; if (!d) throw new Error(`no client ${key}`);
  const F = mergeFirm(o.firm), pol: LadderPolicy = { ...(d.ladder || {}), ...(o.policy || {}) }, R = new Rules(d, S, null), WB = R.workbook;
  const rules = Object.fromEntries(RUNGS.map(k => [k, { ...F.rules[k], ...((pol.rules && pol.rules[k]) || {}) }])) as Record<Rung, RungRules>;
  const stress = pol.stress && STRESS_PRESETS[pol.stress] ? pol.stress : (d.tiers && STRESS_PRESETS[d.tiers.stress] ? d.tiers.stress : 'gfc3');
  // The stress need comes from the same calculation as the current tool's liquidity tiers.
  const T = tierReview(ws, key, S, { stress, ri: o.ri, calls: o.calls }), M = T.M, Ms = T.Ms, ri = T.ri;
  const opex0 = M.ops[0].cashOpex, day = opex0 / 365, cy = forecastInputFor(ws, key, S, null).market.cashYield;
  const floor$ = T.fl * day, cashPolicyDays = T.pol;

  // ---- what is held today, rung by rung ----------------------------------------------------------
  const r0 = M.res[0], rR = M.res[Math.min(ri, M.res.length - 1)], cur0 = M.nobase ? rR : r0;
  const pools = (d.pools || []) as Pool[];
  const held: Record<Rung, { amt: number; ret$: number; eq$: number; pools: { id?: string; n?: string; bal: number; mix: string; daysToCash: number }[] }> = Object.fromEntries(RUNGS.map(k => [k, { amt: 0, ret$: 0, eq$: 0, pools: [] }])) as any;
  const walled: { n?: string; bal: number; why: string }[] = [];
  const cash = r0.open.rs || 0; held.operating.amt += cash; held.operating.ret$ += cash * cy; held.operating.pools.push({ n: 'Cash and equivalents', bal: cash, mix: 'Cash', daysToCash: 0 });
  const ltPort = +d.port || 0; held.longTerm.amt += ltPort; held.longTerm.ret$ += ltPort * geo({ r: cur0.st.r, v: cur0.st.v, fee: cur0.fee }, WB); held.longTerm.pools.push({ n: 'Investment portfolio', bal: ltPort, mix: cur0.p.n, daysToCash: 2 });
  for (const q of pools) {
    const b = +q.bal || 0; if (!(b > 0)) continue;
    const g = rungOf(q);
    if (g === 'walled') { walled.push({ n: q.n, bal: b, why: (q.ent || 'self') !== 'self' ? 'held by a related entity' : poolTier(q) }); continue; }
    const m = poolMix(ws, key, q, M.nobase ? 'rec' : 'cur');
    held[g].amt += b; held[g].ret$ += b * geo(m, WB); held[g].eq$ += b * (+m.eq || 0); const side = M.nobase ? 'rec' : 'cur', cid = q[side] as string, cand = F.candidates.find(c => c.id === cid);
    held[g].pools.push({ id: q.id, n: q.n, bal: b, mix: m.n, daysToCash: cand ? cand.daysToCash : cid === 'hold' ? 2 : 1 });
  }

  // ---- targets -----------------------------------------------------------------------------------
  const policy$ = (p: RungPolicy | undefined) => (!p ? null : p.amount != null ? +p.amount : p.days != null ? +p.days * day : p.months != null ? +p.months * opex0 / 12 : null);
  const policyDays = (p: RungPolicy | undefined) => (!p ? null : p.days != null ? +p.days : p.months != null ? +p.months * 365 / 12 : p.amount != null ? +p.amount / day : null);
  // Stress-sized: operating carries the floor and the first stress year; the operating reserve carries the rest of the stress.
  const yr1 = (() => { const x: any = Ms.res[Math.min(ri, Ms.res.length - 1)].rows[0]; return Math.max(0, T.fl * Ms.ops[0].cashOpex / 365 - (netCash(x) + x.pools.reduce((a: number, p: any, j: number) => a + (T.P[j] && (T.P[j].t === 'op' || T.P[j].t === 'res') ? p.ret : 0), 0))); })();
  const stressTotal = Math.max(T.nS.amt, 0) + T.callN;
  const opP = pol.operating || { basis: 'policy', days: cashPolicyDays }, resP = pol.opReserve || { basis: 'stress' }, stP = pol.strategic || { basis: 'held' };
  const choose = (p: RungPolicy, pv: number | null, sv: number | null, heldAmt: number) => {
    const b = p.basis || (pv != null ? 'policy' : 'stress');
    if (b === 'held') return { basis: b, target: heldAmt };
    if (b === 'policy') return { basis: b, target: pv ?? heldAmt };
    if (b === 'stress') return { basis: b, target: sv ?? 0 };
    return { basis: b, target: Math.max(pv ?? 0, sv ?? 0) };
  };
  // When the client's monthly timing is known, operating cash must also carry its lowest month (monthly.ts). A policy
  // the client set itself, or "keep what is held", is left alone and flagged instead.
  const MY = hasTiming(d.cash) ? monthsOfYear(d, M, Math.min(ri, M.res.length - 1), 0, T.fl) : null, dip = MY ? MY.hiddenDip : 0;
  const opStress = Math.max(floor$, Math.min(stressTotal, yr1), MY ? MY.openingNeeded : 0);
  const op = { policy: policy$(opP), stress: opStress, ...choose(opP, policy$(opP), opStress, held.operating.amt) };
  if (MY && !pol.operating) op.target = Math.max(op.target, MY.openingNeeded);
  const resStress = Math.max(0, stressTotal + dip - op.target);
  const res = { policy: policy$(resP), stress: resStress, ...choose(resP, policy$(resP), resStress, held.opReserve.amt) };
  const st = { policy: policy$(stP), stress: null as number | null, ...choose({ ...stP, basis: stP.basis === 'stress' ? 'held' : stP.basis === 'larger' ? 'policy' : stP.basis }, policy$(stP), null, held.strategic.amt) };
  const total = RUNGS.reduce((a, k) => a + held[k].amt, 0);

  // ---- fill the rungs in order; long-term takes the rest ------------------------------------------
  // Only long-term money that can be sold within a year can move down the ladder (privately held assets cannot).
  const ltMovable = held.longTerm.amt - ltPort * T.ltPrivate;
  const want: Record<Rung, number> = { operating: op.target, opReserve: res.target, strategic: st.target, longTerm: 0 };
  // Money for the upper rungs: what they hold now plus what long-term can release; long-term keeps the rest.
  let avail = total - held.longTerm.amt + Math.max(0, ltMovable); const target: Record<Rung, number> = {} as any, unfunded: Record<Rung, number> = {} as any;
  for (const k of ['operating', 'opReserve', 'strategic'] as Rung[]) { const t = Math.min(want[k], Math.max(0, avail)); target[k] = t; unfunded[k] = want[k] - t; avail -= t; }
  target.longTerm = total - target.operating - target.opReserve - target.strategic; unfunded.longTerm = 0;
  const change = Object.fromEntries(RUNGS.map(k => [k, target[k] - held[k].amt])) as Record<Rung, number>;
  // Transfers: surpluses (in tapping order) fill shortfalls (in tapping order).
  const src = RUNGS.map(k => ({ k, v: Math.max(0, -change[k]) })), transfers: { from: Rung; to: Rung; amt: number }[] = [];
  for (const k of RUNGS) { let need = Math.max(0, change[k]); for (const s of src) { if (need <= 0.5) break; if (s.k === k || s.v <= 0) continue; const a = Math.min(need, s.v); transfers.push({ from: s.k, to: k, amt: a }); s.v -= a; need -= a; } }

  // ---- investment pick per rung, return now vs recommended --------------------------------------
  const rec = Object.fromEntries((['operating', 'opReserve', 'strategic'] as Rung[]).map(k => [k, pickMix(rules[k], F)])) as Record<'operating' | 'opReserve' | 'strategic', ReturnType<typeof pickMix>>;
  const ltRec = { n: rR.p.n, ret: geo({ r: rR.st.r, v: rR.st.v, fee: rR.fee }, WB), loss: (() => { const s = +(rR.p.stress as number); return isFinite(s) ? -Math.min(0, s) : Math.max(0, -(rR.st.r - F.confidence * rR.st.v)); })() };
  const rungs = RUNGS.map(k => {
    const h = held[k], nowRate = h.amt > 0 ? h.ret$ / h.amt : 0;
    const pick = k === 'longTerm' ? null : rec[k as 'operating'];
    const recRate = k === 'longTerm' ? ltRec.ret : pick!.ret, P = k === 'operating' ? op : k === 'opReserve' ? res : k === 'strategic' ? st : null;
    return {
      rung: k, name: RUNG_NAMES[k], held: h.amt, pools: h.pools, basis: P ? P.basis : 'remainder',
      policyTarget: P ? P.policy : null, stressTarget: P ? P.stress : null, policyDays: k === 'operating' ? policyDays(opP) : k === 'opReserve' ? policyDays(resP) : null,
      target: target[k], unfunded: unfunded[k], change: change[k], days: (k === 'operating' || k === 'opReserve') ? target[k] / day : null,
      rules: rules[k], nowRate, nowReturn$: h.ret$, recommended: k === 'longTerm' ? { n: ltRec.n, worstLoss: ltRec.loss, passes: ltRec.loss <= rules.longTerm.maxLoss + 1e-12 } : { id: pick!.pick.id, n: pick!.pick.n, worstLoss: pick!.loss, passes: pick!.passes, considered: pick!.considered },
      recRate, recReturn$: target[k] * recRate,
      schedule: k === 'opReserve' && pick && /stfi|tbill/.test(pick.pick.id) ? Array.from({ length: Math.max(1, Math.round(rules.opReserve.horizonYears * 4)) }, (_, i) => ({ quarter: i + 1, matures: target[k] / Math.max(1, Math.round(rules.opReserve.horizonYears * 4)) })) : null,
    };
  });
  const now$ = rungs.reduce((a, r) => a + r.nowReturn$, 0), rec$ = rungs.reduce((a, r) => a + r.recReturn$, 0);

  // ---- cost of holding more than the stress needs ------------------------------------------------
  const liqRate = (op.target + res.target) > 0 ? (op.target * rec.operating.ret + res.target * rec.opReserve.ret) / (op.target + res.target) : rec.opReserve.ret;
  const liqStress = Math.max(floor$, stressTotal + dip, MY ? MY.openingNeeded : 0), spread = Math.max(0, ltRec.ret - liqRate);
  const usesPolicy = (p: RungPolicy) => (p.basis || 'policy') === 'policy' || p.basis === 'larger';
  const liqPolicy = (usesPolicy(opP) ? op.policy ?? 0 : op.stress) + (usesPolicy(resP) ? res.policy ?? 0 : res.stress);
  /** Policy targets above what the stress needs, and today's operating + reserve cash above it, with the expected return given up each year. */
  const overHold = { policyExcess: Math.max(0, liqPolicy - liqStress), heldExcess: Math.max(0, held.operating.amt + held.opReserve.amt - liqStress), spread, policyCost: 0, heldCost: 0 };
  overHold.policyCost = overHold.policyExcess * spread; overHold.heldCost = overHold.heldExcess * spread;

  // ---- stress walk: today's ladder and the recommended one ---------------------------------------
  const walk = (start: Record<Rung, number>, rates: Record<Rung, number>, eqs: Record<Rung, number>, rr: any, rExp: number, refill: boolean) => walkLadder({ refillFromLongTerm: refill, start, rates, eqs, rr, Ms, fl: T.fl, opDays: start.operating / day, resTarget: start.opReserve, stTarget: start.strategic, refill: F.refill, tap: F.tapOrder, ladderPoolIx: (j: number) => { const q = (d.pools || []).filter((q: Pool) => +q.bal > 0)[j]; return q ? rungOf(q) !== 'walled' : false; }, rExp, opex0 });
  const heldStart = Object.fromEntries(RUNGS.map(k => [k, held[k].amt])) as Record<Rung, number>;
  const nowRates = Object.fromEntries(RUNGS.map(k => [k, held[k].amt > 0 ? held[k].ret$ / held[k].amt : 0])) as Record<Rung, number>;
  const recRates = Object.fromEntries(rungs.map(r => [r.rung, r.recRate])) as Record<Rung, number>;
  const eqNow = Object.fromEntries(RUNGS.map(k => [k, held[k].amt > 0 ? held[k].eq$ / held[k].amt : 0])) as Record<Rung, number>;
  const eqRec = { operating: rec.operating.pick.eq, opReserve: rec.opReserve.pick.eq, strategic: rec.strategic.pick.eq, longTerm: 0 } as Record<Rung, number>;
  const rrRec = Ms.res[Math.min(ri, Ms.res.length - 1)];
  const sNow = walk(heldStart, nowRates, eqNow, Ms.res[0], M.res[0].rg, false), sRec: ReturnType<typeof walkLadder> & { topUp?: number | null } = walk(target, recRates, eqRec, rrRec, rR.rg, true);
  // If the recommended ladder still falls short (moving long-term money into cash also cuts its spending draws),
  // find how much more the operating reserve needs, taken from long-term, to ride the stress out.
  if (!sRec.holds) {
    let x = 0, w = sRec; const room = Math.max(0, target.longTerm - ltPort * T.ltPrivate);
    for (let i = 0; i < 12 && !w.holds && x < room; i++) {
      x = Math.min(room, x + w.forcedSale + Math.max(0, (T.fl - w.minDays) * day) + 1);
      w = walk({ ...target, opReserve: target.opReserve + x, longTerm: target.longTerm - x }, recRates, eqRec, rrRec, rR.rg, true);
    }
    sRec.topUp = w.holds ? x : null;
  }

  const notes: string[] = [];
  const short = rungs.filter(r => r.change > 0.5 && r.rung !== 'longTerm');
  if (overHold.policyExcess > Math.max(50, 0.05 * liqStress)) notes.push(`The policy targets hold about ${K$(overHold.policyExcess)} more than a ${stressName(stress)} needs; invested long-term that money would be expected to earn about ${K$(overHold.policyCost)} more a year.`);
  else if (overHold.heldExcess > Math.max(50, 0.1 * liqStress)) notes.push(`Operating and reserve cash today is about ${K$(overHold.heldExcess)} more than a ${stressName(stress)} needs, giving up about ${K$(overHold.heldCost)} a year of expected return.`);
  if (unfunded.operating + unfunded.opReserve + unfunded.strategic > 0.5) notes.push(`The targets need ${K$(unfunded.operating + unfunded.opReserve + unfunded.strategic)} more than all of the organization's operating, reserve and sellable long-term money together.`);
  if (held.longTerm.amt > 0 && target.longTerm < 0.5 * held.longTerm.amt) notes.push(`Meeting these targets would move ${Math.round((1 - target.longTerm / held.longTerm.amt) * 100)}% of long-term assets into cash and short bonds.`);
  if (MY && op.target < MY.openingNeeded - 0.5) notes.push(`The operating ${op.basis === 'held' ? 'cash held' : 'policy'} (${Math.round(op.target / day)} days) does not cover the client's lowest month: staying above the ${T.fl}-day floor through ${MY.low.month} takes ${Math.round(MY.openingNeededDays)} days at the start of the year.`);
  else if (MY && dip > 0.5) notes.push(`Targets include ${K$(dip)} for the dip within the year (low month ${MY.low.month}); the stress test itself looks at year-end balances.`);
  if (!sNow.holds) notes.push(`Today's ladder would need ${K$(sNow.forcedSale)} of long-term assets sold in a ${stressName(stress)} (first in FY${sNow.forcedYear}).`);
  if (sRec.holds) notes.push(`The recommended ladder rides out a ${stressName(stress)} without selling long-term assets.`); else if (sRec.forcedSale >= 0.5) notes.push(`The recommended ladder would still need ${K$(sRec.forcedSale)} of long-term assets sold in a ${stressName(stress)}${sRec.topUp != null ? `; about ${K$(sRec.topUp)} more in the operating reserve would ride it out (moving long-term money into cash also cuts its spending draws)` : '; there is not enough sellable long-term money to close the gap, so spending or costs would have to change'}.`);
  else notes.push(`Even after using every rung, operating cash would still fall to ${Math.round(sRec.minDays)} days in a ${stressName(stress)}, below the ${T.fl}-day floor: the organization does not have enough reachable money, so spending, costs or borrowing would have to change.`);
  for (const r of rungs) if (r.recommended && 'passes' in r.recommended && !r.recommended.passes) notes.push(`${r.name}: no mix on the firm's list meets all three rules; the safest one is shown.`);
  void short;

  // ---- before and after, as the deck shows it (liquidity in days of expenses, return in dollars a year) ----
  const BUCKETS: [string, number][] = [['Same day', 0], ['Within a week', 7], ['Within a month', 30], ['Within a quarter', 91], ['Within a year', 365]];
  const nowItems = (['operating', 'opReserve', 'strategic'] as Rung[]).flatMap(k => held[k].pools.map(p => ({ amt: p.bal, days: p.daysToCash })));
  const recItems = (['operating', 'opReserve', 'strategic'] as Rung[]).map(k => ({ amt: target[k], days: rec[k as 'operating'].pick.daysToCash }));
  const reach = BUCKETS.map(([n, b]) => {
    const now = nowItems.filter(x => x.days <= b).reduce((a, x) => a + x.amt, 0), proposed = recItems.filter(x => x.days <= b).reduce((a, x) => a + x.amt, 0);
    return { n, withinDays: b, now, proposed, daysNow: now / day, daysProposed: proposed / day };
  });
  const sum = (o: Record<Rung, number>, ks: Rung[]) => ks.reduce((a, k) => a + o[k], 0), heldAmt = Object.fromEntries(RUNGS.map(k => [k, held[k].amt])) as Record<Rung, number>;
  const beforeAfter = {
    rungs: rungs.map(r => ({ rung: r.rung, name: r.name, before: r.held, after: r.target, change: r.change, daysBefore: r.held / day, daysAfter: r.target / day,
      mixBefore: r.pools.map(p => p.mix).filter((x, i, a) => a.indexOf(x) === i).join(', ') || '–', mixAfter: r.recommended.n, returnBefore$: r.nowReturn$, returnAfter$: r.recReturn$, rateBefore: r.nowRate, rateAfter: r.recRate })),
    transfers,
    liquidity: {
      operatingDays: { before: heldAmt.operating / day, after: target.operating / day },
      reserveDays: { before: (heldAmt.operating + heldAmt.opReserve) / day, after: (target.operating + target.opReserve) / day },
      allLadderDays: { before: sum(heldAmt, ['operating', 'opReserve', 'strategic']) / day, after: sum(target, ['operating', 'opReserve', 'strategic']) / day },
      reach, stressNeedDays: stressTotal / day, floorDays: T.fl,
      stress: { name: stressName(stress), before: { holds: sNow.holds, forcedSale: sNow.forcedSale, lowestDays: sNow.minDays }, after: { holds: sRec.holds, forcedSale: sRec.forcedSale, lowestDays: sRec.minDays, topUp: sRec.topUp ?? null } },
    },
    returns: { before$: now$, after$: rec$, change$: rec$ - now$, overHoldCost$: overHold.policyCost, heldExcessCost$: overHold.heldCost, basis: 'Expected return after fees (geometric), dollars a year; market assumptions are placeholders.' },
  };

  return {
    label: 'Prototype, not for client use.', beforeAfter, stress, stressName: stressName(stress), portfolio: rR.p.n, expensesPerDay: day, floorDays: T.fl, floor: floor$, stressNeed: stressTotal, firstYearNeed: yr1,
    seasonal: MY && { lowMonth: MY.low.month, lowDays: MY.low.days, hiddenDip: dip, openingNeeded: MY.openingNeeded, openingNeededDays: MY.openingNeededDays },
    total, rungs, walled, transfers, returnNow: now$, returnRecommended: rec$, returnGain: rec$ - now$, overHold,
    stressWalk: { today: sNow, recommended: sRec }, tapOrder: F.tapOrder, refill: F.refill, notes,
  };
}

const K$ = (v: number) => { const x = Math.abs(v); return (v < 0 ? '−' : '') + (x >= 1000 ? '$' + (x / 1000).toFixed(1) + 'M' : '$' + Math.round(x) + 'K'); };

interface WalkIn {
  refillFromLongTerm: boolean;
  start: Record<Rung, number>; rates: Record<Rung, number>; eqs: Record<Rung, number>; rr: any; Ms: ForecastResult; fl: number; opDays: number; resTarget: number; stTarget: number;
  refill: Partial<Record<Rung, Refill>>; tap: Rung[]; ladderPoolIx: (j: number) => boolean; rExp: number; opex0: number;
}
/** Year by year through the stress: operations draw on the rungs in tapping order whenever operating cash falls below the floor;
 *  surpluses refill the reserves (over the refill period) and otherwise stay in operating cash until the test ends (as the
 *  stress need assumes). Long-term draws beyond the spending rule are forced sales. Long-term spending moves with its balance. */
function walkLadder(w: WalkIn) {
  const B = { ...w.start }, rows: any[] = []; let planned = 0, forced = 0, forcedYear: number | null = null, minDays = Infinity;
  w.rr.rows.forEach((x: any, t: number) => {
    const ox = w.Ms.ops[t].cashOpex, dayT = ox / 365, floorT = w.fl * dayT, opT = w.opDays * dayT, grow = ox / w.opex0;
    const ltr = x.open > 0 ? x.ret / x.open : 0, surprise = ltr - w.rExp;
    for (const k of ['operating', 'opReserve', 'strategic'] as Rung[]) B[k] *= 1 + w.rates[k] + w.eqs[k] * surprise;
    const dist = x.open > 0 ? x.dist * Math.max(0, B.longTerm) / x.open : 0, distGap = x.dist - dist;
    B.longTerm = Math.max(0, B.longTerm * (1 + ltr) - dist);
    const ladderPay = x.pools.reduce((a: number, p: any, j: number) => a + (w.ladderPoolIx(j) ? p.pay || 0 : 0), 0);
    B.operating += netCash(x) - ladderPay - distGap;
    const draws: Record<string, number> = {};
    if (B.operating < floorT) {
      let need = floorT - B.operating;
      for (const k of w.tap) { if (k === 'operating' || need <= 0) continue; const a = Math.min(need, Math.max(0, B[k])); if (a > 0) { B[k] -= a; B.operating += a; need -= a; draws[k] = a; if (k === 'longTerm') { forced += a; forcedYear ??= x.yr; } } }
    } else if (B.operating > opT) {
      let extra = B.operating - opT;
      for (const k of ['opReserve', 'strategic'] as Rung[]) {
        const rf = w.refill[k], tgt = (k === 'opReserve' ? w.resTarget : w.stTarget) * grow; if (!rf || B[k] >= tgt) continue;
        if (rf.from === 'longTerm') continue;
        const a = Math.min(extra, tgt - B[k], tgt / Math.max(1, rf.years)); if (a > 0) { B[k] += a; B.operating -= a; extra -= a; draws[`refill:${k}`] = a; }
      }
    }
    for (const k of ['opReserve', 'strategic'] as Rung[]) {
      const rf = w.refill[k], tgt = (k === 'opReserve' ? w.resTarget : w.stTarget) * grow;
      if (!w.refillFromLongTerm || !rf || B[k] >= tgt || (rf.from !== 'longTerm' && rf.from !== 'surplusThenLongTerm') || (rf.waitForRecovery && ltr < w.rExp)) continue;
      const a = Math.min(tgt - B[k], tgt / Math.max(1, rf.years), Math.max(0, B.longTerm)); if (a > 0) { B[k] += a; B.longTerm -= a; planned += a; draws[`refillLT:${k}`] = a; }
    }
    const days = B.operating / dayT; minDays = Math.min(minDays, days);
    rows.push({ yr: x.yr, net: netCash(x) - ladderPay - distGap, ltReturn: ltr, floor: floorT, ...B, days, draws });
  });
  return { holds: forced < 0.5 && minDays >= w.fl - 0.5, forcedSale: forced, forcedYear, minDays, refilledFromLongTerm: planned, rows };
}
