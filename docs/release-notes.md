# Better Energy Cards — prolonged energy-statistic gaps

Adds a configurable long-gap rule: missing energy-statistic intervals lasting **at least 24 hours** are assumed zero by default, including gaps after an old period of valid readings. This fixes the case where Solis energy was briefly polled at installation, absent for days/weeks under a reduced polling profile, then restored today. Old measured readings are preserved. Shorter gaps remain unavailable and calculated home energy remains incomplete.

The rule uses recorded availability of the **selected energy statistic**, not its associated power sensor. It includes context outside the selected range so a short view inside a long outage is classified consistently. Long ranges use conservative daily availability intervals. Data before a statistic's first record still follows the previous pre-first-data rule. Completely unknown statistics and failed availability lookups are not blindly zero-filled.

Set `assume_zero_gap_hours` through YAML or the visual editor; `0` disables only the long-gap rule. This is a display assumption, not proof of intentional removal. A genuine prolonged fault while energy was flowing can understate historical home totals. No Recorder data is changed or reconstructed.

A folded **Energy data diagnostics** section shows the card version, exact selected energy statistic IDs, first recorded data, policy, gap counts and assumed-bucket counts. Refresh data checks reruns discovery. Hover details and a visible note label assumptions in source/home totals.

Update through HACS and reload the frontend. Tests cover old setup readings, weeks-long gaps, resumption, short outages, zero readings, unknown sources, future buckets, disabled policy and context around short views. Chromium/WebKit browser checks use synthetic data; live HA verification remains necessary.
