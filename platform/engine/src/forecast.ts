// Financial forecast engine: operating projection, portfolio roll-forward, cash policy, asset pools,
// debt, foundation payout rules, for-profit tax and distributions, and the balance sheet, year by year.
//
// Pure function: everything it needs comes in through ForecastInput. No screens, no storage, no globals.
// Ported from the current tool's model() (Financial forecast module) and checked against its results on
// every reference client by test/forecast.parity.test.ts.

import type {
  Client, ForecastInput, ForecastResult, OpsYear, PortfolioInput, PortfolioResult, PoolMix, ResultRow,
  Settings, Overrides, GrowthKey,
} from './types.ts';
import { CASES, SHOCKS, INFL_SIDE, SPEND_INFLATION, TREND_CAP, DEFAULT_YEARS, type CaseRates } from './defaults.ts';

const LINE_KEYS: GrowthKey[] = ['core', 'gifts', 'other', 'direct', 'admin'];
const fin = (v: unknown): v is number => v != null && v !== '' && isFinite(v as number);
const nz = (v: unknown): number | null => (fin(v) ? +v : null);

// ---------- client facts ----------
export const orgType = (d: Client): string => d.type || (d.gifts && d.gifts.some(v => v > 0) ? 'np' : 'fp');

/** One historical year's figures: income lines plus balance-sheet items from hist, latest year falling back to top-level inputs. */
export function histYear(d: Client, i: number): Record<string, number | null> & { rev: number; cost: number; surplus: number; direct: number } {
  const n = d.core.length, L = n - 1, h = d.hist || {};
  const g = (k: string): number | null => {
    const a = (h as any)[k];
    if (a && a.length === n && a[i] != null && isFinite(a[i])) return +a[i];
    if (i === L && ['port', 'res', 'noncash', 'capex', 'principal', 'interest'].includes(k) && (d as any)[k] != null) return +(d as any)[k];
    return null;
  };
  const rev = +d.core[i] + +d.gifts[i] + +d.other[i], cost = +d.direct[i] + +d.admin[i];
  const o: any = { rev, cost, surplus: rev - cost };
  ['res', 'noncash', 'capex', 'principal', 'interest', 'debt', 'na', 'port', 'pinc', 'ca', 'cl', 'una', 'ppe', 'ar', 'inv', 'ap', 'fb', 'npl', 'opeb', 'defrev', 'rna', 'pna'].forEach(k => (o[k] = g(k)));
  o.direct = +d.direct[i];
  return o;
}

function histSeries(d: Client, k: string): number[] | null {
  const n = d.core.length;
  const sum = (ks: string[]) => Array.from({ length: n }, (_, i) => ks.reduce((a, x) => a + (+(d as any)[x][i] || 0), 0));
  if (k === 'rev') return sum(['core', 'gifts', 'other']);
  if (k === 'cost') return sum(['direct', 'admin']);
  if ((LINE_KEYS as string[]).includes(k)) return (d as any)[k].map(Number);
  const a = d.hist && (d.hist as any)[k];
  return a && a.length === n ? a.map(Number) : null;
}

function trendOf(a: number[] | null, win: number): number | null {
  if (!a) return null;
  const n = a.length, N = Math.min(win, n);
  if (N < 2) return null;
  const x = a[n - N], y = a[n - 1];
  return x > 0 && y > 0 ? Math.pow(y / x, 1 / (N - 1)) - 1 : null;
}

function yoy(a: number[]): (number | null)[] {
  return a.map((v, i) => (i === 0 ? null : a[i - 1] > 0 && isFinite(v) ? v / a[i - 1] - 1 : null));
}

/** Half the standard deviation of historical yearly growth, kept between 1% and 5%: the downside/upside gap in "hist" mode. */
function histSd(d: Client, k: string): number | null {
  const a = yoy(histSeries(d, k) || []).filter((v): v is number => v != null && isFinite(v));
  if (a.length < 2) return null;
  const m = a.reduce((x, y) => x + y, 0) / a.length;
  const sd = Math.sqrt(a.reduce((x, y) => x + (y - m) * (y - m), 0) / (a.length - 1));
  return Math.max(0.01, Math.min(0.05, sd / 2));
}

