# Better Energy Cards 0.3.2 - battery direction controls and clearer attribution

- Battery visibility now has **Discharge** and **Charge** subgroups, then device checkboxes, in both Energy and Power views. Existing whole-battery Power selections migrate to both directions. Home accounting and financial calculations still use all original data.
- Axis unit labels have more top/left spacing, including the fixed SoC axis. Hover energy headings are shortened to Solar, Charge, Discharge, Import, Export and Load.
- Optional **Allow solar curtailment to avoid negative-price exports** is available in the savings panel; recorded dispatch remains the default. The assumption applies to available solar separately in every comparison scenario, preserving additive installation-order attribution. It cannot erase battery-only exports. The observed grid bill is unchanged.
- Hover shows effective import/export rates. A zero import tariff does not rule out a charging benefit when charging avoids negative-price exports. Stored energy has no future value credited in its charging interval.
- Method notes clarify that selected-period tariffs, load and asset mix do not reconstruct earlier lifetime payback or a hypothetical fixed-price plan. Different tariffs need explicitly defined scenarios; otherwise tariff-switch benefits get confused with device value.

Curtailment is a hypothetical historical replay, not a change to inverter settings. No Home Assistant services, Recorder data or production devices are modified. Update through HACS and reload the frontend. Browser tests use synthetic data.
