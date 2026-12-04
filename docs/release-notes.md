# Better Energy Cards — historical source availability

Energy bars still use changes from the energy statistics selected in HA's Energy settings, including daily-resetting total-increasing counters. They do not require a lifetime meter or integrate power for this view.

When a new source is added, historical missing complete buckets before that statistic's first retained recorded hourly statistic are now assumed zero. This restores calculated Home (balance) for older periods when a newly recorded source has no earlier data. The card discovers the boundary from the full available Recorder statistics, rather than treating the first point in the selected range as the source's start date. Recorded zero values count as data.

After the boundary, missing values remain unavailable and calculated home energy remains incomplete. A statistic with no data at all, or a failed boundary lookup, is not silently converted to zero. Hover values and affected home totals identify assumed-zero inputs, and a visible note explains the assumption. This is not proof of physical installation date: production that happened before HA started recording is not recovered, so earlier home totals can be understated.

First-data discovery uses a cached monthly scan and bounded hourly refinement of the oldest recorded month. It does not request decades of hourly data, modify Recorder, or require helpers/manual installation dates. Existing date, bucket, rolling-range and Now controls remain unchanged.

Update through HACS and reload the frontend. Tests cover recorded zero, before/after-first gaps, newly added PV, restored home balances, failed discovery, cache reuse and boundaries outside the selected range. Chromium/WebKit checks use synthetic data; live HA testing remains necessary.
