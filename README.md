# Better Energy Cards

Two Home Assistant dashboard cards sharing one HACS download: **live power flow** and **stacked power history**. Solar, grid, batteries, energy totals and battery SoC come from your existing Energy dashboard settings. No HAEO, brand-specific integration, extra helper or hard-coded entity IDs are required by the cards.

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

## Power graph

Every source keeps its own layer. Above zero: solar, battery discharge, grid import. Below zero: grid export, battery charge. The dashed home line is the signed sum of all sources. Hover for numerical power values; drag across the plot for estimated kWh over the selected period. Click outside the plot to clear that selection.

```yaml
type: custom:energy-power-graph-card
title: Power
hours: 24
refresh_minutes: 2
show_home: true
```

| Option | Default | Meaning |
| --- | --- | --- |
| `title` | None | Optional card title |
| `hours` | 24 | History window, 1–744 hours (31 days) |
| `refresh_minutes` | 2 | Data reload interval, 0.25–1440 minutes |
| `show_home` | true | Show calculated home-load line |
| `invert_grid` | false | Flip grid power direction |
| `invert_battery` | false | Flip battery power direction |

The graph requests five-minute mean statistics up to 48 hours and hourly means for longer windows. It falls back to raw history where no statistics exist; raw-history fallback is limited to the latest 48 hours to bound query size. Raw readings are resampled, and a selected energy range integrates the resulting sampled power. This is an estimate, not a billing meter. Missing readings remain gaps and the selection panel reports incomplete coverage. Recorder retention and correctly configured power statistics determine how far back data is available.

The cards refresh while attached to a dashboard. Polling and graph document listeners are cleaned up when removed, including page switches. They also re-read on relevant Home Assistant state updates, subject to refresh settings.

## Troubleshooting

- **No sources / no power sensors:** finish the Energy configuration, including power fields. Energy-only kWh counters cannot provide instantaneous W.
- **Unknown SoC:** select the SoC entity on the battery in Energy. The card does not maintain a separate SoC mapping.
- **Wrong direction:** verify Energy's power sign first, then use one card inversion if needed.
- **Empty graph:** enable Recorder for the selected power sensors and allow statistics/history to accumulate. A power sensor normally needs `device_class: power` and `state_class: measurement` for mean statistics.
- **Unexpected home load:** ensure all relevant sources are included and their signs and measurement boundaries are compatible.
- **Slow history:** shorten `hours` or use statistics-capable sensors. Do not make refresh intervals unnecessarily short.
- **Old card after updating:** remove duplicate `/local/` resources and perform a full frontend reload.

## Manual installation and rollback

Download `better-energy-cards.js` from a release, place it in `/config/www/`, and add `/local/better-energy-cards.js?v=0.1.0` as a JavaScript module resource. Use either manual installation or HACS, not both. Release assets include a SHA-256 checksum.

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
