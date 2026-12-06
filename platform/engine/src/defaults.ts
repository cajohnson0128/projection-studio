// Built-in defaults that today's tool hard-wires. In the rebuilt product each of these becomes a firm
// setting (see docs/ARCHITECTURE.md); these values reproduce the current tool exactly.

export type GrowthKey = 'core' | 'gifts' | 'other' | 'direct' | 'admin';
export type CaseRates = Record<GrowthKey, number> & { ret: number; yld: number; share: number };

/** Base, downside and upside growth rates and portfolio return/yield adjustments (workbook rates). */
export const CASES: Record<string, CaseRates> = {
  base: { core: 0.035, gifts: 0.025, other: 0.02, direct: 0.032, admin: 0.03, ret: 0, yld: 0, share: 0.5 },
  down: { core: -0.02, gifts: -0.075, other: 0, direct: 0.05, admin: 0.042, ret: -0.01, yld: -0.01, share: 1 },
  up: { core: 0.06, gifts: 0.075, other: 0.04, direct: 0.027, admin: 0.025, ret: 0.02, yld: 0.008, share: 0.25 },
};

/** Scenario shocks: mild / moderate / severe levels. np = only for not-for-profits. */
export const SHOCKS: { k: string; n: string; lv: number[]; np?: 1 }[] = [
  { k: 'eq', n: 'Equity market drop', lv: [-0.10, -0.20, -0.35] },
  { k: 'rate', n: 'Interest rates rise', lv: [0.01, 0.02, 0.03] },
  { k: 'rev', n: 'Revenue drop', lv: [-0.05, -0.10, -0.20] },
  { k: 'cost', n: 'Cost increase', lv: [0.03, 0.06, 0.10] },
  { k: 'give', n: 'Giving and donations drop', lv: [-0.10, -0.25, -0.40], np: 1 },
  { k: 'grant', n: 'Government grants cut', lv: [-0.10, -0.25, -0.50], np: 1 },
  { k: 'infl', n: 'Inflation', lv: [0.02, 0.035, 0.05] },
  { k: 'debt', n: 'Debt cost rises', lv: [0.01, 0.02, 0.04] },
  { k: 'hit', n: 'One-time cash hit', lv: [0.05, 0.10, 0.25] },
];
/** Side effects of the inflation shock (as in 2022): rates up, equities down. */
export const INFL_SIDE = { rate: [0.01, 0.02, 0.025], eq: [-0.05, -0.10, -0.18] };

export const SPEND_INFLATION = 0.025;
export const TREND_CAP = 0.10;
export const DEFAULT_YEARS = [2021, 2022, 2023, 2024, 2025];

/** Simple three-asset assumptions used when the portfolio is not linked to the Portfolio proposal. */
export const SIMPLE_CMA = {
  eq: { n: 'US equities', r: 0.079, y: 0.03, v: 0.17 },
  bd: { n: 'US bonds', r: 0.04375, y: 0.0425, v: 0.065 },
  cs: { n: 'USD cash', r: 0.03, y: 0.03, v: 0.012 },
};
export const SIMPLE_COR = { eqbd: 0.15, eqcs: 0.05, bdcs: 0.2 };