// ---------- rules that depend on client + settings ----------
export class Rules {
  readonly d: Client; readonly S: Settings; readonly PT: Overrides | null;
  constructor(d: Client, S: Settings, PT: Overrides | null) { this.d = d; this.S = S; this.PT = PT; }
  get workbook() { return this.S.meth === 'workbook'; }
  get detail() { return !!this.S.detail; }
  get horizon() { return this.S.horizon === 10 ? 10 : 5; }
  get shockYears() { const n = +((this.PT && this.PT.shlen) || this.S.shlen || 1); return n >= 1 && n <= 3 ? Math.round(n) : 1; }
  get foundation() { const d = this.d; return !this.workbook && (d.fdn && d.fdn.on != null ? !!d.fdn.on : d.kind === 'found'); }
  get privateFoundation() {
    const d = this.d;
    return this.foundation && (d.fdn && d.fdn.pf != null ? !!d.fdn.pf : !/community\s+(foundation|trust|fund)|public charity|united way/i.test(String(d.name || '')));
  }
  get exciseRate() { const v = this.d.fdn && this.d.fdn.exr; return fin(v) ? +v : 0.0139; }
  get payoutTopUp() { return this.privateFoundation && !(this.d.fdn && this.d.fdn.topup === false); }
  get forProfit() { return !this.workbook && orgType(this.d) === 'fp'; }
  get spendPolicy(): { rule: string; pct: number; n?: number; w?: number } {
    const s = this.d.spend; return s && s.rule ? (s as any) : { rule: this.S.spend || 'income', pct: this.S.spct || 0.045 };
  }
  get spendYears() { const n = +(this.spendPolicy.n || 3); return [1, 3, 5].includes(n) ? n : 3; }
  get spendWeight() { const w = this.spendPolicy.w; return w != null && isFinite(w) ? Math.max(0, Math.min(0.95, +w)) : 0.7; }
  get floorDays() { const g = this.d.guard || {}; return +g.days! > 0 ? +g.days! : this.S.floor; }
  get dscrMin() { const g = this.d.guard || {}; return +g.dscr! > 0 ? +g.dscr! : 1.25; }
  get spendCap() {
    if (this.workbook) return 0.05;
    const g = this.d.guard || {}; if (+g.draw! > 0) return +g.draw!;
    const sp = this.spendPolicy; return sp.rule !== 'income' ? Math.max(0.05, (sp.pct || 0) + 0.01) : 0.05;
  }
  get caseBasis() { return this.workbook ? 'wb' : this.d.cbasis ? this.d.cbasis : 'hist'; }
  get leversOn() { const o = this.d.opts || {}; return o.levers != null ? !!o.levers : false; }
  get noBase() { return (this.d.pset || { base: 'cur' }).base === 'none'; }
  taxRate() {
    const d = this.d, v = d.fp && d.fp.tax; if (fin(v)) return +v;
    const h: any = d.hist || {}, L = d.core.length - 1, tx = (h.taxexp || [])[L];
    if (tx != null && isFinite(tx)) { const o = histYear(d, L), pre = o.surplus - (+d.interest! || 0); if (pre > 0 && tx >= 0 && tx / pre < 0.6) return tx / pre; }
    return 0.21;
  }
  ownerDistRate() {
    const d = this.d, v = d.fp && d.fp.od; if (fin(v)) return Math.max(0, Math.min(1, +v));
    const h: any = d.hist || {}, L = d.core.length - 1, od = (h.odist || [])[L], tx = (h.taxexp || [])[L];
    if (od != null && isFinite(od) && od > 0) { const o = histYear(d, L), at = o.surplus - (+d.interest! || 0) - (+tx || 0); if (at > 0) return Math.min(1, od / at); }
    return 0;
  }
  capexFor(t: number, flat: number) { const v = this.d.capplan && this.d.capplan[t]; return fin(v) ? +v : flat; }

