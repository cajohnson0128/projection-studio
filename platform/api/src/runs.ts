// Runs: one engine call on one client, with the exact inputs recorded (client and proposal versions,
// firm data versions, settings) so any figure can be traced and reproduced later.
import { forecastInputFor, type Workspace } from '../../engine/src/client.ts';
import { runForecast } from '../../engine/src/forecast.ts';
import { allHeadlineTests, rankHeadlineTests } from '../../engine/src/headline.ts';
import { monteCarlo, type McOptions } from '../../engine/src/montecarlo.ts';
import { pensionEngine } from '../../engine/src/pension.ts';
import { insuranceEngine } from '../../engine/src/insurance.ts';
import { tierReview, allPoolsTogether } from '../../engine/src/liquidity.ts';
import { ladderReview, type LadderPolicy } from '../../engine/src/ladder.ts';
import { monthlyCash, checkCashProfile, type CashProfile } from '../../engine/src/monthly.ts';
import type { Settings, Overrides } from '../../engine/src/types.ts';
import type { Db } from './db.ts';
import { activeFirmData, HttpError, saveRun } from './store.ts';

export const ENGINE_VERSION = 'engine-0.1.0';
export const RUN_TYPES = ['forecast', 'headline', 'montecarlo', 'pension', 'veba', 'insurance', 'ladder', 'liquidity', 'pools', 'monthlycash'] as const;
export type RunType = typeof RUN_TYPES[number];

/** The current tool's starting settings for a client (Financial forecast defaults). */
export const DEFAULT_SETTINGS: Omit<Settings, 'client'> = {
  horizon: 5, detail: false, meth: 'studio', sweep: 120, spend: 'income', spct: 0.045, downShare: false,
  shk: { eq: 0, rev: 0 }, shkc: {}, hitYr: null, case: 'base', floor: 90, capex: null, share: null, shock: 100,
  basis: 'trend', win: 3, tline: 'rev', psrc: 'linked', bshock: 0, combo: 'none',
};

/** Loads everything a run reads, scoped to the firm, and notes each version used. */
export async function workspaceFor(db: Db, firmId: string) {
  const F = await activeFirmData(db, firmId);
  const rows = await db.all("SELECT kind, rkey, version, data FROM records WHERE firm_id = ? AND deleted_at IS NULL AND kind IN ('client','proposal')", [firmId]);
  const clients: Workspace['clients'] = {}, proposals: Workspace['proposals'] = {}, versions: Record<string, number> = {};
  for (const r of rows) { (r.kind === 'client' ? clients : proposals)[r.rkey] = JSON.parse(r.data); versions[`${r.kind}:${r.rkey}`] = r.version; }
  const ws: Workspace = { clients, proposals, sets: F.sets, ref: F.ref, firmCma: F.firmCma, simplePorts: F.simplePorts, cashYield: F.market.cashYield };
  return { ws, recordVersions: versions, firmDataVersions: F.versions, ladder: F.ladder };
}

export interface RunRequest { type: RunType; settings?: Partial<Settings>; overrides?: Overrides | null; montecarlo?: Partial<McOptions>; ladder?: LadderPolicy; stress?: string; portfolio?: number; cash?: CashProfile; year?: number }

