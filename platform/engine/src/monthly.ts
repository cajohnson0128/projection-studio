// Monthly cash (new in the rebuild; Andy asked for it 24 Dec 2026). The financial forecast works in whole
// years, so a client can look fine at every year-end and still run short in between while it waits for
// tuition, a grant or a December appeal. This spreads each forecast year over its twelve fiscal months using
// the client's own timing, and shows the lowest month against the cash floor.
//
// It adds no new forecast: the twelve months of every line add back to the yearly forecast, and the closing
// balance is the forecast's year-end operating cash. "Operating cash" means the same as in the forecast: cash
// outside the long-term portfolio plus operating pools. Capital spending and debt payments come out of it.
// Year-end transfers (excess cash to the portfolio, or draws to hold the floor) happen after the last month,
// so they never hide a low point. Balances are month-end: a payroll-week dip inside a month is not shown.
//
// Timing is entered on the client record as `cash`, always in calendar order (January to December).
import { forecastInputFor, type Workspace } from './client.ts';
import { runForecast, Rules, orgType } from './forecast.ts';
import { STRESS_PRESETS, stressName } from './liquidity.ts';
import type { Client, ForecastResult, Settings } from './types.ts';

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** Lines that move operating cash. sign +1 comes in, -1 goes out. */
export const CASH_LINES = {
  core: { n: 'Core revenue', sign: 1 }, gifts: { n: 'Gifts and grants', sign: 1 }, other: { n: 'Other revenue', sign: 1 },
  spending: { n: 'Draw from the long-term portfolio (spending rule)', sign: 1 }, poolPay: { n: 'Payments from other pools', sign: 1 },
  interestIncome: { n: 'Interest and returns on operating cash', sign: 1 }, borrowing: { n: 'New borrowing', sign: 1 },
  direct: { n: 'Program and direct costs', sign: -1 }, admin: { n: 'Administrative costs', sign: -1 }, excise: { n: 'Excise tax', sign: -1 },
  pension: { n: 'Pension and VEBA contributions', sign: -1 }, oneTime: { n: 'One-time cash cost', sign: -1 },
  debtInterest: { n: 'Interest on debt', sign: -1 }, debtPrincipal: { n: 'Debt principal', sign: -1 },
  capex: { n: 'Capital spending', sign: -1 }, tax: { n: 'Income tax', sign: -1 }, ownerDist: { n: 'Distributions to owners', sign: -1 },
} as const;
export type CashLine = keyof typeof CASH_LINES;
const LINES = Object.keys(CASH_LINES) as CashLine[];

/** Ready-made patterns, January to December. Illustrative starting points for the team to replace with the client's own months. */
export const TIMING_PRESETS: Record<string, { n: string; w: number[] }> = {
  even: { n: 'Even through the year', w: Array(12).fill(1) },
  twoTerm: { n: 'Two terms (August–September and January–February)', w: [30, 12, 2, 2, 2, 1, 2, 30, 13, 2, 2, 2] },
  yearEndGiving: { n: 'Weighted to calendar year-end giving', w: [6, 5, 6, 6, 6, 7, 5, 5, 6, 7, 11, 30] },
  quarterly: { n: 'Quarterly (January, April, July, October)', w: [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0] },
  semiannual: { n: 'Twice a year (January, July)', w: [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0] },
  ...Object.fromEntries(MONTHS.map((m, i) => [m.toLowerCase(), { n: `All in ${m}`, w: MONTHS.map((_, j) => (j === i ? 1 : 0)) }])),
};

