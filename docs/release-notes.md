# Better Energy Cards 0.3.0 - series visibility and estimated savings

- Legend checkboxes show/hide individual series in Power and Energy, including Home and battery SoC. Browser-local preferences survive page changes. Hiding a source never changes household accounting or savings.
- Energy view reads Energy dashboard cost/compensation statistics and historical price data for **hourly savings replay**, both for the selected range and on bucket hover.
- **Marginal** compares the existing system with each asset removed, including separate solar sources and separate batteries. These contributions are not additive.
- **Installation order** lets you reorder assets and allocates incremental contributions that sum to the combined saving versus no solar/batteries.
- Optional installed costs show simple payback extrapolated from the covered period (minimum 24 hours, positive savings). No lifetime/forecast claim.

These are fixed-dispatch historical estimates: other assets keep their recorded behaviour. They do not re-optimise batteries, enforce alternative SoC constraints, value boundary stored energy, or include degradation/fixed charges. Hourly netting and average tariffs miss within-hour timing. Missing data and required tariffs exclude hours with explicit coverage; display-only assumed zeros are not used for money. A configured fixed tariff may fill an otherwise unknown rate and is flagged. Live prices are never applied retrospectively.

Savings supports one grid connection, one import and at most one export tariff, completed hourly statistics and ranges up to 367 days. Graphs still work when savings data is unavailable. Preferences and investment values are local to this browser. Disable Show estimated savings in energy view to skip financial queries.

Update through HACS and reload the frontend. No production Home Assistant settings, sensors or inverter commands were changed. See README for equations, attribution examples and limitations. Automated browser previews use synthetic data.