export function execute(ws: Workspace, key: string, req: RunRequest, firm: { ladder?: any } = {}) {
  const d = ws.clients[key]; if (!d) throw new HttpError(404, `No client ${key}.`);
  const S = { ...DEFAULT_SETTINGS, ...(req.settings || {}), client: key } as Settings;
  const input = () => forecastInputFor(ws, key, S, req.overrides ?? null);
  switch (req.type) {
    case 'forecast': return runForecast(input());
    case 'headline': { const inp = { ...input(), firmCma: ws.firmCma }; return { tests: allHeadlineTests(inp), ranking: rankHeadlineTests(inp) }; }
    case 'montecarlo': {
      // Each forecast portfolio's expected return, volatility and fee, from the client's starting portfolio.
      const M = runForecast(input());
      const ps = M.res.map(r => ({ n: r.name, r: r.st.r, v: r.st.v, cost: r.fee || 0 }));
      const o: McOptions = { yrs: 10, n: 2000, pct: S.spct ?? 0.045, infl: 0.025, start: +(d.port || 0) || 1, ...(req.montecarlo || {}) };
      if (o.n > 20000 || o.yrs > 50) throw new HttpError(400, 'Monte Carlo is limited to 20,000 paths and 50 years.');
      return { options: o, portfolios: ps, results: monteCarlo(ps, o) };
    }
    case 'pension': case 'veba': {
      const r = pensionEngine(ws.firmCma)[req.type === 'veba' ? 'veba' : 'pension'](d);
      if (!r) throw new HttpError(422, `This client has no complete ${req.type === 'veba' ? 'VEBA' : 'pension'} plan record.`);
      return r;
    }
    case 'insurance': {
      const r = insuranceEngine(ws.firmCma).review((d as any).ins);
      if (!r) throw new HttpError(422, 'This client has no insurance record with surplus and premium figures.');
      return r;
    }
    case 'ladder': {
      // The client's own ladder policy (saved on its record as `ladder`) with any changes sent in this request.
      const pol = { ...((d as any).ladder || {}), ...(req.ladder || {}) };
      if (pol.stress && !['gfc', 'covid', 'infl22', 'gfc3'].includes(pol.stress)) throw new HttpError(400, 'stress must be one of gfc, covid, infl22, gfc3.');
      { const bad = checkCashProfile((d as any).cash); if (bad.length) throw new HttpError(400, bad.join(' ')); }
      return ladderReview(ws, key, S, { policy: pol, firm: firm.ladder, ri: req.portfolio });
    }
    case 'monthlycash': {
      // The client's own timing (saved on its record as `cash`) with any changes sent in this request.
      const bad = [...checkCashProfile((d as any).cash), ...checkCashProfile(req.cash)]; if (bad.length) throw new HttpError(400, bad.join(' '));
      if (req.stress && !['gfc', 'covid', 'infl22', 'gfc3'].includes(req.stress)) throw new HttpError(400, 'stress must be one of gfc, covid, infl22, gfc3.');
      const yrs = runForecast(input()).ops.map(x => x.yr); if (req.year != null && !yrs.includes(req.year)) throw new HttpError(400, `year must be one of ${yrs.join(', ')}.`);
      return monthlyCash(ws, key, S, { cash: req.cash, stress: req.stress, year: req.year, ri: req.portfolio });
    }
    case 'liquidity': { const { M, Ms, ...T } = tierReview(ws, key, S, { stress: req.stress, ri: req.portfolio }); void M; void Ms; return T; }
    case 'pools': return { current: allPoolsTogether(ws, key, S, 'cur'), recommended: allPoolsTogether(ws, key, S, 'rec') };
    default: throw new HttpError(400, `Unknown run type. Use one of: ${RUN_TYPES.join(', ')}.`);
  }
}

/** Runs and stores the result with the versions it used. */
export async function runAndSave(db: Db, firmId: string, key: string, req: RunRequest, actor: string, save = true) {
  const { ws, recordVersions, firmDataVersions, ladder } = await workspaceFor(db, firmId);
  const result = execute(ws, key, req, { ladder });
  const used = Object.fromEntries(Object.entries(recordVersions).filter(([k]) => k.endsWith(`:${key}`) || ((ws.clients[k.split(':')[1]]?.links || []).some(l => l.to === key))));
  const inputs = { type: req.type, settings: req.settings || {}, overrides: req.overrides ?? null, montecarlo: req.montecarlo, ladder: req.ladder, stress: req.stress, portfolio: req.portfolio, cash: req.cash, year: req.year, records: used, firmData: firmDataVersions };
  const meta = save ? await saveRun(db, firmId, key, req.type, inputs, result, ENGINE_VERSION, actor) : { id: null, created_at: new Date().toISOString() };
  return { ...meta, client: key, type: req.type, engine_version: ENGINE_VERSION, inputs, result, label: 'Prototype, not for client use.' };
}
