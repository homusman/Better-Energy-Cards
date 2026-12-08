# v0.4.1 — Observed-envelope rollback

- Full-system cost is now the recorded grid cost, matching the other methods on the same covered hours. Every counterfactual shares the actual bill adjustment for gross/sub-hour timing differences.
- Reduced installations can only clip/redistribute observed aggregate battery charging and discharging in each hour, within retained battery capacity/power/efficiency limits. No unrestricted new arbitrage.
- Physical inputs use measured power history from Energy settings, including batteries whose energy counters are stuck at zero.
- Measured start/end SoC replaces the constant boundary setting; no daily resets or energy transferred across missing-data gaps.
- Adds valid-chunk/strict coverage, excluded-hour reasons, assumed-zero commissioning support and cost/flow reconciliation. Negative increments remain visible if a smaller optimised system beats recorded dispatch.
- Keeps explicit Run/Cancel and local bundled solver; no production writes, HA configuration migration or external service.

Update through HACS and reload the frontend. The third attribution selection and battery limits persist; the old constant SoC setting is ignored. Required: Energy-configured measured power and raw SoC history. An as-of SoC measurement within one hour is required at each covered hourly boundary. Purged/unknown history is excluded, not invented. Incompatible measured power/SoC and capacity/efficiency may make a rollback infeasible. Hourly means miss within-hour cycling. Check coverage when comparing methods.

# Better Energy Cards 0.4.0 - explicit hindsight re-optimisation

A third attribution option now independently optimises every installation scenario using actual hourly solar, inferred household demand and tariffs. Remaining batteries can reschedule and replace work previously performed by a removed battery. Optimised subset and full-system costs are compared on the same hindsight basis.

- Explicit **Run / Cancel**, background browser worker, per-scenario time limit, elapsed time and bounded in-memory result caching. Never runs automatically on hover/page load.
- Usable capacity seeded from Energy settings, editable charge/discharge limits, round-trip efficiency and matching starting/ending usable SoC. Stored energy continues across days; terminal energy is not free.
- Historical tariffs required in both directions, with optional explicit fallbacks. Missing internal hours stop the analysis; energy zero assumptions and tariff fallbacks are counted.
- Hourly energy balance, power/energy bounds, storage dynamics and terminal conditions are independently verified. Only optimal results are shown. Crossed tariffs and non-unit efficiency use integer mode restrictions to prevent artificial simultaneous-flow profits.
- Self-contained HiGHS/Wasm bundled in the HACS resource, with no CDN or external solver service. No HA services, actuators or Recorder writes. Browser needs Web Workers, Wasm and gzip decompression support.

The default is recorded marginal replay; hindsight is opt-in. Its default 100% efficiency is optimistic. Results are perfect-knowledge opportunities, not realised savings or a forecast. The model omits degradation, cycle cost, demand charges and shared/site/grid limits; it needs consistent AC energy counters. Capacity is current metadata, not reconstructed historical capacity. Read the in-card assumptions and README before interpreting payback.

Measured synthetic two-battery, four-scenario Node/Wasm benchmarks were about 1.4 s / 2.7 s / 16.4 s for 30 / 90 / 365 days, excluding history retrieval. Phone/browser and real-data performance can differ substantially; less-than-100% efficiency can be much slower.

Update through HACS and reload the frontend. The single bundled JS resource is now roughly 2.8 MB. Existing graph, visibility and recorded-replay controls are retained. Tests and previews use synthetic data; no live installation was changed.


