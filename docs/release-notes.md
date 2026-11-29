# Better Energy Cards — initial HACS release

Packages the supplied Energy Power Flow and Energy Power Graph cards as one HACS Dashboard download. Existing `custom:energy-power-flow-card` and `custom:energy-power-graph-card` YAML types are preserved.

Both cards derive their sources from Home Assistant Energy settings, including battery SoC, multiple source instances, W/kW units and directional inversion. No HAEO dependency or battery-capacity assumption is introduced. The GoodWe 42 kWh example is synthetic and uses the same Energy configuration approach as other systems.

Adds visual configuration editors, versioned reproducible builds and checksum assets. Corrects polling/document-listener cleanup on page removal, stale response handling, timestamp normalization and local-midnight handling across daylight saving. An ambiguous legacy device mapping is reported instead of silently selecting the first power sensor. Unavailable power is not presented as a valid partial home-power total.

HACS: add `https://github.com/homusman/Better-Energy-Cards` as category Dashboard, download, then reload the frontend. Configure the source power sensors and SoC once in Settings → Dashboards → Energy.

Migration: remove the old manually added flow/graph resource entries before using the HACS resource, then fully reload. Existing dashboard YAML remains valid. No production systems are modified automatically.

The history graph's selected kWh values are estimates from sampled power, with coverage warnings; they are not billing measurements. This release does not install or control an inverter integration.
