# Hindsight benchmark notes

Measured locally on 8 December 2026 with Node.js 22.13.1 and highs-js 1.16.0 (WebAssembly). Run `node tools/benchmark-hindsight.mjs` after `npm ci` to reproduce.

Synthetic hourly demand and solar repeat daily, with 25 kWh / 5 kW Leaf and 50 kWh / 6 kW Tesla, lossless storage, 50% starting/ending usable SoC, solar curtailment and positive tariffs. Four independently solved installation scenarios: no assets, solar, solar + Leaf, solar + Leaf + Tesla.

| Days | Hours | Total model/solve time | Scenario times (ms) |
| --- | --- | --- | --- |
| 30 | 720 | 1.44 s | 240 / 119 / 437 / 480 |
| 90 | 2160 | 2.74 s | 126 / 160 / 849 / 1440 |
| 365 | 8760 | 16.38 s | 327 / 425 / 3199 / 12043 |

These are illustrative measured results, not guaranteed timing. They exclude HA history requests, browser worker startup and first Wasm decompression. Mobile hardware, real tariff structure, crossed import/export prices, non-unit efficiency and additional assets can be considerably slower. Runs enforce per-scenario time limits and offer worker termination through Cancel. Non-optimal results are never presented as savings.
