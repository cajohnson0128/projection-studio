# Rebuilt tool (in progress)

Prototype, not for client use. Built alongside the live tool, which stays unchanged until this version
matches it. Plan for Andy: https://claude.ai/artifact/WQjk9w2xfG44y3GrDr3mp6

## Pieces
- `engine/` calculation engine: pure functions, no screens or storage. Runs in Node and the browser.
- `parity/` proof that the engine reproduces the current tool. `capture.cjs` runs the current standalone
  build in a headless browser and saves full year-by-year results for every reference client
  (Larkspur, Caldwell, the 11 public-filing TEST organizations) and scenario to `parity/fixtures/`.
- `api/`, `web/` come next (database, API with file-upload connectors, screens).

## Commands
    npm test                                   # engine parity tests (Node 22.18+, no packages)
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
| Liquidity tiers, all-pools-together, holdings mix view, look-through, frontier library, quick review | To do |

## How the math is carried over
Forecast, portfolio statistics, Monte Carlo and stress tests are rewritten by hand as readable functions.
Larger libraries (headline tests and the bank-style ratio library so far) are lifted verbatim from the
current build by `tools/lift.js` into `*.lifted.ts` factories, with page globals replaced by explicit
inputs, so they tie exactly from day one; each is then rewritten readably under the same parity tests.
`BUILD=<standalone.html> node tools/lift.js <root> <exclude> <out.ts> <env> <exports> <header>`.