  /** Growth rate for one income line in forecast year t, before the case gap. */
  baseRate(k: GrowthKey, t: number): number {
    const d = this.d, S = this.S, seg = t === 0 ? 0 : t <= 2 ? 1 : t <= 4 ? 2 : 3;
    const dv = d.drv && d.drv[k];
    if (dv && dv.on && this.detail) {
      const vg = nz(dv.vg && dv.vg[seg]), pg = nz(dv.pg && dv.pg[seg]);
      if (!(vg == null && pg == null)) return (1 + (vg || 0)) * (1 + (pg || 0)) - 1;
    }
    const pj = nz(d.proj && d.proj[k] && d.proj[k][seg]); if (pj != null) return pj;
    if (S.basis === 'trend' && k === 'admin' && this.foundation) return SPEND_INFLATION;
    if (S.basis === 'trend') {
      const tr = trendOf(histSeries(d, k), S.win);
      if (tr != null) {
        const c = Math.max(-TREND_CAP, Math.min(TREND_CAP, tr)), nY = Math.min(S.win, d.core.length), F = nY <= 2 ? 1 : 3;
        const tt = +t || 0, w = nY <= 2 ? (tt ? 0 : 0.5) : Math.max(0, 1 - tt / F);
        const LR = k === 'admin' && this.foundation ? SPEND_INFLATION : CASES.base[k];
        return LR + (c - LR) * w;
      }
    }
    return CASES.base[k];
  }
  caseGap(k: GrowthKey, cs: CaseRates, cn: string): number {
    if (cn === 'base') return 0;
    const wb = cs[k] - CASES.base[k], mode = this.caseBasis;
    if (mode === 'custom') { const v = this.d.cgap && this.d.cgap[cn] && this.d.cgap[cn][k]; return fin(v) ? +v : wb; }
    if (mode === 'hist') { if (k === 'direct' || k === 'admin') return wb; const sd = histSd(this.d, k); if (sd == null) return wb; return (cn === 'down' ? -1 : 1) * sd; }
    return wb;
  }
  growth(k: GrowthKey, cs: CaseRates, cn: string, t: number) {
    const PT = this.PT, S = this.S;
    return this.baseRate(k, t) + this.caseGap(k, cs, cn) + ((PT && PT.g && PT.g[k]) || 0) +
      (this.leversOn && S.lev ? (k === 'direct' || k === 'admin' ? S.lev.cost || 0 : S.lev.rev || 0) : 0);
  }
  shocks() {
    const PT = this.PT, S = this.S, d = this.d;
    const L: any = PT && PT.shk ? PT.shk : S.shk || {}, C: any = PT && PT.shk ? PT.shkc || S.shkc || {} : S.shkc || {}, o: any = {};
    SHOCKS.forEach(x => {
      const applies = !x.np || orgType(d) === 'np', lvl = L[x.k] || 0, cust = C[x.k];
      o[x.k] = applies ? (lvl === 'c' || lvl === 4 ? (cust == null ? 0 : +cust) : lvl > 0 ? x.lv[lvl - 1] : 0) : 0;
    });
    const il = L.infl || 0;
    if (il) { const e0 = o.eq, ii = il === 'c' || il === 4 ? null : il - 1; o.rate += ii == null ? 0.02 : INFL_SIDE.rate[ii]; o.eq = (1 + e0) * (1 + (ii == null ? -0.1 : INFL_SIDE.eq[ii])) - 1; }
    o.hitYr = +((PT && PT.shk ? PT.hitYr : null) ?? S.hitYr) || null;
    o.hitCust = L.hit === 'c' || L.hit === 4;
    o.inflCostLevel = il;
    return o as Record<string, number> & { hitYr: number | null; hitCust: boolean; inflCostLevel: any };
  }
  principal(): number {
    const d = this.d, P = +d.principal! || 0, L = d.core.length - 1, db = histYear(d, L).debt;
    if (db! > 0 && P > 0.3 * db! && L > 0) {
      const prev: number[] = [];
      for (let i = 0; i < L; i++) { const v = histYear(d, i).principal; if (v != null && isFinite(v) && v > 0) prev.push(+v); }
      if (prev.length) { const a = prev.reduce((x, y) => x + y, 0) / prev.length; if (a < P) return Math.min(a, db!); }
    }
    return P;
  }
  debtSchedule() {
    const d = this.d, T = (this.detail && d.debts) || [], L = d.core.length - 1, y0 = (d.yrs || DEFAULT_YEARS)[L] + 1, dr = (this.PT && this.PT.rate) || 0;
    if (!T.length) {
      const db0 = histYear(d, L).debt, P = this.principal();
      return Array.from({ length: this.horizon }, (_, t) => {
        const open = db0 == null ? null : Math.max(0, db0 - P * t);
        const pp = open == null ? P : Math.min(P, open);
        return {
          yr: y0 + t, open, draw: 0, principal: pp,
          interest: (this.workbook || !(db0! > 0) || open == null ? 1 : open / db0!) * d.interest! * (1 + (dr && d.interest ? dr / Math.max(0.01, d.interest / Math.max(1, db0 || 1)) : 0)),
          close: open == null ? null : Math.max(0, open - pp),
        };
      });
    }
    const out = Array.from({ length: this.horizon }, (_, t) => ({ yr: y0 + t, open: 0 as number | null, draw: 0, principal: 0, interest: 0, close: 0 as number | null }));
    T.forEach((x: any) => {
      let bal = Math.max(0, +x.bal || 0);
      const rate = (+x.rate || 0) / 100 + dr, mat = +x.mat || y0 + 9, dyr = +x.dyr || null, amt = Math.max(0, +x.draw || 0);
      out.forEach(o => {
        const open = bal, draw = dyr === o.yr ? amt : 0, avail = open + draw; let pr = 0;
        if (o.yr <= mat && avail > 0) {
          if (x.am === 'bullet') pr = o.yr === mat ? avail : 0;
          else if (x.am === 'fixed') pr = o.yr === mat ? avail : Math.min(avail, Math.max(0, +x.pay || 0));
          else pr = avail / Math.max(1, mat - o.yr + 1);
        }
        const int = (open + draw / 2) * rate; bal = avail - pr;
        o.open = (o.open as number) + open; o.draw += draw; o.principal += pr; o.interest += int; o.close = (o.close as number) + bal;
      });
    });
    return out;
  }
}

