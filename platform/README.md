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
| Monte Carlo, stress tests, headline tests, pension, insurance/captive, holdings mix, frontier | To do |
