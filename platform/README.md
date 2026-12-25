# Rebuilt tool (in progress)

Prototype, not for client use. Built alongside the live tool, which stays unchanged until this version
matches it. Plan for Andy: https://claude.ai/artifact/WQjk9w2xfG44y3GrDr3mp6

## Pieces
- `engine/` calculation engine: pure functions, no screens or storage. Runs in Node and the browser.
- `parity/` proof that the engine reproduces the current tool. `capture.cjs` runs the current standalone
  build in a headless browser and saves full year-by-year results for every reference client
  (Larkspur, Caldwell, the 11 public-filing TEST organizations) and scenario to `parity/fixtures/`.
- `api/` database, API and connectors (below). `web/` (screens) comes next.

## API (`api/`)
- **Storage** (`db.ts`, `schema.sql`): one interface, two adapters. Built-in SQLite for development, tests
  and a single-firm copy; Postgres (`DATABASE_URL=postgres://…`) for the hosted site. Every firm-owned row
  carries `firm_id`, and every query in `store.ts` filters on the caller's firm, so the same code serves a
  copy per firm or one multi-firm site.
- **Records**: clients and their portfolio proposals/holdings are versioned; every save keeps the old
  version, and `If-Match: <version>` stops two people overwriting each other.
- **Firm data** (`firmdata.ts`): CMA sets, primary set (pension/VEBA/insurance), proposal blends and
  stress defaults, fallback portfolios, market rates. Uploaded as drafts, checked (shape, symmetric and
  positive semi-definite correlations, weights), approved by an admin (by a second person when the firm's
  `twoPersonApproval` setting is on, the default). Runs use the newest approved version.
- **Runs** (`runs.ts`): forecast, headline tests, Monte Carlo, pension, VEBA, insurance, ladder, liquidity tiers, all pools together, monthly cash. Each saved run
  records the client/proposal versions and firm-data versions it used, and the engine version.
- **Sign-in** (`auth.ts`): people sign in with email + password (scrypt hashes, 12-hour sessions,
  HttpOnly cookie or Bearer token, lock-out after 5 failures for 15 minutes); roles admin / analyst /
  viewer. Systems use keys (`iak_…`, shown once, stored hashed, analyst or viewer only, revocable).
  Firm single sign-on can be added in `auth.ts` later.
- **Connectors** (`connectors/`): `client-json`, `financials-csv` (years across, lines down; accounting
  negatives), `holdings-csv`, `cma-csv` (classes + optional correlation matrix, makes a draft),
  `firm-data-json`. `?dry=true` checks without saving; files with errors save nothing. A live feed is a
  new connector with the same output.
- **Audit log** of sign-ins, saves, approvals, keys and imports, readable by the firm's admins.
- **API description**: `GET /v1/openapi.json` (OpenAPI 3.1). Engine figures that are infinite (e.g. debt
  coverage with no debt) are sent as the string `"Infinity"`.

## Commands
    npm install                                # only the Postgres driver
    npm test                                   # engine + API tests (Node 22.18+), in-memory SQLite
    TEST_POSTGRES=postgres://user@host/postgres npm run test:api   # same API tests on a fresh Postgres database
    ADMIN_PASSWORD=… npm run firm:create -- <slug> "<Firm name>" <admin email>
    npm start                                  # API on :8080 (DATABASE_URL, PORT, ALLOW_ORIGINS, TRUST_PROXY=1 behind Render)
    node parity/capture.cjs <standalone.html> ../testorgs parity/fixtures   # refresh fixtures from a new build

When the live tool's math changes on purpose, refresh the fixtures and port the change; the tests show
exactly which figures moved.

## Status
| Engine area | Status |
|---|---|
| Financial forecast (operations, portfolio roll-forward, cash policy, pools, debt, foundation payout, for-profit tax, balance sheet, scenario shocks) | Ported; ties exactly on 94 client x scenario cases |
| Portfolio statistics (CMA sets, correlations, holdings roll-up, blends, fees, yield, one-year stress) | Ported; ties on 24 proposal variants |
| Monte Carlo, historical-factor stress | Ported; tie exactly |
| Headline tests (all 22 incl. pool stress, pension and VEBA; ratio library; policy limits) and ranking | Lifted; tie on 94 cases |
| Pension and VEBA reviews, contributions into the forecast | Lifted; tie on 6 plans + the golden pension example |
| Insurance company and captive review | Lifted; tie on 4 records incl. the golden captive example |
| Whole client end to end (`client.ts`: portfolios, pool mixes, pension, linked organizations, forecast) | Ties on 94 cases from saved records alone |
| API: every reference scenario run over HTTP from uploaded records and approved firm data | Ties on 94 cases + headline ranking, pension, VEBA, insurance; same tests pass on SQLite and Postgres |
| Liquidity tiers and all pools together in one bad year (`liquidity.ts`) | Ported; tie on 13 clients x 4 stresses x current/recommended + variants |
| Liquidity ladder (`ladder.ts`, new; Andy approved 7 Dec 2026): four rungs (operating, operating reserve, strategic reserve, long-term), per-rung target basis (policy days/months/dollars, stress-sized, or larger), per-rung mix pick (time to cash, worst one-year loss, horizon), return now vs recommended, stress walk with tapping order and refill rules, cost of over-holding | New; defaults reproduce the current tool's liquidity targets on every client and stress; rule values and candidate mixes are firm data (`ladder_rules`) |
| Monthly cash (`monthly.ts`, new; Andy asked 24 Dec 2026): each forecast year over its twelve fiscal months from the client's own timing (`cash` on the client record), low month against the floor, under a stress, actuals over plan, restricted cash kept apart; the low month feeds the ladder's operating target | New; adds back to the yearly forecast on every client, scenario, portfolio and year; ready-made patterns are illustrative. Screen comes with `web/` |
| Holdings mix view, look-through, frontier library, quick review, firm fee schedule | To do |

## How the math is carried over
Forecast, portfolio statistics, Monte Carlo and stress tests are rewritten by hand as readable functions.
Larger libraries (headline tests and the bank-style ratio library so far) are lifted verbatim from the
current build by `tools/lift.js` into `*.lifted.ts` factories, with page globals replaced by explicit
inputs, so they tie exactly from day one; each is then rewritten readably under the same parity tests.
`BUILD=<standalone.html> node tools/lift.js <root> <exclude> <out.ts> <env> <exports> <header>`.
