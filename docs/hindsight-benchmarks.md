# Observed-envelope rollback benchmark

Run `node tools/benchmark-hindsight.mjs` after `npm ci` to reproduce. The synthetic input has hourly demand and solar, 25 kWh / 5 kW and 50 kWh / 6 kW batteries, lossless storage and observed aggregate charge/discharge of 2 kW during five midday/evening hours respectively. Measured endpoint SoCs are 50%. Three reduced installation scenarios are solved; the full scenario is a recorded reference, not a new optimisation.

Timing excludes HA history requests, browser worker startup and initial Wasm decompression. Mobile hardware, crossed tariffs, non-unit efficiency and additional assets can be slower. Each scenario has a time limit; Cancel terminates the worker. Infeasible or non-optimal results are not presented as savings. Earlier timings for the unrestricted hindsight model do not describe this new model.

Measured locally 8 December 2026 with Node 22.13.1 and HiGHS 1.16.0 Wasm:

| Days | Hours | Model/solve time | Scenario times (ms, last is recorded) |
| --- | --- | --- | --- |
| 30 | 720 | 0.24 s | 59 / 35 / 84 / 0 |
| 90 | 2160 | 0.38 s | 46 / 68 / 187 / 0 |
| 365 | 8760 | 1.71 s | 157 / 150 / 1208 / 0 |

These are illustrative timings for this synthetic lossless input, not browser/phone performance guarantees.
