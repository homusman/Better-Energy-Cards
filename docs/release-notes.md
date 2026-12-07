# Better Energy Cards 0.3.1 - compact hover details and shared zero assumptions

- Savings now uses the graph's existing assumed-zero policy for energy before first data and prolonged outages. This restores earlier savings when a newly monitored solar source, such as Solis PV, was not yet producing recorded energy. Assumed inputs and covered hours are flagged. Real recorded values stay intact; short/unknown gaps and unavailable tariffs remain unknown.
- Hover details place energy and savings in adjacent columns. The panel accepts pointer input, scrolling and keyboard focus without disappearing as you enter it. Escape closes it.
- Visibility controls are grouped by Solar, Battery, Grid, Home and Battery SoC. Each row has a select/deselect-all checkbox and the individual series to its right. Mixed selections show a partial check; existing browser-local choices are preserved.

The marginal and installation-order replay methods are unchanged. Zero assumptions are a display/estimation policy, not proof that a source was physically absent: an unrecorded real contribution can bias savings. No prices are invented and no Home Assistant configuration or Recorder data is changed.

Update through HACS and reload the frontend. Automated browser tests use synthetic data; no live installation has been changed.