/** A preset id, or twelve weights (or dollar amounts) January to December; only their proportions matter. */
export type Timing = string | number[];
export interface CashProfile {
  fyStart?: number;                                                   // first month of the fiscal year, 1 = January
  timing?: Partial<Record<CashLine, Timing>>;
  /** What actually happened, by fiscal year and line, January to December; null where the month is not closed. */
  actuals?: Record<string, Partial<Record<CashLine, (number | null)[]>>>;
  /** Donor-restricted cash, by fiscal year. Releases are already inside the forecast's gifts; this only times them. */
  restricted?: Record<string, { open?: number; received?: number[]; released?: number[] }>;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && isFinite(v);
/** Problems with a cash profile, in plain words (empty when it is usable). */
export function checkCashProfile(c: any): string[] {
  const o: string[] = []; if (c == null) return o;
  if (typeof c !== 'object' || Array.isArray(c)) return ['cash must be an object.'];
  if (c.fyStart != null && !(Number.isInteger(c.fyStart) && c.fyStart >= 1 && c.fyStart <= 12)) o.push('cash.fyStart must be a month number from 1 to 12.');
  const known = (k: string, at: string) => { if (!Object.hasOwn(CASH_LINES, k)) o.push(`${at}: unknown line "${k}". Use one of ${LINES.join(', ')}.`); };
  for (const [k, t] of Object.entries<any>(c.timing || {})) {
    known(k, 'cash.timing');
    if (typeof t === 'string') { if (!Object.hasOwn(TIMING_PRESETS, t)) o.push(`cash.timing.${k}: no pattern called "${t}".`); }
    else if (!Array.isArray(t) || t.length !== 12 || !t.every(v => isNum(v) && v >= 0) || !(t.reduce((a, b) => a + b, 0) > 0)) o.push(`cash.timing.${k} needs twelve numbers of zero or more, January to December, that are not all zero.`);
  }
  for (const [y, a] of Object.entries<any>(c.actuals || {})) for (const [k, v] of Object.entries<any>(a || {})) {
    known(k, `cash.actuals.${y}`);
    if (!Array.isArray(v) || v.length !== 12 || !v.every(x => x == null || isNum(x))) o.push(`cash.actuals.${y}.${k} needs twelve entries, January to December, each a number or null.`);
  }
  for (const [y, r] of Object.entries<any>(c.restricted || {})) {
    if (r?.open != null && !(isNum(r.open) && r.open >= 0)) o.push(`cash.restricted.${y}.open must be a number of zero or more.`);
    for (const f of ['received', 'released']) if (r?.[f] != null && (!Array.isArray(r[f]) || r[f].length !== 12 || !r[f].every((x: any) => isNum(x) && x >= 0))) o.push(`cash.restricted.${y}.${f} needs twelve numbers of zero or more, January to December.`);
  }
  return o;
}

const profileOf = (d: Client): CashProfile => ((d as any).cash || {}) as CashProfile;
/** True when the client's own timing makes any line uneven, so a within-year low can be seen. */
export function hasTiming(c: CashProfile | undefined): boolean {
  if (!c) return false;
  const uneven = (t: Timing) => { const w = typeof t === 'string' ? TIMING_PRESETS[t]?.w : t; return !!w && w.some(v => v !== w[0]); };
  return Object.values(c.timing || {}).some(t => t != null && uneven(t)) || Object.keys(c.actuals || {}).length > 0 || Object.keys(c.restricted || {}).length > 0;
}
export const fiscalStart = (d: Client, c: CashProfile = profileOf(d)) => c.fyStart ?? (orgType(d) === 'fp' ? 1 : 7);

/** The forecast year's cash lines, whole-year amounts (positive numbers; the sign is in CASH_LINES). */
export function yearLines(d: Client, M: ForecastResult, ri: number, t: number): Record<CashLine, number> {
  const x: any = M.res[ri].rows[t], o = M.ops[t], fd = x.fdn;
  const opIx = x.pools.filter((p: any) => p.op);
  // Depreciation sits inside the cost lines; take it out of each in proportion so only cash is left.
  const direct = fd ? fd.grants : o.direct, admin = o.admin, nc = o.direct + o.admin - o.cashOpex;
  const base = fd ? admin : direct + admin, k = base > 0 ? 1 - nc / base : 1;
  return {
    core: o.core, gifts: o.gifts, other: o.other, spending: x.dist, poolPay: x.ppay - opIx.reduce((a: number, p: any) => a + p.pay, 0),
    interestIncome: x.rint + opIx.reduce((a: number, p: any) => a + p.ret, 0), borrowing: x.ds?.draw || 0,
    direct: fd ? direct : direct * k, admin: base > 0 ? admin * k : admin + nc, excise: fd ? fd.exc : 0,
    pension: x.pen || 0, oneTime: x.hit - (x.pen || 0), debtInterest: x.dsi, debtPrincipal: x.ds?.principal || 0,
    capex: x.capex, tax: x.tax || 0, ownerDist: x.odist || 0,
  };
}

/** One forecast year, month by month. */
export function monthsOfYear(d: Client, M: ForecastResult, ri: number, t: number, fl: number, c: CashProfile = profileOf(d)) {
  const R = M.res[ri], x: any = R.rows[t], fy0 = fiscalStart(d, c), L = yearLines(d, M, ri, t);
  const order = Array.from({ length: 12 }, (_, i) => (fy0 - 1 + i) % 12), yr = x.yr;
  const label = (cal: number) => `${MONTHS[cal]} ${fy0 > 1 && cal >= fy0 - 1 ? yr - 1 : yr}`;
  const weights = (k: CashLine): number[] => {
    const v = c.timing?.[k];
    // With no timing given, a one-time cost lands in the first month: the cautious reading.
    if (v == null) return k === 'oneTime' ? MONTHS.map((_, i) => (i === order[0] ? 1 : 0)) : TIMING_PRESETS.even.w;
    return typeof v === 'string' ? TIMING_PRESETS[v].w : v;
  };
  const rst = c.restricted?.[String(yr)], act = c.actuals?.[String(yr)] || {}, plan = {} as Record<CashLine, number[]>;
  const released = rst?.released?.reduce((a, b) => a + b, 0) || 0;
  for (const k of LINES) {
    const w = weights(k), s = w.reduce((a, b) => a + b, 0);
    // Gifts: releases of restricted money come in the months given; the rest follows the gifts timing.
    const rest = k === 'gifts' && rst?.released ? Math.max(0, L[k] - released) : L[k], scale = k === 'gifts' && released > L[k] && released > 0 ? L[k] / released : 1;
    plan[k] = MONTHS.map((_, i) => rest * w[i] / s + (k === 'gifts' && rst?.released ? rst.released[i] * scale : 0));
  }
  const cashCosts = L.direct + L.admin + L.excise, day = cashCosts / 365, floor = fl * day;
  const prev: any = t > 0 ? R.rows[t - 1] : null;
  const open = prev ? prev.rs + prev.opP : (R.open.rs || 0) + (d.pools || []).filter(q => +q.bal > 0 && q.op).reduce((a, q) => a + +q.bal, 0);
  let bal = open, rb = rst?.open || 0, variance = 0;
  const months = order.map(cal => {
    const lines = {} as Record<CashLine, number>; let net = 0, closed = false;
    for (const k of LINES) {
      const a = act[k]?.[cal], v = a != null ? a : plan[k][cal]; if (a != null) { closed = true; variance += (a - plan[k][cal]) * CASH_LINES[k].sign; }
      lines[k] = v; net += v * CASH_LINES[k].sign;
    }
    bal += net;
    if (rst) rb += (rst.received?.[cal] || 0) - (rst.released?.[cal] || 0);
    return { month: label(cal), lines, net, balance: bal, days: day > 0 ? bal / day : Infinity, belowFloor: Math.max(0, floor - bal), beforeBorrowing: 0, actual: closed, restricted: rst ? rb : null, totalCash: rst ? bal + rb : null };
  });
  let borrowed = 0; for (const m of months) { borrowed += m.lines.borrowing - m.lines.debtPrincipal; m.beforeBorrowing = m.balance - borrowed; }
  const low = months.reduce((a, m) => (m.balance < a.balance - 1e-9 ? m : a)), close = months[11].balance;
  // The forecast's own year-end: what moves after the last month (excess to the portfolio, or draws to hold the floor).
  const yearEnd = x.rs + x.opP, transfers = yearEnd - (close - variance);
  const drawdown = Math.max(0, open - low.balance);
  return {
    yr, fiscalYearStarts: MONTHS[fy0 - 1], open, months, planned: L, low: { month: low.month, balance: low.balance, days: low.days, shortOfFloor: low.belowFloor },
    monthsBelowFloor: months.filter(m => m.belowFloor > 0.5).map(m => m.month), closeBeforeTransfers: close, yearEndTransfers: transfers, yearEnd: yearEnd + variance, yearEndDays: day > 0 ? (yearEnd + variance) / day : Infinity,
    varianceFromForecast: variance, floor, floorDays: fl, expensesPerDay: day,
    /** Cash needed on the first day of the year to stay at the floor in every month. */
    openingNeeded: floor + drawdown, openingNeededDays: fl + (day > 0 ? drawdown / day : 0),
    /** How far the year dips below both its opening and its closing balance: the part a yearly forecast cannot see. */
    hiddenDip: Math.max(0, Math.min(open, close) - low.balance),
    restrictedShort: rst ? months.filter(m => m.restricted! < -0.5).map(m => m.month) : [], releasesAboveGifts: Math.max(0, released - L.gifts),
  };
}
export type MonthlyYear = ReturnType<typeof monthsOfYear>;

export interface MonthlyOptions { cash?: CashProfile; ri?: number; stress?: string; year?: number }

/** The monthly cash view: one year in detail, every forecast year's low month, and the same year under a stress when asked. */
export function monthlyCash(ws: Workspace, key: string, S: Settings, o: MonthlyOptions = {}) {
  const d = ws.clients[key]; if (!d) throw new Error(`no client ${key}`);
  const own = profileOf(d), c: CashProfile = { ...own, ...(o.cash || {}), timing: { ...(own.timing || {}), ...(o.cash?.timing || {}) } };
  const bad = checkCashProfile(c); if (bad.length) throw new Error(bad.join(' '));
  const M = runForecast(forecastInputFor(ws, key, S, null)), fl = new Rules(d, S, null).floorDays;
  const ri = Math.min(o.ri ?? (M.res.length > 1 ? 1 : 0), M.res.length - 1), T = M.ops.findIndex(x => x.yr === (o.year ?? M.ops[0].yr));
  if (T < 0) throw new Error(`year must be one of ${M.ops.map(x => x.yr).join(', ')}.`);
  const all = M.ops.map((_, t) => monthsOfYear(d, M, ri, t, fl, c)), Y = all[T], timed = hasTiming(c);
  let stress = null as null | { key: string; name: string; year: MonthlyYear };
  if (o.stress) {
    const P = STRESS_PRESETS[o.stress]; if (!P) throw new Error(`stress must be one of ${Object.keys(STRESS_PRESETS).join(', ')}.`);
    const Ms = runForecast(forecastInputFor(ws, key, S, { shk: P[1], shkc: {}, shlen: P[2] || 1 }));
    stress = { key: o.stress, name: stressName(o.stress), year: monthsOfYear(d, Ms, ri, T, fl, c) };
  }
  const D = (v: number) => `${Math.round(v)} days`, notes: string[] = [];
  const headline = !timed ? `Enter when cash comes in and goes out to see ${Y.yr}'s low month`
    : Y.low.balance < -0.5 ? `Operating cash runs out in ${Y.low.month}, ${K(-Y.low.balance)} short`
    : Y.low.shortOfFloor > 0.5 ? `Operating cash falls to ${D(Y.low.days)} in ${Y.low.month}, ${K(Y.low.shortOfFloor)} below the ${fl}-day floor${Y.yearEndDays >= fl ? `, though the year ends at ${D(Y.yearEndDays)}` : ''}`
    : `Operating cash stays above the ${fl}-day floor all year; the low is ${D(Y.low.days)} in ${Y.low.month}`;
  if (!timed) notes.push('No timing has been entered for this client, so every line is spread evenly and a mid-year low cannot show.');
  if (c.fyStart == null) notes.push(`The fiscal year is assumed to start in ${Y.fiscalYearStarts}; enter the client's own start month.`);
  if (stress) notes.push(stress.year.low.shortOfFloor > 0.5 ? `In a ${stress.name} the low is ${D(stress.year.low.days)} in ${stress.year.low.month}, ${K(stress.year.low.shortOfFloor)} below the floor.` : `In a ${stress.name} the low is ${D(stress.year.low.days)} in ${stress.year.low.month}, still above the floor.`);
  if (Y.restrictedShort.length) notes.push(`Restricted cash released is more than was on hand in ${Y.restrictedShort.join(', ')}; check the amounts.`);
  if (Y.releasesAboveGifts > 0.5) notes.push(`Restricted releases are ${K(Y.releasesAboveGifts)} more than the forecast's gifts and grants for ${Y.yr}, so they are scaled down to match the forecast.`);
  if (Math.abs(Y.varianceFromForecast) > 0.5) notes.push(`Actual months put the year ${K(Math.abs(Y.varianceFromForecast))} ${Y.varianceFromForecast > 0 ? 'ahead of' : 'behind'} the forecast. Later years still start from the forecast.`);
  notes.push('Balances are at month-end; a dip inside a month is not shown.');
  return {
    label: 'Prototype, not for client use.', headline, timingEntered: timed, portfolio: M.res[ri].name, lines: CASH_LINES, year: Y, stress,
    years: all.map(y => ({ yr: y.yr, lowMonth: y.low.month, low: y.low.balance, lowDays: y.low.days, shortOfFloor: y.low.shortOfFloor, yearEnd: y.yearEnd, yearEndDays: y.yearEndDays, openingNeeded: y.openingNeeded, hiddenDip: y.hiddenDip })),
    notes,
  };
}
const K = (v: number) => (v >= 1000 ? '$' + (v / 1000).toFixed(1) + 'M' : '$' + Math.round(v) + 'K');