/** Split of a portfolio used for shocks: public equity, private assets, fixed income and its duration. */
export function shockWeights(p: PortfolioInput) {
  if (p.grp) return { eq: p.grp['Public equity'] || 0, priv: p.grp['Private assets'] || 0, fi: p.grp['Fixed income'] || 0, dur: p.dur || 6 };
  return { eq: (p.w && p.w.eq) || 0, priv: 0, fi: (p.w && p.w.bd) || 0, dur: 6 };
}

/** Linked-organization payments out: fixed $K growing yearly, or a share of grants paid. */
function linkOut(d: Client, gr: number, t: number, known?: (k: string) => boolean) {
  return (d.links || []).filter(l => l.to && (!known || known(l.to))).map(l => ({
    to: l.to, amt: l.mode === 'pct' ? Math.max(0, (+l.pct! || 0) / 100 * gr) : Math.max(0, +l.amt! || 0) * Math.pow(1 + (+l.g! || 0) / 100, t), mode: l.mode || 'amt',
  }));
}

export function runForecast(input: ForecastInput): ForecastResult {
  const { client: d, settings: S, market } = input;
  const PT = input.overrides || null;
  const R = new Rules(d, S, PT);
  const caseName = S.case || 'base', cs = CASES[caseName];
  const WB = R.workbook, HZ = R.horizon;
  const capex0 = S.capex ?? d.capex!, capF = 1 + ((PT && PT.capex) || 0), capex = capex0 * capF;
  const share = Math.min(1, Math.max(0, (S.share ?? (caseName === 'down' && !WB && S.downShare === false ? CASES.base.share : cs.share)) + ((PT && PT.share) || 0)));
  const L = d.core.length - 1, y0 = (d.yrs || DEFAULT_YEARS)[L] + 1;
  const g: Record<GrowthKey, number> = { core: d.core[L], gifts: d.gifts[L], other: d.other[L], direct: d.direct[L], admin: d.admin[L] };
  { const pin = WB ? 0 : Math.max(0, +d.payInRev! || 0); if (pin) { const fo = Math.min(pin, Math.max(0, g.other)); g.other -= fo; g.core = Math.max(0, g.core - (pin - fo)); } }
  const LI = WB ? [] : input.linkIn?.flows || [];
  const INR = WB ? 0 : input.linkIn?.receivable || 0;
  if (INR > 0) g.gifts = Math.max(0, g.gifts - INR);
  const SLN = R.shockYears, ph = (x: number) => (SLN > 1 ? Math.pow(1 + x, 1 / SLN) - 1 : x), ramp = (t: number) => Math.min(1, (t + 1) / SLN);
  const NB = R.noBase, FD = R.foundation, FP = R.forProfit, np = orgType(d) === 'np';
  const ops: OpsYear[] = [], PP0 = +(histYear(d, L).ppe!) || 0; let PPo = PP0;
  const SK = R.shocks(), gsh = d.grantAmt! > 0 && d.core[L] > 0 ? Math.min(1, d.grantAmt! / d.core[L]) : 0;
  const ilv = SK.inflCostLevel || 0;
  const ipp = ilv > 0 && ilv < 4 ? SHOCKS[6].lv[ilv - 1] : ilv ? +(((PT && PT.shk ? PT.shkc : S.shkc) || {}) as any).infl || 0 : 0;
  for (let t = 0; t < HZ; t++) {
    for (const k of LINE_KEYS) g[k] *= 1 + R.growth(k, cs, caseName, t) + ((k === 'direct' || k === 'admin') && t < 2 ? ipp : 0);
    { const bsk = 1 - (1 - (S.bshock || 0)) * (1 - ((PT && PT.bs) || 0)); if (t === 0 && bsk) (['core', 'gifts', 'other'] as GrowthKey[]).forEach(k => (g[k] *= 1 - bsk)); }
    if (t < SLN) {
      g.core *= (1 + ph(SK.rev)) * (1 + ph(SK.grant * gsh)); g.other *= 1 + ph(SK.rev);
      if (!np) g.gifts *= 1 + ph(SK.rev); else g.gifts *= 1 + ph(SK.give);
      g.direct *= 1 + ph(SK.cost); g.admin *= 1 + ph(SK.cost);
    }
    const cx = R.capexFor(t, capex0) * capF, gin = LI[t] || 0;
    const dep = WB || !(PP0 > 0) ? d.noncash! : d.noncash! * PPo / PP0;
    PPo = Math.max(0, PPo + cx - dep);
    const rev = g.core + g.gifts + g.other + gin, cost = g.direct + g.admin + (dep - d.noncash!);
    ops.push({ yr: y0 + t, rev, cost, core: g.core, gifts: g.gifts + gin, other: g.other, direct: g.direct, admin: g.admin, surplus: rev - cost, cashOpex: cost - dep, dep, capex: cx, lin: gin });
  }
  const DS = R.debtSchedule(), h = histYear(d, L), res0 = d.res! * (1 + ((PT && PT.res) || 0));
  const ppeK = h.ppe != null, ppe0 = h.ppe || 0, debt0 = DS[0].open || 0;
  const hst: any = d.hist || {}, TA = (hst.ta || [])[L], TL = (hst.tl || [])[L], NA = (hst.na || [])[L];
  const PENC = WB ? null : input.pensionContrib || null;
  const PL = input.portfolios, PLL = !!PL.linked;
  const hp = ((hst.port as number[]) || []).map(Number).filter(v => isFinite(v) && v > 0);
  const floorDays = R.floorDays, spendPol = R.spendPolicy, spN = R.spendYears, spW = R.spendWeight, payTop = R.payoutTopUp, pf = R.privateFoundation, exr = R.exciseRate;
  const txR = FP ? R.taxRate() : 0, odR = FP ? R.ownerDistRate() : 0;
  const cashY = market.cashYield;

  const res: PortfolioResult[] = PL.list.map((p, pi) => {
    const PO = (d.pools || []).filter(q => +q.bal > 0).map(q => {
      const mixes = input.poolMixes[q.id!];
      if (!mixes) throw new Error(`pool ${q.id} has no resolved mix`);
      return { q, mx: pi === 0 && !(NB && PLL) ? mixes.cur : mixes.rec, bal: +q.bal, ret: 0, pay: 0, in: 0, out: 0 };
    });
    const POOL0 = PO.reduce((a, x) => a + x.bal, 0);
    const st = p.st, fee = PLL ? 0 : +p.fee! || 0, rn = st.r - fee, rg = rn - st.v * st.v / 2;
    let val = d.port!, rs = res0, ppe = ppe0;
    const rows: ResultRow[] = [], B = hp.length ? hp.slice(-5) : [d.port!];
    if (B[B.length - 1] !== d.port) B.push(d.port!);
    const oa = TA != null ? TA - res0 - d.port! - ppe0 - POOL0 : 0, ol = TL != null ? TL - debt0 : 0;
    const A0 = res0 + d.port! + ppe0 + oa + POOL0, Lb0 = debt0 + ol, na0 = A0 - Lb0;
    const open = { rs, port: val, ppe, oa, pools: POOL0, debt: debt0, ol, na: na0, diff: TA != null && TL != null && NA != null ? TA - TL - NA : null };
    let na = na0, prevD: number | null = null, SB = 0;
    const PW = shockWeights(p);
    const hitAmt = SK.hit ? (SK.hitCust ? SK.hit : SK.hit * ops[0].cost) : 0, hitYr = SK.hitYr && SK.hitYr >= ops[0].yr ? SK.hitYr : ops[0].yr;
    ops.forEach((o0, t) => {
      let o = o0;
      const ds = DS[t], dsi = ds.interest + SK.debt * ramp(t) * (ds.open || 0);
      const yld = Math.max(0, st.y + cs.yld + ((PT && PT.yld) || 0) + PW.fi * SK.rate * ramp(t)), cx = o.capex;
      let r = (WB ? st.r : rg) + cs.ret + ((PT && PT.ret) || 0);
      if (t === 0 && ((WB && caseName === 'down') || (PT && PT.mkt))) r = p.stress * (PT && PT.mkt ? PT.mktk ?? 1 : S.shock / 100);
      if (t < SLN) { const e = ph(SK.eq); r += PW.eq * e + PW.priv * e * 0.6 - PW.fi * PW.dur * SK.rate / SLN; }
      const pen = PENC ? PENC[t] || 0 : 0, hit = (o.yr === hitYr ? hitAmt : 0) + pen;
      const inc = val * yld, avg3 = B.slice(-3).reduce((a, x) => a + x, 0) / Math.min(3, B.length);
      const spR = spendPol.pct + ((PT && PT.spct) || 0), avgN = B.slice(-spN).reduce((a, x) => a + x, 0) / Math.min(spN, B.length);
      const py = B.length > 1 ? (B[B.length - 2] + val) / 2 : val, ret = val * r, rint = WB ? 0 : Math.max(0, rs) * cashY;
      let dist = WB || spendPol.rule === 'income' ? inc * share
        : spendPol.rule === 'hybrid' ? Math.max(0, prevD == null ? spR * avgN : spW * prevD * (1 + SPEND_INFLATION) + (1 - spW) * spR * val)
        : Math.max(0, spR * avgN);
      if (FD && payTop) dist = Math.max(dist, 0.05 * py);
      prevD = dist;
      let end = val + ret - dist;
      if (!WB && end < 0) { dist = Math.max(0, val + ret); end = val + ret - dist; prevD = dist; }
      let fd: any = null;
      if (FD) {
        const exc = pf ? exr * (inc + Math.max(0, ret - inc)) : 0, gN = Math.max(0, dist - o0.admin - exc), dl = gN + exc - o0.direct;
        o = { ...o0, direct: gN, cost: o0.cost + dl, surplus: o0.surplus - dl, cashOpex: o0.cashOpex + dl };
        fd = { grants: gN, admin: o0.admin, exc, req: pf ? Math.max(0, 0.05 * py - exc) : 0, qual: gN + o0.admin, short: pf ? Math.max(0, 0.05 * py - exc - (gN + o0.admin)) : 0 };
      }
      const lout = linkOut(d, FD ? fd.grants : o.direct, t, input.knownClient);
      const OUT = PT && PT.out && PT.out.yr === o.yr ? PT.out : null, oamt = OUT ? Math.max(0, OUT.amt) : 0;
      const cfo = o.surplus + o.dep - dsi + rint - hit;
      const net0 = cfo - cx + dist + ds.draw - ds.principal - (OUT && OUT.src !== 'port' ? oamt : 0);
      if (OUT && OUT.src === 'port') end -= oamt;
      let pret = 0, ppay = 0;
      PO.forEach(x => {
        const m = x.mx;
        const rr = (WB ? m.r : m.r - m.v * m.v / 2) - (m.fee || 0) - (+x.q.fee! || 0) + m.fi * SK.rate * ramp(t) + (t < SLN ? m.eq * ph(SK.eq) - m.fi * m.dur * SK.rate / SLN : 0);
        x.ret = x.bal * rr; x.pay = Math.max(0, (+x.q.payout! || 0) * x.bal); x.in = 0; x.out = 0; x.bal += x.ret - x.pay; pret += x.ret; ppay += x.pay;
      });
      rs = rs + net0 + ppay;
      let tx = 0, od = 0;
      if (FP) { const ti = o.surplus - dsi + rint + inc - hit; tx = txR * Math.max(0, ti); od = odR * Math.max(0, ti - tx); rs -= tx + od; }
      let sweep = 0, sbd = 0;
      if ((WB ? R.detail : true) && S.sweep > 0) {
        const ex = rs - S.sweep * o.cashOpex / 365;
        if (ex > 0) {
          sweep = ex; rs -= ex; let left = ex;
          PO.filter(x => x.q.recv).forEach(x => { const room = +x.q.tgtd! > 0 ? Math.max(0, x.q.tgtd! * o.cashOpex / 365 - x.bal) : Infinity, mv = Math.min(left, room); x.bal += mv; x.in += mv; left -= mv; });
          end += left;
        }
      }
      {
        PO.filter(x => x.q.op).forEach(x => { if (rs >= 0) return; const dr = Math.min(-rs, x.bal); x.bal -= dr; x.out += dr; rs += dr; });
        let need = o.cashOpex * floorDays / 365 - rs - PO.filter(x => x.q.op).reduce((a, x) => a + x.bal, 0);
        PO.filter(x => x.q.avail && !x.q.op).forEach(x => {
          if (need <= 0) return;
          const cap = x.q.cap! > 0 ? +x.q.cap! : Infinity, dr = Math.max(0, Math.min(need, x.bal * (x.q.liq ?? 1), cap));
          x.bal -= dr; x.out += dr; rs += dr; need -= dr;
        });
        if (FD && need > 0 && end > 0) { const dr = Math.min(need, end); end -= dr; rs += dr; need -= dr; }
        if (!WB && !FD && rs < 0 && end > 0) { const dr = Math.min(-rs, end); end -= dr; rs += dr; sweep -= dr; }
        if (!WB && rs < 0) PO.filter(x => x.q.avail).forEach(x => { if (rs >= 0) return; const dr = Math.min(-rs, x.bal); x.bal -= dr; x.out += dr; rs += dr; });
        if (!WB && rs < 0) { sbd = -rs; SB += sbd; rs = 0; }
        else if (!WB && SB > 0) { const rp = Math.min(SB, Math.max(0, rs - o.cashOpex * floorDays / 365)); SB -= rp; rs -= rp; sbd = -rp; }
      }
      ppe = ppe + cx - o.dep + oamt;
      const dna = o.surplus - dsi + ret + rint - hit + pret - tx - od; na += dna;
      const opP = PO.filter(x => x.q.op).reduce((a, x) => a + x.bal, 0), avP = PO.filter(x => x.q.avail && !x.q.op).reduce((a, x) => a + x.bal, 0), allP = PO.reduce((a, x) => a + x.bal, 0);
      const A = rs + end + ppe + oa + allP, Lb = (ds.close || 0) + ol + SB, chk = A - Lb - na;
      const days = Math.max(0, rs + opP) / o.cashOpex * 365, gap = Math.max(0, o.cashOpex * floorDays / 365 - rs - opP);
      const dsv = ds.principal + dsi, dscrW = dsv > 0 ? (o.surplus + o.dep - cx) / dsv : Infinity;
      const dscr = WB ? dscrW : dsv > 0 ? (o.surplus + o.dep + dist + ppay + rint) / dsv : Infinity;
      const daysAll = (Math.max(0, rs + opP) + avP + end) / o.cashOpex * 365, spend = val > 0 ? dist / val : 0;
      rows.push({
        yr: o.yr, open: val, end, inc, dist, ret, rint, avg3, dsi, hit, pen, daysAll,
        pools: PO.map(x => ({ n: x.q.n, bal: x.bal, ret: x.ret, pay: x.pay, in: x.in, out: x.out, op: !!x.q.op, mix: x.mx.n })),
        opP, allP, pret, ppay, loss: Math.min(0, ret), rs, days, gap, dscr, dscrW, spend, sweep, sb: SB, sbd, cfo, capex: cx, fdn: fd, tax: tx, odist: od, lout,
        ppe, oa, debt: ds.close || 0, ol, na, dna, A, Lb, chk, ds,
      });
      val = end; B.push(end);
    });
    const br = rows.find(x => x.gap > 0 || x.dscr < R.dscrMin || x.spend > R.spendCap);
    return { name: p.n, p, st, fee, rn, rg, rows, open, pools0: PO.length, breach: br ? br.yr : null, peak: Math.max(...rows.map(x => x.gap)), inc5: rows.slice(0, 5).reduce((a, x) => a + x.dist, 0) };
  });
  return { d, ops, res, capex, share, DS, ppeK, linked: PLL, nobase: PLL && NB, shlen: SLN, fdn: FD };
}
