const FLOW = [
  ["title", "Title", "text", "Power flow"],
  ["min_power", "Idle threshold (W)", "number", 10, 0, 1000000],
  ["show_energy", "Show energy totals", "checkbox", true],
  ["energy_mode", "Energy totals", "select", "today", ["today", "lifetime"]],
  ["refresh_minutes", "Energy settings refresh (minutes)", "number", 5, 0.25, 1440],
  ["energy_refresh_minutes", "Today's energy refresh (minutes)", "number", 5, 0.25, 1440],
  ["soc_decimals", "SoC decimal places", "number", 0, 0, 2],
];
const GRAPH = [
  ["title", "Title", "text", "Power"],
  ["date_picker", "Use Home Assistant date picker", "checkbox", true],
  ["collection_key", "Date picker group", "text", "energy_better_graph"],
  ["range_mode", "Initial range", "select", "calendar", ["calendar", "rolling"]],
  ["last_hours", "Last N hours", "number", 24, 1, 744],
  ["energy_bucket", "Energy bucket size", "select", "auto", ["auto", "hour", "day", "week", "month"]],
  ["render_mode", "History view", "select", "auto", ["auto", "power", "energy"]],
  ["hours", "Rolling window, when picker is off (hours)", "number", 24, 1, 744],
  ["refresh_minutes", "History refresh (minutes)", "number", 2, 0.25, 1440],
  ["show_home", "Show calculated home load", "checkbox", true],
  ["show_savings", "Show estimated savings in energy view", "checkbox", true],
  ["show_soc", "Show battery SoC in power history", "checkbox", true],
  ["assume_zero_gap_hours", "Assume zero after missing hours (0 disables)", "number", 24, 0, 8760],
];
const COMMON = [
  ["invert_grid", "Invert grid power direction", "checkbox", false],
  ["invert_battery", "Invert battery power direction", "checkbox", false],
];
class BetterEnergyCardsEditor extends HTMLElement {
  constructor() { super(); this.attachShadow({ mode: "open" }); }
  setConfig(config) { this._config = { ...config }; this._render(); }
  set hass(hass) { this._hass = hass; }
  _render() {
    this.shadowRoot.innerHTML = `<style>
      :host{display:block;color:var(--primary-text-color);font-family:inherit}
      .note{color:var(--secondary-text-color);line-height:1.5;margin-bottom:16px}
      label{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:12px 0}
      input,select{font:inherit;color:inherit;background:var(--card-background-color,#fff);border:1px solid var(--divider-color,#888);border-radius:4px;padding:8px;max-width:50%;box-sizing:border-box}
      input[type=checkbox]{width:20px;height:20px}
    </style><div class="note">Sources come from Settings → Dashboards → Energy. Configure the power sensors and battery SoC there. No inverter-specific setup is needed in this card.</div>`;
    const fields = [...(this._config.type?.includes("graph") ? GRAPH : FLOW), ...COMMON];
    for (const [key, title, type, fallback, min, max] of fields) {
      const label = document.createElement("label");
      const text = document.createElement("span"); text.textContent = title; label.append(text);
      const input = document.createElement(type === "select" ? "select" : "input");
      input.dataset.key = key;
      if (type === "select") for (const value of min) {
        const option = document.createElement("option"); option.value = value; option.textContent = value; input.append(option);
      }
      else input.type = type;
      const value = this._config[key] ?? (key === "date_picker" && this._config.hours !== undefined ? false : fallback);
      if (type === "checkbox") input.checked = value;
      else input.value = String(value);
      if (type === "number") { input.min = min; input.max = max; input.step = key === "soc_decimals" ? "1" : "any"; }
      input.addEventListener("change", () => {
        if (!input.checkValidity()) { input.reportValidity(); return; }
        this._config[key] = type === "checkbox" ? input.checked : type === "number" ? Number(input.value) : input.value;
        this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: { ...this._config } }, bubbles: true, composed: true }));
      });
      label.append(input); this.shadowRoot.append(label);
    }
  }
}
if (!customElements.get("better-energy-cards-editor")) customElements.define("better-energy-cards-editor", BetterEnergyCardsEditor);
