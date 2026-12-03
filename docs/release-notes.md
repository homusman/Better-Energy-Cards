# Better Energy Cards — power and energy history

The Power Graph now includes Home Assistant's native Energy date picker for day, week, month, year and custom ranges. Auto displays short ranges as power traces, longer ranges as daily energy bars, and ranges beyond 62 days as monthly bars. A View control selects Power or Energy explicitly; short energy ranges use hourly buckets.

Energy bars display full solar production, grid import/export and every battery's charge/discharge separately, using existing Recorder energy-counter changes in kWh. Opposite directions within the same bucket are preserved. There is no inferred allocation of solar or grid energy to destinations. Household consumption is labelled Home (balance) when calculated, including losses and measurement differences. Missing statistics remain unavailable.

Existing graphs with an explicit `hours` setting retain rolling history. Enable `date_picker: true` in YAML or the visual editor to use the new picker. New graphs without explicit hours use it by default. The default collection key is `energy_better_graph`; set `collection_key` to share or separate date selections. Previous-period comparison is disabled. Power views are limited to 62 days. Energy requires energy counters selected in Energy settings; power requires power sensors.

Validation covers dual batteries, simultaneous opposite flows, missing versus zero data, old-response races, date-picker lifecycle and Sydney daylight-saving calendar boundaries. Desktop/mobile Chromium and WebKit browser checks use synthetic data and stand-ins for HA's native picker and collection; this is not live HA hardware verification. The native frontend interfaces were checked against Core 2026.10.4's bundled frontend.

Install or update through HACS, reload the frontend, then enable the date picker on existing graph cards. The release includes a bundled JavaScript file and SHA-256 checksum. No backend or inverter configuration is modified.
