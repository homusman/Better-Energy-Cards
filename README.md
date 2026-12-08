# Better Energy Cards

Two Home Assistant dashboard cards sharing one HACS download: **live power flow** and **power and energy history**. Solar, grid, batteries, energy totals and battery SoC come from your existing Energy dashboard settings. No HAEO, brand-specific integration, extra helper or hard-coded entity IDs are required by the cards.

[Releases](https://github.com/homusman/Better-Energy-Cards/releases) · [Report a problem](https://github.com/homusman/Better-Energy-Cards/issues)

![Synthetic browser preview of the power-flow and power-history cards](docs/preview-light.png)

[Dark-theme preview](docs/preview-dark.png)

These isolated browser previews use synthetic data and test stand-ins for Home Assistant's shell components; they are not screenshots of a live GoodWe installation.

## Install with HACS

1. In HACS, open **Custom repositories**.
2. Add `https://github.com/homusman/Better-Energy-Cards` with category **Dashboard** (called **Lovelace** in some HACS versions). This is not a backend integration.
3. Find **Better Energy Cards**, download the latest release and reload the browser/app frontend. Normally no Home Assistant Core restart is needed.
4. Edit a dashboard → Add card → select **Better Energy: Power Flow** or **Better Energy: Power Graph**. Both have a visual configuration editor.

HACS manages one resource, `better-energy-cards.js`, containing both cards. If a card is not found, check **Settings → Dashboards → Resources** (enable Advanced mode if hidden): the installed HACS resource must be present once as a **JavaScript module**. For YAML-managed resources, use the installed resource URL shown by HACS.

### Migrate from the manually installed cards

Remove the old `/local/energy-power-flow-card.js` and `/local/energy-power-graph-card.js` entries from Dashboard Resources before loading the HACS resource. Keep a copy of the old files if you want a backup. Do not load both old and new resources together: browsers keep the first registered custom element until a full reload.

Existing YAML continues to work because these types are unchanged:

```yaml
type: custom:energy-power-flow-card
```

```yaml
type: custom:energy-power-graph-card
hours: 24
```

After switching resources, fully reload the dashboard/browser. A duplicate resource can make an old version appear to survive an update. Installing the package does not edit existing dashboards or the Energy configuration.

## Configure sources once in Energy

Open **Settings → Dashboards → Energy** and configure:

- Solar production energy and its live power sensor.
- Grid import/export energy and live net power, or separate import/export power sensors.
- Each battery's charge/discharge energy and live net power, or separate directional power sensors.
- The battery SoC sensor in that battery's Energy configuration, if you want its badge.

The cards support multiple solar sources, batteries and grids. They read the Energy source names, power inputs, inversion settings, energy statistics and battery `stat_soc` selection. They do not create or change these settings. Gas/water/device-only sources are not plotted. All sources should use a consistent measurement boundary; mixing DC PV power with AC battery/grid measurements can make calculated home load approximate.

### GoodWe with a 42 kWh battery

Use the GoodWe integration you already trust to provide the sensors, then select those sensors in Energy. **No 42 kWh setting is needed in either card**: power and recorded energy come from those sensors, and SoC comes from the selected battery SoC sensor. Entity IDs vary by GoodWe integration and inverter model, so this package deliberately ships without a guessed GoodWe mapping.

Check directions against the inverter's own readings: grid is positive for import, battery is positive for discharge, and solar is positive for production. Configure inversion in Energy where possible; the card's `invert_grid`/`invert_battery` options are additional flips, so do not invert twice. If Energy has no explicit power input, a legacy fallback works only when exactly one power entity exists on that device; ambiguous devices need explicit power inputs rather than an arbitrary guess.

The automated GoodWe example is synthetic. No claim of hardware testing on a particular GoodWe inverter is made. The underlying inverter integration, networking and Recorder must work independently.

## Power flow

Animated live power lines, per-source bubbles, SoC badges, calculated home load and optional daily/lifetime energy totals. Source names and labels are escaped before rendering. Missing power is shown as unavailable rather than invented zero; calculated home power is unavailable if a required source is unavailable.

```yaml
type: custom:energy-power-flow-card
title: Power flow
min_power: 10
show_energy: true
energy_mode: today
soc_decimals: 0
```

| Option | Default | Meaning |
| --- | --- | --- |
| `title` | None | Optional card title |
| `min_power` | 10 | Watts below which a line is idle; 0–1,000,000 |
| `show_energy` | true | Show recorded energy under bubbles |
| `energy_mode` | today | `today` since HA local midnight, or `lifetime` meter totals |
| `refresh_minutes` | 5 | Re-read Energy preferences; 0.25–1440 minutes |
| `energy_refresh_minutes` | 5 | Refresh daily energy statistics; 0.25–1440 minutes |
| `soc_decimals` | 0 | SoC precision, 0–2 decimal places |
| `invert_grid` | false | Flip all grid power values after Energy's inversion |
| `invert_battery` | false | Flip all battery power values after Energy's inversion |
| `debug` | false | Show source/version diagnostics |

An optional free-window comparison reports grid import outside a local time window; there is no assumed tariff window. Configure it in YAML:

```yaml
free_window:
  start: "12:00"
  end: "15:00"
  label: Outside free
```

Windows may cross midnight. Daily totals use Recorder energy changes, so they may lag live power. Lifetime values are the selected meters' totals; they are not reset by this card. The daily boundary follows Home Assistant's timezone, including daylight-saving changes.

## Power and energy graph

One card now shows power traces for short ranges and energy bars for longer ranges, selected with **Home Assistant's native Energy date picker**: day, week, month, year and custom date ranges. The picker uses HA's own translations, presets and date navigation; its comparison feature is disabled because this card does not plot a previous period. Calendar boundaries follow HA's configured timezone, including daylight saving. Alongside the native picker, **Range → Last N hours** and the Hours field provide a rolling 1–744-hour range refreshed with the graph. Switch back to Calendar to restore the selected calendar dates. **Now** always resets to the current local day in Power view, clearing bucket overrides; the native picker's Now action has the same behaviour.

```yaml
type: custom:energy-power-graph-card
title: Power and energy
date_picker: true
render_mode: auto
show_home: true
```

**Auto:** ranges up to two days show sampled power traces; longer ranges up to 62 days show daily energy bars; longer ranges show monthly bars. The **View** control also allows Power or Energy explicitly. **Energy buckets** selects Auto, Hourly, Daily, Weekly or Monthly independently of the calendar range; selecting a bucket switches to Energy view. Weekly buckets start on Monday and clip to the selected range, so the first/last week can be partial. Weekly bars sum daily energy-counter changes. More than 2,000 buckets requires a coarser selection. Energy on a short range uses hourly bars. Power views are limited to 62 days to bound requests. Today and other incomplete periods include empty future space; unrecorded data is not filled with invented energy.

### Series visibility and savings

Tick or untick legend checkboxes to show or hide individual power sources, energy directions, Home and battery SoC. Controls are grouped by Solar, Battery, Grid, Home and Battery SoC, with a select/deselect-all checkbox on the left and individual items on the right. Battery expands into Discharge and Charge groups, each with its own select/deselect-all checkbox and device list. This direction control also masks the corresponding signed power samples in Power view. A mixed group shows a partial check. Hidden layers are removed from stacking, axes and cursor values; Home is still calculated from **all** configured sources. Visibility is remembered in this browser across page changes, independently for Power and Energy. It does not change Recorder, household accounting or financial comparisons. Cards with identical titles/date groups share preferences; use a distinct `visibility_key` in YAML for independent controls. Clearing browser storage resets these choices.

Energy view adds **Estimated savings - hourly replay**, with values for the selected range and the hovered energy bucket. Hover places Energy and Savings in adjacent columns, rather than one long list. Move into the panel to scroll or focus it; Escape dismisses it. The card reads grid cost and export-compensation statistics selected in Energy settings, including HA-generated cost sensors found through `energy/info`. Recorded cost divided by energy gives the traded direction's hourly average tariff. When a direction has no trades, the card tries historical mean statistics (or time-weighted raw Recorder history) from its configured price entity, then the **currently configured fixed price**, if any. Fixed-price fallback is flagged; changing that fixed setting changes estimates for hours without a recorded traded rate. Live sensor prices are never applied to the past. Negative tariffs and costs remain negative.

There are two attribution views:

- **Marginal: remove each asset** (default). Compare the full system with the same system minus one solar source or battery, holding every other asset's recorded energy unchanged. This estimates Tesla's contribution alongside Leaf, or new Solis PV alongside existing solar and batteries. Individual marginal values **do not add up** to the combined saving.
- **Installation order: add each asset**. Use the arrows to choose the order. Starting from no solar/batteries at the same inferred household load, each step adds one asset's recorded behaviour. Incremental savings **sum to the combined saving**. For solar-before-storage attribution, put all solar sources before the batteries. Different orders legitimately allocate shared benefits differently.

Each battery is one asset combining both charge and discharge energy. Charging is not counted as free energy; its grid/export opportunity cost enters the comparison. Solar sources remain separate. Positive values mean avoided grid cost or extra earnings; negative values mean extra cost. The separate **Combined saving vs no solar/batteries** is a portfolio comparison, not a sum of marginal values. **Grid energy cost** excludes standing charges and is recorded cost/compensation where available, otherwise energy valued at the historical/configured tariff above.

**Optional solar curtailment** is off by default. Enable **Allow solar curtailment to avoid negative-price exports** in the savings panel to evaluate a hypothetical controller that curtails available solar surplus instead of paying to export it. It is applied independently in every comparison coalition (including the full system); only solar present in that scenario can be curtailed. It cannot erase battery-only exports, and it does not clamp individual savings to zero. Installation-order contributions still telescope to their own combined scenario saving. The recorded grid bill stays unchanged; curtailment-mode savings compare the independently modeled scenarios, not the actually incurred bill. This setting and order are stored in the browser.

A charging battery can have positive *immediate* value with a zero import tariff: for example, absorbing 1 kWh that would otherwise be exported at -0.05/kWh avoids a 0.05 cost. In solar-first attribution, the solar step can therefore be negative while each following battery step is positive. Enabling the curtailment assumption removes that avoidable negative-export cost from each affected scenario, reducing the associated battery credit too. The calculation gives stored energy no future credit; its later discharge is valued in the later interval. Hover displays the effective import/export tariff ranges used for the covered hours to help distinguish wholesale rates from the final Energy-configured tariffs.

Comparisons retain the tariffs and inferred household load of the **selected dates**, not a hypothetical fixed-rate plan or the conditions when a device was originally installed. Household demand, tariffs, capacity, asset mix and operating strategy can change over time. Recent marginal benefit is not historical lifetime payback; early solar savings may have been very different, and unrecorded earlier periods cannot be reconstructed. A no-solar fixed-plan comparison would answer a broader hardware-plus-tariff question. Different scenario tariffs can mathematically telescope too, but attribution then includes the tariff switch; it should be an explicitly separate comparison, not silently folded into a device's contribution.

The replay uses completed **hourly** energy-counter changes. Let `g = import - export`, and each asset's net injection be `a` (solar production, or battery discharge minus charge). Its marginal contribution is `bill(g + a) - bill(g)`, where `bill(x) = x * import_price` for import and `x * export_price` for export. Combined saving is `bill(g + sum(a)) - bill(g)`. In recorded-dispatch mode, counterfactual bills are the observed energy bill plus this modeled difference, preserving observed gross import/export costs rather than claiming that hourly netting reproduces the actual bill. With hypothetical curtailment enabled, each scenario is modeled independently instead; the displayed recorded bill is informational and is not the full-system curtailment bill.

This is a historical **fixed-dispatch counterfactual**, not a model of what the remaining batteries would really have done. It does not re-optimise, enforce their alternative SoC/power constraints, value opening/closing stored energy, or include degradation and financing. Hourly netting and average tariffs miss within-hour flow/price correlations. An asset can therefore have a different true incremental benefit. Compare representative periods with similar opening and closing battery energy, not just an isolated discharge leg. Exact marginal ROI requires dispatch simulation under each alternative installation.

Optional **Installed cost** per asset shows simple payback at the selected period's average estimated saving, after at least 24 covered hours and only if saving is positive. This is an extrapolation, **not a forecast, lifetime saving or amount already paid off**. Costs, order and method are stored only in this browser. No investment figure is assumed.

Incomplete hours, missing asset/grid counters, inconsistent negative inferred household load, and unknown tariffs needed by a comparison are excluded. Coverage and reasons are shown; incomplete totals are labelled **Known subtotal only**. The graph's **same assumed-zero policy is used for savings**: missing energy before the first recorded data, and proven prolonged gaps meeting the configured threshold, can be zero. Recorded energy is preserved, and unknown/short gaps still exclude the hour. Covered hours and statistic IDs that used assumptions are flagged. This permits savings calculations before a newly monitored Solis solar array came online. Missing costs or tariff rates are never filled with invented prices. All assets use common coverage so the totals remain comparable. A tariff missing only for an untraded direction may still prevent a counterfactual requiring that direction. Configure Recorder/statistics for the Energy price entities if necessary. Savings currently supports one grid connection with one import and at most one export tariff, ranges up to 367 days, and requires hourly history; older monthly-only energy can still plot without savings. Raw price-history fallback is bounded to the last 31 days of the selected range; longer-term price coverage requires mean statistics. Unknown spans are not forward-filled through unavailable readings.

Set `show_savings: false` in YAML or the visual editor to disable the extra read-only requests. No HA service calls, cost sensors or Recorder data are created or modified. HA data interfaces: [Energy configuration and generated cost mapping](https://github.com/home-assistant/frontend/blob/dev/src/data/energy.ts).

### Hindsight re-optimisation (explicit third option)

Choose **Attribution → Hindsight: re-optimised installation order** in Energy view. This solves a different question from recorded-flow replay: how cheaply each hypothetical installation could have supplied the same inferred household demand with **perfect knowledge of actual hourly solar and tariffs**. Every step, including the full installation, is independently re-optimised, assuming its included hardware is available throughout the selected period (not reconstructing commissioning dates). Leaf can charge differently and take over Tesla's work when Tesla is absent. Use the installation-order arrows to choose which addition each incremental value describes.

1. Confirm each battery's **usable capacity**, seeded from Energy's capacity or capacity-entity setting when available. Current capacity is a snapshot, not a historical degradation record. Enter an override if needed.
2. Supply **charge and discharge power limits in kW**; Energy does not provide reliable universal limits. Do not infer maximum power from historical means.
3. Choose round-trip efficiency (default **100%**, an optimistic lossless assumption). Below 100%, the model splits losses symmetrically between charging and discharging. Historical losses are not automatically transferable to a different dispatch. Energy counters must use a consistent AC measurement boundary; DC energy mixed with AC grid/solar will corrupt inferred household demand.
4. Choose the starting/ending usable SoC fraction (default **50%**). Every included battery starts and finishes at that fraction, with stored energy carried continuously across days. There are no daily resets and no free initial/terminal energy.
5. Optionally provide fallback import/export tariffs in currency/kWh for hours whose historical rates are missing. Energy-configured fixed tariff assumptions also count as fallbacks. Leave blank to require historical rates.
6. Press **Run hindsight optimisation**. Nothing solves automatically on page load, hover or normal refresh. **Cancel** terminates the worker, even during a synchronous solve. The UI shows scenario progress and elapsed time. Inputs, order and history changes invalidate results; legend visibility and installed cost do not. Identical completed runs are reused from a bounded, three-entry in-memory browser cache. A page reload clears this cache; settings remain in local browser storage.

The HiGHS 1.16.0 solver and Wasm binary are embedded in the same HACS JS resource (roughly 2.8 MB), with no CDN or external solver requests. Decompression and solving occur in a dedicated Web Worker in your browser/phone; HA only supplies recorded data. Modern browser support for Web Workers, Wasm and gzip `DecompressionStream` is required. If browser policy blocks a blob worker, the card reports an error and ordinary plots/replay remain available. The solver license is included in the resource and [third-party notices](THIRD_PARTY_NOTICES.md).

The optimisation links every complete hour over the selected range (up to 8,808 hours / about one year), using per-battery stored energy, capacity, power limits and efficiency. Solar curtailment, when enabled, is an economic decision in every scenario; this can also curtail solar during negative import tariffs. Otherwise recorded PV generation must be used/exported. Grid direction constraints prevent false same-hour import/export arbitrage when rates cross. Non-unit efficiency uses binary charge/discharge mode constraints to prevent artificial loss-cycling and can be much slower. Lossless ties are reduced to equivalent net flows. Only **optimal** solver results passing independent grid balance, storage bounds, dynamics and terminal-energy checks are shown; timeout or infeasibility does not become a savings figure. The per-scenario time limit defaults to 20 seconds and is adjustable to 120; there is also an overall worker watchdog capped at ten minutes.

Unrecorded internal hours are not skipped or stitched together: they stop the run, because stored energy across a gap is unknown. Existing assumed-zero rules still apply to energy and are counted. Partial first/last hours are excluded. Both import and export tariffs must be known or explicitly supplied throughout, since re-optimisation may trade in a direction unused by the real system. Monthly-only energy can plot but cannot support this model.

Outputs show optimised full-system cost and incremental **hindsight opportunity savings**, both for the whole range and the hovered bucket. Contributions telescope across the chosen installation order. A single hour/day can have a negative battery contribution while charging for later: costs are attributed when they occur. The reported result is not actual achieved savings, a forecast, historical lifetime payback or a guarantee that HAEO could achieve it. There are no forecast errors in this model. It omits cycle wear, demand/standing charges, financing, degradation, inverter standby losses, shared inverter/site/grid connection limits, and other dispatch restrictions. Optional simple payback uses these estimated contributions and should be read accordingly.

A reproducible [benchmark](tools/benchmark-hindsight.mjs) using two lossless batteries, one solar source and four installation scenarios took approximately **1.4 s / 2.7 s / 16.4 s** for 30 / 90 / 365 days on the development machine under Node 22 + the same Wasm solver. This includes model building/solving, excludes HA history retrieval and first browser loading, and is **not** a phone/browser speed guarantee. See [benchmark notes](docs/hindsight-benchmarks.md).

### Energy accounting

Energy bars are grouped **side by side within each time bucket**, with a stable slot per class. Sources of the same class stack within their bar: all solar production, all battery discharges, all battery charges, grid imports, grid exports and household consumption. Opposite directions remain separate. All bars show absolute energy magnitudes above zero; labels and colours identify import/export and charge/discharge. Hover shows each class total followed by individual source contributions. A missing source marks its class total unavailable and shows the known subtotal; it is not silently treated as zero. Missing or zero classes leave an empty slot; the power view retains its stacked traces. For dense ranges, choose larger energy buckets.

Energy bars read **changes in the Energy dashboard's energy counters**, requested in kWh. They do not integrate net mean power, or estimate solar-to-house/grid-to-battery allocations. Each configured solar source, grid and battery remains separate:

Separate bars show full solar production, grid import, grid export, household consumption, and each battery's charge and discharge. Signed values are retained internally for household balance calculations.

A bucket can contain both import and export, or both battery charge and discharge. Both remain visible. **Home (balance)** is the residual of the configured connections and therefore includes losses and measurement differences; when an explicit home energy source exists, its measured consumption is used instead. Consistent electrical measurement boundaries are essential. These bars describe energy movements, not a sum of distinct household consumption categories; do not add every series together as total consumption.

Before each selected statistic's first retained hourly energy statistic, missing complete buckets are assumed zero. In addition, **gaps lasting at least 24 hours are assumed zero by default**, even if earlier records exist. This covers a source briefly polled during setup, disabled for weeks and later enabled again. Actual recorded values, including genuine zeros and old setup readings, are preserved. Short gaps remain unavailable and make calculated home energy incomplete.

Set `assume_zero_gap_hours` in YAML or the visual editor to change the duration; `0` disables the long-gap rule while retaining pre-first-record assumptions. This is an explicit display policy, not proof that equipment was removed. If a real failure lasts longer than the threshold while energy is still flowing, the resulting home total will be understated. No missing production is reconstructed and Recorder data is unchanged.

The lookup uses the **energy statistic selected in HA Energy settings**, not the associated power sensor. Context before/after the selected range detects prolonged gaps even when viewing a few hours within one. Long ranges use daily availability intervals conservatively rather than fetching years of hourly rows. A source with no known records, or a failed lookup, is not blindly treated as zero. Recorded availability is not the same as physical operation or live sensor status.

Hover values and affected Home (balance) totals identify assumed-zero inputs, with a visible note under the graph. **Energy data diagnostics** lists each selected energy statistic ID, its first record, gap policy, long-gap count and number of buckets using assumptions. **Refresh data checks** reruns the lookups. This also displays the card version.

Negative counter corrections are omitted rather than shown as reverse energy. Partial recorded periods can contain incomplete totals. No helper entities, additional Recorder storage or inverter changes are required. Installing the card does not recover missing historical measurements.

### Power traces and existing configurations

Power uses five-minute mean statistics for ranges up to 48 hours and hourly means for longer ranges. It falls back to recorded raw power history when a sensor has no statistics. Selected ranges use explicit start and end bounds. Recorder retention determines how far raw history is available. Missing readings remain gaps. Drag over a power trace for estimated energy and a coverage warning; these estimates differ from the recorded energy-counter bars and are not billing measurements.

Battery SoC history is read automatically from each battery's `stat_soc` entity in Energy settings and drawn as dashed lines against a fixed right-hand **0-100%** scale. Legend and cursor values identify each battery. Missing readings remain gaps without affecting power calculations. Set `show_soc: false` to hide these lines. SoC sensors need Recorder history or mean statistics.

Existing YAML containing `hours` retains its rolling window unless `date_picker: true` is added. To upgrade an existing graph to the calendar view, enable **Use Home Assistant date picker** in the editor, or add `date_picker: true`. The `hours` setting is then ignored. Without an explicit `hours` setting, new cards enable the native picker by default.

| Option | Default | Meaning |
| --- | --- | --- |
| `title` | None | Optional card title |
| `date_picker` | true for new cards | Show the native picker; existing explicit `hours` configurations default to false |
| `collection_key` | `energy_better_graph` | Shared date selection group; must start with `energy_`. Give graphs different keys for independent ranges. Use the same key as stock Energy cards to synchronize them. |
| `assume_zero_gap_hours` | 24 | Assume zero for missing energy-statistic intervals at least this long; 0 disables this long-gap rule |
| `energy_bucket` | `auto` | Initial energy aggregation: auto, hour, day, week or month |
| `range_mode` | calendar with picker; rolling otherwise | Initial calendar or rolling range |
| `last_hours` | 24, or existing hours | Initial Last N hours value, 1–744 |
| `render_mode` | `auto` | Initial Auto, Power or Energy view; the View control can change this while open |
| `hours` | 24 | Rolling range, 1–744 hours, when the picker is disabled |
| `refresh_minutes` | 2 | Data reload interval, 0.25–1440 minutes |
| `show_home` | true | Home-load line in power mode; household consumption in energy mode |
| `show_savings` | true | Estimated financial comparisons in Energy view; disable to skip cost/history requests |
| `visibility_key` | None | Optional separate browser preference identity for otherwise identical graphs |
| `show_soc` | true | Battery SoC history from Energy settings on a separate 0-100% axis in Power view |
| `invert_grid` / `invert_battery` | false | Flip power directions only; energy counters keep their configured charge/discharge/import/export meanings |

The native picker requires the HA frontend card helpers and shared Energy collection. It is implemented against the frontend shipped with Core 2026.10.4. These are frontend interfaces that can change; if the picker cannot load, the card reports an error rather than inventing a date range. The card does not change the stock Energy chart. No live installation has been modified or tested automatically.

The cards refresh while attached to a dashboard. Timers and collection subscriptions are removed on page changes, and stale responses cannot replace a newly selected range.

## Troubleshooting

- **No sources / no power sensors:** finish the Energy configuration, including power fields. Energy-only kWh counters cannot provide instantaneous W.
- **Unknown SoC:** select the SoC entity on the battery in Energy. The card does not maintain a separate SoC mapping.
- **Wrong direction:** verify Energy's power sign first, then use one card inversion if needed.
- **Empty graph:** enable Recorder for the selected power sensors and allow statistics/history to accumulate. A power sensor normally needs `device_class: power` and `state_class: measurement` for mean statistics.
- **Unexpected home load:** ensure all relevant sources are included and their signs and measurement boundaries are compatible.
- **Slow history:** shorten `hours` or use statistics-capable sensors. Do not make refresh intervals unnecessarily short.
- **Old card after updating:** remove duplicate `/local/` resources and perform a full frontend reload.

## Manual installation and rollback

Download `better-energy-cards.js` from a release, place it in `/config/www/`, and add `/local/better-energy-cards.js?v=0.2.4` as a JavaScript module resource. Use either manual installation or HACS, not both. Release assets include a SHA-256 checksum.

To roll back, select an earlier release in HACS and fully reload the frontend. To return to your old manual files, remove the HACS resource and restore the original resource entries, then reload. No backend entities, inverter settings, services or Recorder data are modified by installation or removal.

## Development and verification

Node.js 22.12 or newer:

```sh
npm ci
npm run check
npx playwright install --with-deps chromium
npm run test:browser
```

There are no runtime CDN downloads or external libraries to install in Home Assistant. Build dependencies are locked in `package-lock.json`; the distributed file bundles both cards and their editor. Tests cover source layouts, multiple batteries, units/signs, missing inputs, read-only API calls, timestamp formats, daylight-saving midnight, duplicate loading, page-detach cleanup and stale async results. Browser checks cover rendering, range selection, reconnecting and mobile width with synthetic data.

Pushes to the main branch run checks and HACS validation before publishing a versioned GitHub release. The release contains the JavaScript bundle, SHA-256 checksum and synthetic preview images; release tags also capture the built bundle. Documentation-only changes do not automatically create a release. Installing from a custom repository does not mean the project is listed in HACS's default catalogue.

MIT license. Based on the user's supplied manually installed Energy Power Flow and Energy Power Graph cards, including the graph's range-integration extension.
