import { VERSION, timestampMs, localDayStart, registerCard, validateConfig } from "./helpers.js";

/*
 * energy-power-flow-card
 * Live power (W/kW) flow diagram built from the Energy dashboard's sources,
 * with battery SoC badges and energy in/out totals under each bubble.
 *
 * Card config (all optional):
 *   type: custom:energy-power-flow-card
 *   title: Power flow
 *   min_power: 10               # W below which a flow is shown as idle
 *   invert_grid: false          # flip if grid import shows as export
 *   invert_battery: false       # flip if charging shows as discharging
 *   refresh_minutes: 5          # how often to re-read Energy settings
 *   show_energy: true           # energy in/out lines under each bubble
 *   energy_mode: today          # today (since midnight) | lifetime (meter totals)
 *   energy_refresh_minutes: 5   # how often to refresh "today" totals
 *   soc_decimals: 0             # decimal places on the SoC badge (0-2)
 *   debug: false                # show a diagnostics line in the card footer
 *   free_window:                # optional: adds a line under the grid bubble with today's
 *     start: "12:00"            #   grid import OUTSIDE this window (local HA time, may wrap
 *     end: "15:00"              #   midnight). No default - set it to your plan's free window.
 *     label: Outside free       #   optional text for the line
 *
 * Battery SoC is read directly from the SoC statistic configured for that battery
 * in Home Assistant's Energy dashboard. No card-level SoC entity is required.
 *
 * Sign conventions (same as the Energy settings power-sensor fields):
 *   grid:    positive = import,    negative = export
 *   battery: positive = discharge, negative = charge
 *   solar:   positive = production (negatives clamped to 0)
 */



const ICONS = {
  solar: "mdi:solar-power",
  grid: "mdi:transmission-tower",
  battery: "mdi:battery-high",
  home: "mdi:home",
};

const R = 38; // bubble radius
const LH = 15; // text line height

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const fmtPower = (w) => (w >= 1000 ? `${(w / 1000).toFixed(w >= 10000 ? 1 : 2)} kW` : `${Math.round(w)} W`);

const fmtEnergy = (kwh) => {
  const a = Math.abs(kwh);
  if (a >= 10000) return `${(kwh / 1000).toFixed(1)} MWh`;
  if (a >= 100) return `${Math.round(kwh)} kWh`;
  if (a >= 10) return `${kwh.toFixed(1)} kWh`;
  return `${kwh.toFixed(2)} kWh`;
};

const trunc = (s, n = 18) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);

class EnergyPowerFlowCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._nodes = null;
    this._built = false;
    this._loading = false;
    this._engLoading = false;
    this._prefsAt = 0;
    this._engAt = 0;
    this._today = null;
    this._sig = null;
  }

  setConfig(config) {
    validateConfig(config, false);
    this._generation = (this._generation ?? 0) + 1;
    this._loading = false;
    this._engLoading = false;
    this._config = {
      min_power: 10,
      invert_grid: false,
      invert_battery: false,
      refresh_minutes: 5,
      show_energy: true,
      energy_mode: "today",
      energy_refresh_minutes: 5,
      soc_decimals: 0,
      ...config,
    };
    this._fw = this._parseWindow(this._config.free_window);
    this._outside = null;
    this._nodes = null;
    this._built = false;
    this._sig = null;
    this._prefsAt = 0;
    this._engAt = 0;
    this._today = null;
    if (this._hass) this.hass = this._hass;
  }

  getCardSize() {
    return 7;
  }

  static getStubConfig() { return { type: "custom:energy-power-flow-card" }; }

  static getConfigElement() {
    const editor = document.createElement("better-energy-cards-editor");
    editor.setConfig(this.getStubConfig());
    return editor;
  }

  connectedCallback() {
    clearInterval(this._refreshTimer);
    this._refreshTimer = setInterval(() => { if (this._hass) this.hass = this._hass; }, 15000);
    if (this._hass) this.hass = this._hass;
  }

  disconnectedCallback() {
    clearInterval(this._refreshTimer);
    this._refreshTimer = undefined;
    if (this._energyOutsideHandler) {
      document.removeEventListener("pointerdown", this._energyOutsideHandler, true);
      this._energyOutsideHandler = null;
    }
    this._energyRange = null;
    if (this.shadowRoot.querySelector(".tip")) this.shadowRoot.querySelector(".tip").style.display = "none";
  }

  set hass(hass) {
    this._hass = hass;
    if (!hass || !this._config || !this.isConnected) return;
    const cfg = this._config;
    if (!this._loading && Date.now() - this._prefsAt > cfg.refresh_minutes * 60000) this._loadPrefs();
    if (this._nodes) {
      if (
        ((cfg.show_energy && cfg.energy_mode === "today") || this._fw) &&
        !this._engLoading &&
        Date.now() - this._engAt > cfg.energy_refresh_minutes * 60000
      ) {
        this._loadEnergy();
      }
      if (!this._built) this._build();
      this._update();
    }
  }

  // ---------- Energy settings -> nodes ----------

  async _loadPrefs() {
    const generation = this._generation;
    this._loading = true;
    let error = null;
    try {
      const prefs = await this._hass.callWS({ type: "energy/get_prefs" });
      if (generation !== this._generation) return;
      const nodes = this._derive(prefs);
      const sig = JSON.stringify(
        nodes.map((n) => [n.kind, n.terms.map((t) => [t.id, t.sign]), n.eFrom, n.eTo, n.soc])
      );
      if (sig !== this._sig) {
        this._sig = sig;
        this._nodes = nodes;
        this._built = false;
        this._engAt = 0;
        this._today = null;
      }
      if (!nodes.length) {
        this._nodes = null;
        this._sig = null;
        error = "No solar, grid or battery sources found in the Energy settings.";
      }
    } catch (e) {
      if (generation !== this._generation) return;
      this._nodes = null;
      this._sig = null;
      this._built = false;
      const notFound = e && (e.code === "not_found" || e.code === "ERR_NOT_FOUND");
      error = notFound
        ? "The Energy dashboard hasn't been set up yet."
        : `Couldn't read Energy settings: ${(e && e.message) || e}`;
    }
    this._prefsAt = Date.now();
    this._loading = false;
    if (error) this._message(error);
    else if (this._hass && this.isConnected) {
      if (!this._built) this._build();
      this._update();
      if (((this._config.show_energy && this._config.energy_mode === "today") || this._fw) && !this._engLoading) this._loadEnergy();
    }
  }

  _derive(prefs) {
    const out = [];
    for (const src of prefs.energy_sources || []) {
      if (!["solar", "battery", "grid"].includes(src.type)) continue;
      const eFrom = [...arr(src.stat_energy_from), ...(src.flow_from || []).map((f) => f.stat_energy_from)].filter(Boolean);
      const eTo = [...arr(src.stat_energy_to), ...(src.flow_to || []).map((f) => f.stat_energy_to)].filter(Boolean);

      // Home Assistant stores the battery SoC selection directly on
      // the Energy dashboard battery source as stat_soc.
      // Treat Energy settings as the single source of truth.
      const soc = src.type === "battery" ? src.stat_soc || null : null;

      out.push({
        kind: src.type,
        name: src.name,
        soc,
        eFrom,
        eTo: src.type === "solar" ? [] : eTo,
        terms: this._terms(src),
      });
    }
    return out;
  }

  // Power entities for one source as [{id, sign}]. Handles the flat layout (HA 2026.3+),
  // the older nested grid layout, and falls back to a sibling power sensor on the same device.
  _terms(src) {
    const pc = src.power_config || {};
    if (pc.stat_rate_from || pc.stat_rate_to) {
      const t = [];
      if (pc.stat_rate_from) t.push({ id: pc.stat_rate_from, sign: 1 });
      if (pc.stat_rate_to) t.push({ id: pc.stat_rate_to, sign: -1 });
      return t;
    }
    if (pc.stat_rate) return [{ id: pc.stat_rate, sign: pc.stat_rate_inverted ? -1 : 1 }];
    if (src.stat_rate) return [{ id: src.stat_rate, sign: 1 }];
    if (Array.isArray(src.power) && src.power.length) {
      const t = [];
      for (const p of src.power) {
        const ppc = p.power_config || {};
        if (ppc.stat_rate_from || ppc.stat_rate_to) {
          if (ppc.stat_rate_from) t.push({ id: ppc.stat_rate_from, sign: 1 });
          if (ppc.stat_rate_to) t.push({ id: ppc.stat_rate_to, sign: -1 });
        } else if (ppc.stat_rate) t.push({ id: ppc.stat_rate, sign: ppc.stat_rate_inverted ? -1 : 1 });
        else if (p.stat_rate) t.push({ id: p.stat_rate, sign: 1 });
      }
      if (t.length) return t;
    }
    const e = src.stat_energy_from ?? (src.flow_from && src.flow_from[0] && src.flow_from[0].stat_energy_from);
    const guess = e && this._findPower(e);
    return guess ? [{ id: guess, sign: 1, guessed: true }] : [];
  }

  _findPower(energyId) {
    const ents = this._hass.entities;
    const dev = ents && ents[energyId] && ents[energyId].device_id;
    if (!dev) return null;
    const hits = Object.keys(ents).filter(
      (id) =>
        ents[id].device_id === dev &&
        id.startsWith("sensor.") &&
        this._hass.states[id] &&
        this._hass.states[id].attributes.device_class === "power"
    );
    return hits.length === 1 ? hits[0] : null;
  }

  // ---------- power values ----------

  _watts(id) {
    const s = this._hass.states[id];
    if (!s) return null;
    const v = parseFloat(s.state);
    if (!Number.isFinite(v)) return null;
    const u = s.attributes.unit_of_measurement || "W";
    return u === "kW" ? v * 1000 : u === "MW" ? v * 1e6 : u === "mW" ? v / 1000 : v;
  }

  _value(n) {
    let sum = 0;
    let any = false;
    for (const t of n.terms) {
      const w = this._watts(t.id);
      if (w == null) return null;
      if (w != null) {
        sum += w * t.sign;
        any = true;
      }
    }
    if (!any) return null;
    if (n.kind === "grid" && this._config.invert_grid) sum = -sum;
    if (n.kind === "battery" && this._config.invert_battery) sum = -sum;
    if (n.kind === "solar") sum = Math.max(0, sum);
    return sum;
  }

  // ---------- energy totals (kWh) ----------

  _unitFactor(id) {
    const s = this._hass.states[id];
    const u = s && s.attributes.unit_of_measurement;
    return { Wh: 0.001, kWh: 1, MWh: 1000, GWh: 1e6 }[u] ?? 1;
  }

  _dayStart() {
    try { return localDayStart(Date.now(), this._hass.config?.time_zone); }
    catch { const day = new Date(); day.setHours(0, 0, 0, 0); return day; }
  }

  async _loadEnergy() {
    const generation = this._generation;
    this._engLoading = true;
    try {
      const ids = [...new Set(this._nodes.flatMap((n) => [...n.eFrom, ...n.eTo]))];
      if (ids.length) {
        const res = await this._hass.callWS({
          type: "recorder/statistics_during_period",
          start_time: this._dayStart().toISOString(),
          statistic_ids: ids,
          period: "5minute",
          types: ["change"],
        });
        if (generation !== this._generation) return;
        const out = {};
        const outside = {};
        const minuteOf = this._fw ? this._minuteOfDayFn() : null;
        for (const id of ids) {
          const rows = res && res[id];
          if (!rows) continue;
          let s = 0;
          let so = 0;
          for (const r of rows) {
            if (typeof r.change !== "number") continue;
            s += r.change;
            if (minuteOf) {
              const t = timestampMs(r.start);
              if (!this._inWindow(minuteOf(t))) so += r.change;
            }
          }
          const f = this._unitFactor(id);
          out[id] = s * f;
          outside[id] = so * f;
        }
        this._today = out;
        this._outside = outside;
        this._engError = null;
      }
    } catch (e) {
      if (generation !== this._generation) return;
      this._engError = (e && (e.message || e.code)) || String(e);
      console.warn("energy-power-flow-card: couldn't fetch today's statistics", e);
    }
    this._engAt = Date.now();
    this._engLoading = false;
    if (this._built && this.isConnected) this._update();
  }

  _energy(id) {
    if (this._config.energy_mode === "lifetime") {
      const s = this._hass.states[id];
      if (!s) return null;
      const v = parseFloat(s.state);
      return Number.isNaN(v) ? null : v * this._unitFactor(id);
    }
    const t = this._today && this._today[id];
    return t == null ? null : t;
  }

  _parseWindow(w) {
    if (!w || w.start == null || w.end == null) return null;
    const p = (v) => {
      const m = String(v).match(/^(\d{1,2})(?::(\d{2}))?/);
      return m ? Math.min(1440, parseInt(m[1], 10) * 60 + (m[2] ? parseInt(m[2], 10) : 0)) : NaN;
    };
    const s = p(w.start);
    const e = p(w.end);
    if (Number.isNaN(s) || Number.isNaN(e) || s === e) return null;
    const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    return { s, e, label: w.label || "Outside free", text: `${hhmm(s)}–${hhmm(e)}` };
  }

  _inWindow(m) {
    const { s, e } = this._fw;
    return s < e ? m >= s && m < e : m >= s || m < e;
  }

  _minuteOfDayFn() {
    let fmt = null;
    try {
      fmt = new Intl.DateTimeFormat("en-GB", {
        timeZone: this._hass.config && this._hass.config.time_zone,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
    } catch (e) {
      fmt = null;
    }
    return (ms) => {
      if (fmt) {
        const p = fmt.formatToParts(new Date(ms));
        return parseInt(p.find((x) => x.type === "hour").value, 10) * 60 + parseInt(p.find((x) => x.type === "minute").value, 10);
      }
      const d = new Date(ms);
      return d.getHours() * 60 + d.getMinutes();
    };
  }

  _sumOutside(ids) {
    let s = 0;
    let any = false;
    for (const id of ids) {
      const v = this._outside && this._outside[id];
      if (v != null) {
        s += v;
        any = true;
      }
    }
    return any ? s : null;
  }

  _sumEnergy(ids) {
    let s = 0;
    let any = false;
    for (const id of ids) {
      const v = this._energy(id);
      if (v != null) {
        s += v;
        any = true;
      }
    }
    return any ? s : null;
  }

  // ---------- presentation helpers ----------

  _color(n, v) {
    const c = (name, fb) => `var(${name}, ${fb})`;
    if (n.kind === "solar") return c("--energy-solar-color", "#ff9800");
    if (n.kind === "grid")
      return v != null && v < 0 ? c("--energy-grid-return-color", "#8353d1") : c("--energy-grid-consumption-color", "#488fc2");
    return v != null && v < 0 ? c("--energy-battery-in-color", "#f06292") : c("--energy-battery-out-color", "#4db6ac");
  }

  _label(n) {
    if (n.name) return n.name;
    const id = n.terms[0] && n.terms[0].id;
    const st = id && this._hass.states[id];
    const fn = st && st.attributes.friendly_name;
    if (fn) return fn.replace(/\s+(power|rate)$/i, "");
    return { solar: "Solar", grid: "Grid", battery: "Battery" }[n.kind];
  }

  _style() {
    return `<style>
      :host{display:block}
      ha-card{padding:16px}
      .hdr{font-size:var(--ha-card-header-font-size,24px);padding:0 0 8px}
      svg{width:100%;height:auto;display:block}
      .base{fill:none;stroke:var(--divider-color);stroke-width:2}
      .flow{fill:none;stroke-width:3.5;stroke-linecap:round;stroke-dasharray:1 11;opacity:0}
      .flow.on{opacity:1;animation:dash var(--dur,2s) linear infinite}
      .flow.rev{animation-direction:reverse}
      @keyframes dash{to{stroke-dashoffset:-12}}
      @media (prefers-reduced-motion:reduce){.flow.on{animation:none;stroke-dasharray:none}}
      circle{fill:var(--card-background-color,#fff);stroke-width:3}
      text{fill:var(--primary-text-color);text-anchor:middle;font-family:inherit}
      .val{font-size:15px;font-weight:500}
      .lbl{font-size:12px}
      .sub,.eng{font-size:11px;fill:var(--secondary-text-color)}
      .badge rect{fill:var(--card-background-color,#fff);stroke-width:1.5}
      .badge text{font-size:11px;font-weight:500}
      ha-icon{--mdc-icon-size:24px;color:var(--primary-text-color);display:block}
      .note{font-size:12px;color:var(--secondary-text-color);padding-top:8px}
      .msg{padding:8px 0;color:var(--secondary-text-color)}
    </style>`;
  }

  _message(text) {
    this.shadowRoot.innerHTML = `${this._style()}<ha-card><div class="msg">${esc(text)}</div></ha-card>`;
    this._built = false;
  }

  // ---------- rendering ----------

  _build() {
    const cfg = this._config;
    const nodes = this._nodes;
    const solar = nodes.filter((n) => n.kind === "solar");
    const grid = nodes.filter((n) => n.kind === "grid");
    const batt = nodes.filter((n) => n.kind === "battery");

    const W = 600;
    const topPad = solar.length ? 150 : 40;
    const rows = Math.max(grid.length, batt.length, 1);
    const midH = Math.max(rows * (this._fw ? 165 : 150), 190);
    const H = topPad + midH + 60;
    const home = { x: W / 2, y: topPad + midH / 2 };

    solar.forEach((n, i) => {
      n.x = (W * (i + 1)) / (solar.length + 1);
      n.y = 105;
    });
    grid.forEach((n, i) => {
      n.x = 85;
      n.y = topPad + (midH * (i + 0.5)) / grid.length;
    });
    batt.forEach((n, i) => {
      n.x = W - 85;
      n.y = topPad + (midH * (i + 0.5)) / batt.length;
    });

    const path = (n) => {
      if (n.kind === "solar") {
        const my = (n.y + home.y) / 2;
        return `M${n.x},${n.y} C${n.x},${my} ${home.x},${my} ${home.x},${home.y}`;
      }
      const mx = (n.x + home.x) / 2;
      return `M${n.x},${n.y} C${mx},${n.y} ${mx},${home.y} ${home.x},${home.y}`;
    };

    // text lines: label first, then keys. Solar text sits above its bubble so the flow line stays clear.
    const textBlock = (x, y, label, keys, above) => {
      const all = ["lbl", ...keys];
      return all
        .map((k, i) => {
          const ty = above ? y - R - 8 - (all.length - 1 - i) * LH : y + R + 18 + i * LH;
          const cls = k === "lbl" ? "lbl" : k === "sub" ? "sub" : "eng";
          return `<text class="${cls}" data-k="${k}" x="${x}" y="${ty}">${k === "lbl" ? esc(trunc(label)) : ""}</text>`;
        })
        .join("");
    };

    const keysFor = (kind) => {
      const e = cfg.show_energy;
      if (kind === "solar") return e ? ["e1"] : [];
      if (kind === "home") return e ? ["e1"] : [];
      const base = e ? ["sub", "e1", "e2"] : ["sub"];
      return kind === "grid" && this._fw ? [...base, "e3"] : base;
    };

    const badge = (x, y) => {
      const bx = x + R * 0.78;
      const by = y - R * 0.78;
      return `<g class="badge" data-k="soc" style="display:none">
        <rect x="${bx - 27}" y="${by - 9}" width="54" height="18" rx="9"></rect>
        <text x="${bx}" y="${by + 4}"></text></g>`;
    };

    const nodeSvg = (x, y, kind, label, attr) => `
      <g ${attr}>
        <circle cx="${x}" cy="${y}" r="${R}"></circle>
        <foreignObject x="${x - 12}" y="${y - 30}" width="24" height="24"><ha-icon icon="${ICONS[kind]}"></ha-icon></foreignObject>
        <text class="val" x="${x}" y="${y + 14}"></text>
        ${textBlock(x, y, label, keysFor(kind), kind === "solar")}
        ${kind === "battery" ? badge(x, y) : ""}
      </g>`;

    const lines = nodes
      .map((n, i) => `<path class="base" d="${path(n)}"></path><path class="flow" data-i="${i}" d="${path(n)}"></path>`)
      .join("");
    const bubbles = nodes.map((n, i) => nodeSvg(n.x, n.y, n.kind, this._label(n), `data-n="${i}"`)).join("");
    const homeSvg = nodeSvg(home.x, home.y, "home", "Home", 'data-home="1"');

    const title = cfg.title ? `<div class="hdr">${esc(cfg.title)}</div>` : "";
    this.shadowRoot.innerHTML = `${this._style()}<ha-card>${title}
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Power flow">${lines}${bubbles}${homeSvg}</svg>
      <div class="note"></div></ha-card>`;
    this._built = true;
  }

  _setText(g, key, text) {
    const el = g.querySelector(`[data-k="${key}"]`);
    if (el) el.textContent = text;
  }

  _update() {
    const root = this.shadowRoot;
    const cfg = this._config;
    const showE = cfg.show_energy;
    let home = 0;
    let any = false;
    let allPower = true;
    let eIn = 0; // energy into home from sources
    let eOut = 0; // energy out of home to export / charging
    let eAny = false;
    const notes = [];

    this._nodes.forEach((n, i) => {
      const v = this._value(n);
      if (v == null) allPower = false;
      if (v != null) {
        home += v;
        any = true;
      }
      const g = root.querySelector(`[data-n="${i}"]`);
      const line = root.querySelector(`.flow[data-i="${i}"]`);
      if (!g || !line) return;
      const active = v != null && Math.abs(v) >= cfg.min_power;
      const color = this._color(n, v);

      g.querySelector("circle").style.stroke = color;
      g.querySelector(".val").textContent = v == null ? "—" : fmtPower(Math.abs(v));

      // state line
      let sub = "";
      if (n.kind === "grid") sub = !active ? "Idle" : v > 0 ? "Importing" : "Exporting";
      if (n.kind === "battery") sub = !active ? "Idle" : v > 0 ? "Discharging" : "Charging";
      this._setText(g, "sub", sub);

      // SoC badge
      const badge = g.querySelector('[data-k="soc"]');
      if (badge) {
        const st = n.soc && this._hass.states[n.soc];
        const soc = st ? parseFloat(st.state) : NaN;
        if (!Number.isFinite(soc) || soc < 0 || soc > 100) badge.style.display = "none";
        else {
          badge.style.display = "";
          badge.querySelector("text").textContent = `${soc.toFixed(Math.max(0, Math.min(2, Number(cfg.soc_decimals) || 0)))}%`;
          badge.querySelector("rect").style.stroke = color;
        }
      }

      // energy lines
      if (showE) {
        const from = this._sumEnergy(n.eFrom);
        const to = this._sumEnergy(n.eTo);
        if (from != null) {
          eIn += from;
          eAny = true;
        }
        if (to != null) {
          eOut += to;
          eAny = true;
        }
        const f = (label, x) => (x == null ? "" : `${label} ${fmtEnergy(x)}`);
        if (n.kind === "solar") this._setText(g, "e1", f("Produced", from));
        if (n.kind === "grid") {
          this._setText(g, "e1", f("Import", from));
          this._setText(g, "e2", f("Export", to));
        }
        if (n.kind === "battery") {
          this._setText(g, "e1", f("Charged", to));
          this._setText(g, "e2", f("Discharged", from));
        }
      }

      if (n.kind === "grid" && this._fw) {
        const o = this._sumOutside(n.eFrom);
        this._setText(g, "e3", o == null ? "" : `${this._fw.label}: ${fmtEnergy(o)}`);
      }

      line.style.stroke = color;
      line.classList.toggle("on", active);
      line.classList.toggle("rev", active && v < 0);
      if (active) line.style.setProperty("--dur", `${(6 - 4.5 * Math.min(Math.abs(v) / 5000, 1)).toFixed(2)}s`);

      if (!n.terms.length) notes.push(`${this._label(n)}: no power sensor in Energy settings`);
      else if (v == null) notes.push(`${this._label(n)}: power unavailable`);
      else if (n.terms.some((t) => t.guessed)) notes.push(`${this._label(n)}: using ${n.terms[0].id} (guessed from device)`);
    });

    const h = root.querySelector("[data-home]");
    if (h) {
      h.querySelector("circle").style.stroke = "var(--primary-color)";
      h.querySelector(".val").textContent = any && allPower ? fmtPower(Math.max(0, home)) : "—";
      if (showE) this._setText(h, "e1", eAny ? `Used ${fmtEnergy(Math.max(0, eIn - eOut))}` : "");
    }

    const caption = showE ? (cfg.energy_mode === "lifetime" ? "Energy: lifetime totals" : "Energy: since midnight") : "";
    const fwNote = this._fw ? `${this._fw.label} = grid import today outside ${this._fw.text}` : "";
    let dbg = "";
    if (cfg.debug) {
      const svg = root.querySelector("svg");
      const w = svg && svg.getBoundingClientRect ? Math.round(svg.getBoundingClientRect().width) : "?";
      const batt = this._nodes.filter((n) => n.kind === "battery");
      const socInfo = batt
        .map((n) => (n.soc ? `${n.soc}${this._hass.states[n.soc] ? "" : " (not found)"}` : "none"))
        .join(", ");
      const eng = this._engError
        ? `ERROR ${this._engError}`
        : this._today
        ? `${Object.keys(this._today).length} stats`
        : "not loaded";
      dbg = `[debug v${VERSION} · card ${w}px · ${this._nodes.length} sources · SoC: ${socInfo || "no batteries"} · energy: ${eng}]`;
    }
    const note = root.querySelector(".note");
    if (note) note.textContent = [caption, fwNote, ...notes, dbg].filter(Boolean).join(" · ");
  }
}

registerCard("energy-power-flow-card", EnergyPowerFlowCard, "Better Energy: Power Flow",
  "Live power flow with battery SoC and energy totals from the Energy dashboard." );
