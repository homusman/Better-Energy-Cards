# Better Energy Cards — flexible history controls

- Choose Hourly, Daily, Weekly or Monthly energy buckets independently of the calendar range, or leave Auto enabled. Weekly bars sum daily energy-counter changes, align to Monday and preserve partial first/last weeks within the selected range. Opposite energy directions remain separate. A 2,000-bucket limit bounds rendering and queries.
- Add Range → Last N hours alongside the native HA calendar picker, with a 1–744-hour field. The window advances on refresh; Calendar restores the selected native date range.
- Now always returns to the current HA-local midnight-to-midnight day in Power view, clearing the energy-bucket override. This also applies to the native picker's Now action.
- Fix crowded early-day time labels: ticks span the complete selected time axis, including future hours, and short power ranges show compact time-only labels.

The visual editor exposes initial range, rolling hours and energy bucket size. Existing YAML remains supported. Recorded energy counters are used for energy bars; missing data is not invented. Calendar buckets use HA's timezone and handle daylight saving. Partial recorded periods can have incomplete totals.

Validation includes unit/component tests and isolated Chromium/WebKit desktop/mobile browser checks with synthetic data and HA UI stand-ins. Live HA verification remains necessary. Update through HACS and reload the frontend. No backend or inverter changes are made.
