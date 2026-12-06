// Headline tests on a forecast: every test's result per portfolio, and the ranked selection the decision
// view and deck lead with. Wraps the lifted test library with the rebuilt forecast engine.
import { create } from './headline.lifted.ts';
import { runForecast, Rules, histYear, orgType, shockWeights } from './forecast.ts';
import type { ForecastInput, Client } from './types.ts';
import { pensionEngine, type FirmCma } from './pension.ts';

function env(input: ForecastInput & { firmCma?: FirmCma | null }) {
  const S = input.settings, R = (d: Client) => new Rules(d, S, null), PE = pensionEngine(input.firmCma ?? null);
  return create({
    S, hv: histYear, IAM: { penResult: PE.pension, opebResult: PE.veba }, mtype: orgType, portW: shockWeights,
    WBM: () => S.meth === 'workbook',
    SPOL: (d: Client) => R(d).spendPolicy, SPN: (d: Client) => R(d).spendYears,
    FLOOR: (d: Client) => R(d).floorDays, GDSCR: (d: Client) => R(d).dscrMin,
    runWith: (pt: any, f: (m: any) => any) => f(runForecast({ ...input, overrides: pt })),
  });
}

/** Every headline test on every portfolio: pass/fail, margin, short value. */
export function allHeadlineTests(input: ForecastInput & { firmCma?: FirmCma | null }) {
  const H = env(input), M = runForecast(input);
  return {
    nm: M.res.map(r => r.p.n), nobase: !!M.nobase,
    tests: Object.keys(H.HTESTS).map(t => {
      try { const x = H.htest1(M, t); return { t, theme: H.HTHEME[t] || 'Other', res: x.res.map((r: any) => ({ ok: !!r.ok, na: !!r.na, mg: r.mg, mr: r.mr ?? r.mg, s: r.s, txt: r.txt })) }; }
      catch (e: any) { return { t, err: String(e && e.message || e) }; }
    }),
  };
}

/** The client's selected tests (up to five), ranked, with the headline title and theme order. */
export function rankHeadlineTests(input: ForecastInput & { firmCma?: FirmCma | null }) {
  const H = env(input), M = runForecast(input), X = H.htest(M);
  return { order: X.all.map((x: any) => x.t), cls: X.all.map((x: any) => x.cls), themes: X.themes, title: X.title, cur: X.cur, rec: X.rec };
}
