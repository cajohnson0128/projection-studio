// Shared data shapes. Client mirrors the saved-client record the current tool uses, so existing client
// files load unchanged; the API (later step) validates it on the way in.
export type { GrowthKey } from './defaults.ts';
import type { GrowthKey } from './defaults.ts';

export interface Pool {
  id?: string; n?: string; bal: number; fee?: number; payout?: number; op?: boolean; avail?: boolean; recv?: boolean;
  tgtd?: number; cap?: number; liq?: number; cur?: string; rec?: string; [k: string]: unknown;
}
export interface Link { to: string; mode?: 'amt' | 'pct'; amt?: number; pct?: number; g?: number; inrcv?: number }
export interface Client {
  name?: string; type?: string; kind?: string; yrs?: number[];
  core: number[]; gifts: number[]; other: number[]; direct: number[]; admin: number[];
  port?: number; res?: number; noncash?: number; capex?: number; principal?: number; interest?: number;
  payInRev?: number; grantAmt?: number;
  hist?: Record<string, (number | null)[] | null>;
  pools?: Pool[]; links?: Link[]; debts?: unknown[];
  spend?: { rule?: string; pct?: number; n?: number; w?: number };
  guard?: { days?: number; dscr?: number; draw?: number };
  fdn?: { on?: boolean; pf?: boolean; exr?: number; topup?: boolean };
  fp?: { tax?: number; od?: number };
  drv?: Record<string, any>; proj?: Record<string, any[]>; capplan?: (number | string | null)[];
  cbasis?: string; cgap?: Record<string, Record<string, number>>; opts?: Record<string, boolean>; pset?: { base?: string; show?: number[] };
  [k: string]: unknown;
}
export interface Settings {
  case?: 'base' | 'down' | 'up'; horizon?: number; detail?: boolean; meth?: string; sweep: number; spend?: string; spct?: number;
  downShare?: boolean; shk?: Record<string, any>; shkc?: Record<string, any>; hitYr?: number | null; floor: number;
  capex?: number | null; share?: number | null; shock: number; basis?: string; win: number; bshock?: number; shlen?: number;
  lev?: { rev?: number; cost?: number }; [k: string]: unknown;
}
/** Scenario overrides layered on top of settings (headline tests, goal tests, levers). */
export interface Overrides {
  g?: Partial<Record<GrowthKey, number>>; capex?: number; share?: number; rate?: number; res?: number; bs?: number; yld?: number; ret?: number;
  mkt?: boolean; mktk?: number; spct?: number; shk?: Record<string, any>; shkc?: Record<string, any>; hitYr?: number | null; shlen?: number;
  out?: { yr: number; amt: number; src?: string };
}
export interface PortfolioStats { r: number; v: number; y: number; [k: string]: unknown }
export interface PortfolioInput { n: string; st: PortfolioStats; stress: number; grp?: Record<string, number>; dur?: number; w?: Record<string, number>; fee?: number }
export interface PoolMix { n: string; r: number; v: number; eq: number; fi: number; dur: number; fee?: number }
export interface ForecastInput {
  client: Client; settings: Settings; overrides?: Overrides | null;
  market: { cashYield: number };
  portfolios: { linked: boolean; list: PortfolioInput[] };
  poolMixes: Record<string, { cur: PoolMix; rec: PoolMix }>;
  pensionContrib?: number[] | null;
  linkIn?: { flows: number[]; receivable: number };
  knownClient?: (key: string) => boolean;
}
export interface OpsYear { yr: number; rev: number; cost: number; core: number; gifts: number; other: number; direct: number; admin: number; surplus: number; cashOpex: number; dep: number; capex: number; lin: number }
export type ResultRow = Record<string, any> & { yr: number; end: number; dist: number; gap: number; dscr: number; spend: number };
export interface PortfolioResult { name: string; p: PortfolioInput; st: PortfolioStats; fee: number; rn: number; rg: number; rows: ResultRow[]; open: Record<string, number | null>; pools0: number; breach: number | null; peak: number; inc5: number }
export interface ForecastResult { d: Client; ops: OpsYear[]; res: PortfolioResult[]; capex: number; share: number; DS: any[]; ppeK: boolean; linked: boolean; nobase: boolean; shlen: number; fdn: boolean }
