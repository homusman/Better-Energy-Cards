export const VERSION = __CARD_VERSION__;

export function timestampMs(value) {
  if (typeof value === "number") return Math.abs(value) < 1e11 ? value * 1000 : value;
  return Date.parse(value);
}

export function localDayStart(now, timeZone) {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
    minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  const parts = (ms) => Object.fromEntries(format.formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  const today = parts(now);
  const midnight = Date.UTC(+today.year, +today.month - 1, +today.day);
  let guess = midnight;
  for (let i = 0; i < 4; i++) {
    const p = parts(guess);
    const offset = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - guess;
    const next = midnight - offset;
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

export function registerCard(type, constructor, name, description) {
  if (!customElements.get(type)) customElements.define(type, constructor);
  window.customCards ??= [];
  if (!window.customCards.some(card => card.type === type)) {
    window.customCards.push({ type, name, description, preview: true });
  }
}

export function validateConfig(config, graph = false) {
  if (!config || typeof config !== "object") throw new Error("Card configuration is required.");
  const ranges = graph ? { hours: [1, 744], refresh_minutes: [0.25, 1440] }
    : { min_power: [0, 1000000], refresh_minutes: [0.25, 1440], energy_refresh_minutes: [0.25, 1440], soc_decimals: [0, 2] };
  for (const [key, [min, max]] of Object.entries(ranges)) {
    if (config[key] !== undefined && (!Number.isFinite(Number(config[key])) || Number(config[key]) < min || Number(config[key]) > max)) {
      throw new Error(`${key} must be between ${min} and ${max}.`);
    }
  }
  if (graph && config.assume_zero_gap_hours !== undefined && (!Number.isFinite(Number(config.assume_zero_gap_hours)) || Number(config.assume_zero_gap_hours)<0 || Number(config.assume_zero_gap_hours)>8760)) throw new Error("assume_zero_gap_hours must be between 0 and 8760.");
  if (graph && config.last_hours !== undefined && (!Number.isFinite(Number(config.last_hours)) || Number(config.last_hours)<1 || Number(config.last_hours)>744)) throw new Error("last_hours must be between 1 and 744.");
  if (graph && config.range_mode !== undefined && !["calendar","rolling"].includes(config.range_mode)) throw new Error("range_mode must be calendar or rolling.");
  if (graph && config.energy_bucket !== undefined && !["auto","hour","day","week","month"].includes(config.energy_bucket)) throw new Error("energy_bucket must be auto, hour, day, week or month.");
  if (graph && config.render_mode !== undefined && !["auto","power","energy"].includes(config.render_mode)) throw new Error("render_mode must be auto, power or energy.");
  if (graph && config.collection_key !== undefined && (typeof config.collection_key !== "string" || !/^energy_[a-zA-Z0-9_-]+$/.test(config.collection_key))) throw new Error("collection_key must start with energy_ and contain letters, numbers, underscores or hyphens.");
  if (config.energy_mode !== undefined && !["today", "lifetime"].includes(config.energy_mode)) {
    throw new Error("energy_mode must be today or lifetime.");
  }
}
