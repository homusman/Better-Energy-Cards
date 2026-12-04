# Better Energy Cards - grouped energy bars and battery SoC

Energy bars now sit **side by side within each time bucket**. All bars show absolute magnitudes above zero; labels and colours retain import/export and charge/discharge meaning. Each series keeps its own slot, including when readings are missing or zero. Signed energy remains unchanged internally for household balance calculations.

**Power view now includes battery SoC history**, automatically using each battery's SoC entity selected in Home Assistant's Energy settings. Dashed lines use a separate fixed 0-100% scale, with battery names and cursor values. Missing SoC remains a gap without invalidating power. Enabled by default; disable Show battery SoC in power history in the visual editor or set `show_soc: false`.

Power traces remain stacked. Date selection, energy bucket sizes, availability diagnostics and drag-to-select energy estimates are retained.

Update through HACS and reload the frontend. No additional entity mappings or Recorder changes are required. Automated checks use synthetic data; no live Home Assistant installation was modified.
