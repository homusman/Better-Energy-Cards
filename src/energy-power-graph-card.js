import { VERSION, timestampMs, localDayStart, registerCard, validateConfig } from "./helpers.js";

/*
 * energy-power-graph-card
 * Stacked power-over-time graph built from the Energy dashboard's sources.
 * Every solar / grid / battery instance gets its own layer (nothing is
 * collapsed to "the first one").
 *
 *   above zero: solar, battery discharge, grid import   (stacked)
 *   below zero: grid export, battery charge             (stacked)
 *   line:       net home load (sum of all sources)
 *
 * Card config (all optional):
 *   type: custom:energy-power-graph-card
 *   title: Power
 *   hours: 24              # window length (over 48 h uses hourly statistics)
 *   refresh_minutes: 2     # how often to reload data
 *   show_home: true        # draw the home-load line
 *   invert_grid: false     # flip if grid import plots as export
 *   invert_battery: false  # flip if charging plots as discharging
 *
 * Sign conventions (same as the Energy settings power-sensor fields):
 *   grid: + import / - export     battery: + discharge / - charge
 *   solar: + production (negatives clamped to 0)
 *
 * Data comes from recorder statistics (mean) for each power entity, falling back
 * to raw history for sensors that have no statistics.
 */

const ORDER_POS = ["solar", "battery", "grid"];
const ORDER_NEG = ["grid", "battery"];

const BASE = {
  solar: ["--energy-solar-color", "#ff9800"],
  gridIn: ["--energy-grid-consumption-color", "#488fc2"],
  gridOut: ["--energy-grid-return-color", "#8353d1"],
  battOut: ["--energy-battery-out-color", "#4db6ac"],
  battIn: ["--energy-battery-in-color", "#f06292"],
};

const cssVar = ([name, fb]) => `var(${name}, ${fb})`;
// lighter shades for 2nd, 3rd... instance of the same kind
const shade = (color, i) => (i === 0 ? color : `color-mix(in srgb, ${color} ${Math.max(35, 100 - i * 20)}%, white)`);

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const fmtPower = (w) => {
  const a = Math.abs(w);
  return a >= 1000 ? `${(w / 1000).toFixed(a >= 10000 ? 1 : 2)} kW` : `${Math.round(w)} W`;
};

const niceStep = (range) => {
  const raw = Math.max(range, 100) / 5;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  return (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
};

class EnergyPowerGraphCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._data = null;
    this._loading = false;
    this._at = 0;
  }

  setConfig(config) {
    validateConfig(config, true);
    this._generation = (this._generation ?? 0) + 1;
    this._loading = false;
    this._engLoading = false;
    this._config = {
      hours: 24,
      refresh_minutes: 2,
      show_home: true,
      invert_grid: false,
      invert_battery: false,
      ...config,
    };
    this._data = null;
    this._at = 0;
    this._message("Loading…");
    if (this._hass) this.hass = this._hass;
  }

  getCardSize() {
    return 6;
  }

  static getStubConfig() { return { type: "custom:energy-power-graph-card" }; }

  static getConfigElement() {
    const editor = document.createElement("better-energy-cards-editor");
    editor.setConfig(this.getStubConfig());
    return editor;
  }

  connectedCallback() {
    if (this._data) this._render();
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
    if (!this._loading && Date.now() - this._at > this._config.refresh_minutes * 60000) this._load();
  }

  // ---------- Energy settings -> nodes ----------

  _derive(prefs) {
    const out = [];
    for (const src of prefs.energy_sources || []) {
      if (!["solar", "battery", "grid"].includes(src.type)) continue;
      out.push({ kind: src.type, name: src.name, terms: this._terms(src) });
    }
    return out;
  }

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

  _label(n) {
    if (n.name) return n.name;
    const id = n.terms[0] && n.terms[0].id;
    const st = id && this._hass.states[id];
    const fn = st && st.attributes.friendly_name;
    if (fn) return fn.replace(/\s+(power|rate)$/i, "");
    return { solar: "Solar", grid: "Grid", battery: "Battery" }[n.kind];
  }

  _wattFactor(id) {
    const s = this._hass.states[id];
    const u = s && s.attributes.unit_of_measurement;
    return { kW: 1000, MW: 1e6, mW: 0.001 }[u] ?? 1;
  }

  // ---------- data ----------

  async _load() {
    const generation = this._generation;
    this._loading = true;
    try {
      const prefs = await this._hass.callWS({ type: "energy/get_prefs" });
      if (generation !== this._generation) return;
      const nodes = this._derive(prefs);
      if (!nodes.length) throw new Error("No solar, grid or battery sources in the Energy settings.");
      if (!nodes.some(node => node.terms.length)) throw new Error("Select power sensors for your sources in Energy dashboard settings.");

      const hours = Math.min(744, Math.max(1, Number(this._config.hours) || 24));
      const period = hours > 48 ? "hour" : "5minute";
      const bucket = period === "hour" ? 3600000 : 300000;
      const now = Date.now();
      const t0 = Math.floor((now - hours * 3600000) / bucket) * bucket;
      const n = Math.floor((now - t0) / bucket) + 1;
      const times = Array.from({ length: n }, (_, i) => t0 + i * bucket);

      const ids = [...new Set(nodes.flatMap((x) => x.terms.map((t) => t.id)))];
      const raw = await this._fetch(ids, t0, n, period, bucket);
      if (generation !== this._generation) return;

      // per-node signed power (W) per bucket
      const counts = {};
      const labels = {};
      for (const nd of nodes) {
        const v = new Float64Array(n);
        for (let i = 0; i < n; i++) {
          let sum = 0;
          let any = false;
          let complete = true;
          for (const t of nd.terms) {
            const x = raw[t.id] ? raw[t.id][i] : NaN;
            if (!Number.isNaN(x)) {
              sum += x * t.sign;
              any = true;
            } else complete = false;
          }
          if (!any || !complete) v[i] = NaN;
          else {
            if (nd.kind === "grid" && this._config.invert_grid) sum = -sum;
            if (nd.kind === "battery" && this._config.invert_battery) sum = -sum;
            if (nd.kind === "solar") sum = Math.max(0, sum);
            v[i] = sum;
          }
        }
        nd.v = v;
        nd.idx = counts[nd.kind] = (counts[nd.kind] ?? -1) + 1;
        nd.label = this._label(nd);
        labels[nd.label] = (labels[nd.label] || 0) + 1;
        if (nd.kind === "solar") {
          nd.posColor = shade(cssVar(BASE.solar), nd.idx);
          nd.negColor = nd.posColor;
        } else if (nd.kind === "grid") {
          nd.posColor = shade(cssVar(BASE.gridIn), nd.idx);
          nd.negColor = shade(cssVar(BASE.gridOut), nd.idx);
        } else {
          nd.posColor = shade(cssVar(BASE.battOut), nd.idx);
          nd.negColor = shade(cssVar(BASE.battIn), nd.idx);
        }
      }
      // disambiguate duplicate names
      const seen = {};
      for (const nd of nodes) {
        if (labels[nd.label] > 1) {
          seen[nd.label] = (seen[nd.label] || 0) + 1;
          nd.label = `${nd.label} ${seen[nd.label]}`;
        }
      }
      this._data = { times, nodes, t0 };
      this._at = Date.now();
      this._render();
    } catch (e) {
      if (generation !== this._generation) return;
      this._at = Date.now();
      this._message((e && e.message) || String(e));
    }
    this._loading = false;
  }

  async _fetch(ids, t0, n, period, bucket) {
    const out = {};
    ids.forEach((id) => (out[id] = new Float64Array(n).fill(NaN)));
    const f = {};
    ids.forEach((id) => (f[id] = this._wattFactor(id)));

    let stats = {};
    try {
      stats =
        (await this._hass.callWS({
          type: "recorder/statistics_during_period",
          start_time: new Date(t0).toISOString(),
          statistic_ids: ids,
          period,
          types: ["mean"],
        })) || {};
    } catch (e) {
      /* fall through to history */
    }

    const missing = [];
    for (const id of ids) {
      const rows = stats[id];
      if (!rows || !rows.length) {
        missing.push(id);
        continue;
      }
      for (const r of rows) {
        const s = timestampMs(r.start);
        const i = Math.round((s - t0) / bucket);
        if (i >= 0 && i < n && typeof r.mean === "number") out[id][i] = r.mean * f[id];
      }
    }

    if (missing.length) {
      try {
        const hist =
          (await this._hass.callWS({
            type: "history/history_during_period",
            start_time: new Date(Math.max(t0, Date.now() - 48 * 3600000)).toISOString(),
            end_time: new Date().toISOString(),
            entity_ids: missing,
            include_start_time_state: true,
            significant_changes_only: false,
            minimal_response: true,
            no_attributes: true,
          })) || {};
        for (const id of missing) {
          const pts = (hist[id] || [])
            .map((r) => ({
              t: timestampMs(r.lu ?? r.last_updated),
              v: parseFloat(r.s ?? r.state),
            }))
            .filter((p) => !Number.isNaN(p.t))
            .sort((a, b) => a.t - b.t);
          let p = 0;
          let last = NaN;
          for (let i = 0; i < n; i++) {
            const end = t0 + (i + 1) * bucket;
            while (p < pts.length && pts[p].t <= end) {
              last = pts[p].v;
              p++;
            }
            out[id][i] = Number.isNaN(last) ? NaN : last * f[id];
          }
        }
      } catch (e) {
        console.warn("energy-power-graph-card: history fallback failed", e);
      }
    }
    return out;
  }

  // ---------- time helpers ----------

  _tz() {
    return this._hass && this._hass.config && this._hass.config.time_zone;
  }

  _tzOffset(ms) {
    try {
      const p = new Intl.DateTimeFormat("en-US", {
        timeZone: this._tz(),
        hourCycle: "h23",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
      }).formatToParts(new Date(ms));
      const g = (t) => parseInt(p.find((x) => x.type === t).value, 10);
      return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - Math.floor(ms / 1000) * 1000;
    } catch (e) {
      return -new Date(ms).getTimezoneOffset() * 60000;
    }
  }

  _fmtTime(ms) {
    try {
      return new Intl.DateTimeFormat(undefined, {
        timeZone: this._tz(),
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(new Date(ms));
    } catch (e) {
      return new Date(ms).toLocaleString();
    }
  }

  // ---------- rendering ----------

  _style() {
    return `<style>
      :host{display:block}
      ha-card{padding:16px}
      .wrap{position:relative}
      .hdr{font-size:var(--ha-card-header-font-size,24px);padding:0 0 8px}
      svg{width:100%;height:auto;display:block;touch-action:pan-y}
      .grid{stroke:var(--divider-color);stroke-width:1}
      .zero{stroke:var(--secondary-text-color);stroke-width:1;opacity:.6}
      .tick{font-size:11px;fill:var(--secondary-text-color)}
      .area{stroke:none;fill-opacity:.88}
      .home{fill:none;stroke:var(--primary-text-color);stroke-width:1.5;stroke-dasharray:4 3}
      .guide{stroke:var(--primary-text-color);stroke-width:1;opacity:.5}
      .legend{display:flex;flex-wrap:wrap;gap:6px 16px;padding-top:8px;font-size:12px;color:var(--primary-text-color)}
      .legend span{display:inline-flex;align-items:center;gap:6px}
      .chip{width:10px;height:10px;border-radius:2px;display:inline-block}
      .chip.home{width:14px;height:0;border-radius:0;border-top:2px dashed var(--primary-text-color);background:none}
      .tip{position:absolute;pointer-events:none;display:none;z-index:2;min-width:160px;padding:8px 10px;font-size:12px;
        background:var(--card-background-color,#fff);color:var(--primary-text-color);
        border:1px solid var(--divider-color);border-radius:8px;box-shadow:0 2px 8px rgba(0,0,0,.25)}
      .tip .t{color:var(--secondary-text-color);margin-bottom:4px}
      .tip .r{display:flex;align-items:center;gap:6px;justify-content:space-between;white-space:nowrap}
      .tip .r b{font-weight:500;margin-left:12px}
      .msg{padding:8px 0;color:var(--secondary-text-color)}
    </style>`;
  }

  _message(text) {
    this.shadowRoot.innerHTML = `${this._style()}<ha-card><div class="msg">${esc(text)}</div></ha-card>`;
  }

  _render() {
    const cfg = this._config;
    const { times, nodes, t0 } = this._data;
    const n = times.length;

    // stack layers
    const posL = [];
    const negL = [];
    let runP = new Float64Array(n);
    for (const k of ORDER_POS) {
      for (const nd of nodes.filter((x) => x.kind === k)) {
        const hi = new Float64Array(n);
        let any = false;
        for (let i = 0; i < n; i++) {
          const p = nd.v[i] > 0 ? nd.v[i] : 0;
          hi[i] = runP[i] + p;
          if (p > 0) any = true;
        }
        if (any) posL.push({ nd, lo: runP, hi, color: nd.posColor });
        runP = hi;
      }
    }
    let runN = new Float64Array(n);
    for (const k of ORDER_NEG) {
      for (const nd of nodes.filter((x) => x.kind === k)) {
        const hi = new Float64Array(n);
        let any = false;
        for (let i = 0; i < n; i++) {
          const q = nd.v[i] < 0 ? nd.v[i] : 0;
          hi[i] = runN[i] + q;
          if (q < 0) any = true;
        }
        if (any) negL.push({ nd, lo: runN, hi, color: nd.negColor });
        runN = hi;
      }
    }

    // home load
    const homeV = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      let any = false;
      for (const nd of nodes) {
        if (!Number.isNaN(nd.v[i])) {
          s += nd.v[i];
          any = true;
        }
      }
      homeV[i] = any && nodes.every(nd => Number.isFinite(nd.v[i])) ? s : NaN;
    }

    let maxPos = 0;
    let maxNeg = 0;
    for (let i = 0; i < n; i++) {
      if (runP[i] > maxPos) maxPos = runP[i];
      if (-runN[i] > maxNeg) maxNeg = -runN[i];
      if (cfg.show_home && homeV[i] > maxPos) maxPos = homeV[i];
    }

    const step = niceStep(maxPos + maxNeg);
    let yMax = Math.ceil(maxPos / step) * step;
    const yMin = -Math.ceil(maxNeg / step) * step;
    if (yMax - yMin <= 0) yMax = step * 5;

    const W = 640;
    const H = 300;
    const L = 48;
    const Rm = 12;
    const T = 12;
    const B = 26;
    const pw = W - L - Rm;
    const ph = H - T - B;
    const span = Math.max(1, n - 1);
    const x = (i) => L + (i * pw) / span;
    const y = (v) => T + ((yMax - v) / (yMax - yMin)) * ph;

    const area = (lo, hi) => {
      let d = "";
      for (let i = 0; i < n; i++) d += `${i ? "L" : "M"}${x(i).toFixed(1)},${y(hi[i]).toFixed(1)}`;
      for (let i = n - 1; i >= 0; i--) d += `L${x(i).toFixed(1)},${y(lo[i]).toFixed(1)}`;
      return `${d}Z`;
    };

    const areas = [...posL, ...negL].map((l) => `<path class="area" fill="${l.color}" d="${area(l.lo, l.hi)}"></path>`).join("");

    // home line (breaks at gaps)
    let hd = "";
    let pen = false;
    for (let i = 0; i < n; i++) {
      if (Number.isNaN(homeV[i])) {
        pen = false;
        continue;
      }
      hd += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(homeV[i]).toFixed(1)}`;
      pen = true;
    }
    const homePath = cfg.show_home && hd ? `<path class="home" d="${hd}"></path>` : "";

    // y grid / labels
    const big = Math.max(yMax, -yMin) >= 1000;
    const div = big ? 1000 : 1;
    let yTicks = "";
    for (let k = Math.ceil(yMin / step - 1e-9); k <= Math.floor(yMax / step + 1e-9); k++) {
      const v = k * step;
      const py = y(v).toFixed(1);
      yTicks += `<line class="${v === 0 ? "zero" : "grid"}" x1="${L}" x2="${W - Rm}" y1="${py}" y2="${py}"></line>`;
      yTicks += `<text class="tick" x="${L - 6}" y="${(+py + 4).toFixed(1)}" text-anchor="end">${Number((v / div).toFixed(2))}</text>`;
    }
    yTicks += `<text class="tick" x="${L - 6}" y="${T - 2}" text-anchor="end">${big ? "kW" : "W"}</text>`;

    // x ticks
    const hours = Math.max(1, Number(cfg.hours) || 24);
    const stepH = [1, 2, 3, 4, 6, 12, 24, 48].find((s) => hours / s <= 8) || 48;
    const stepMs = stepH * 3600000;
    const off = this._tzOffset(times[n - 1]);
    const tEnd = times[n - 1];
    let xTicks = "";
    for (let t = Math.ceil((t0 + off) / stepMs) * stepMs - off; t <= tEnd; t += stepMs) {
      const px = (L + ((t - t0) / Math.max(1, tEnd - t0)) * pw).toFixed(1);
      const local = t + off;
      const hh = Math.floor(local / 3600000) % 24;
      const label = hh === 0 && hours > 24 ? new Date(local).toISOString().slice(5, 10) : `${String(hh).padStart(2, "0")}:00`;
      xTicks += `<line class="grid" x1="${px}" x2="${px}" y1="${T}" y2="${T + ph}"></line>`;
      xTicks += `<text class="tick" x="${px}" y="${H - 8}" text-anchor="middle">${label}</text>`;
    }

    const legend = nodes
      .map((nd) => {
        const chips =
          nd.kind === "solar"
            ? `<i class="chip" style="background:${nd.posColor}"></i>`
            : `<i class="chip" style="background:${nd.posColor}"></i><i class="chip" style="background:${nd.negColor}"></i>`;
        return `<span>${chips}${esc(nd.label)}</span>`;
      })
      .join("");
    const homeLegend = cfg.show_home ? `<span><i class="chip home"></i>Home</span>` : "";

    const title = cfg.title ? `<div class="hdr">${esc(cfg.title)}</div>` : "";
    this.shadowRoot.innerHTML = `${this._style()}<ha-card>${title}
      <div class="wrap">
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Power over time">
          ${yTicks}${xTicks}${areas}${homePath}
          <line class="guide" style="display:none" x1="0" x2="0" y1="${T}" y2="${T + ph}"></line>
          <rect class="hit" x="${L}" y="${T}" width="${pw}" height="${ph}" fill="transparent"></rect>
        </svg>
        <div class="tip"></div>
      </div>
      <div class="legend">${legend}${homeLegend}</div></ha-card>`;

    // hover
    const svg = this.shadowRoot.querySelector("svg");
    const hit = this.shadowRoot.querySelector(".hit");
    const guide = this.shadowRoot.querySelector(".guide");
    const tip = this.shadowRoot.querySelector(".tip");
    const wrap = this.shadowRoot.querySelector(".wrap");
    if (!svg || !hit || !guide || !tip || !wrap) return;

    const suffix = (nd, v) =>
      nd.kind === "grid" ? (v >= 0 ? " import" : " export") : nd.kind === "battery" ? (v >= 0 ? " discharge" : " charge") : "";

    const show = (ev) => {
      const rect = svg.getBoundingClientRect();
      const px = ((ev.clientX - rect.left) / rect.width) * W;
      const i = Math.max(0, Math.min(n - 1, Math.round(((px - L) / pw) * span)));
      const gx = x(i);
      guide.setAttribute("x1", gx);
      guide.setAttribute("x2", gx);
      guide.style.display = "";
      let rows = nodes
        .map((nd) => {
          const v = nd.v[i];
          const val = Number.isNaN(v) ? "—" : `${fmtPower(v)}${suffix(nd, v)}`;
          const col = !Number.isNaN(v) && v < 0 ? nd.negColor : nd.posColor;
          return `<div class="r"><span><i class="chip" style="background:${col}"></i> ${esc(nd.label)}</span><b>${val}</b></div>`;
        })
        .join("");
      if (cfg.show_home) {
        rows += `<div class="r"><span><i class="chip home"></i> Home</span><b>${Number.isNaN(homeV[i]) ? "—" : fmtPower(homeV[i])}</b></div>`;
      }
      tip.innerHTML = `<div class="t">${esc(this._fmtTime(times[i]))}</div>${rows}`;
      tip.style.display = "block";
      const wr = wrap.getBoundingClientRect();
      const cx = (gx / W) * rect.width + (rect.left - wr.left);
      const tw = tip.offsetWidth || 180;
      tip.style.left = `${cx + 12 + tw > wr.width ? Math.max(0, cx - 12 - tw) : cx + 12}px`;
      tip.style.top = "8px";
    };
    const hide = () => {
      guide.style.display = "none";
      tip.style.display = "none";
    };
    hit.addEventListener("pointermove", show);
    hit.addEventListener("pointerdown", show);
    hit.addEventListener("pointerleave", hide);
  }
}

registerCard("energy-power-graph-card", EnergyPowerGraphCard, "Better Energy: Power Graph",
  "Stacked power history with drag-to-select energy estimates from the Energy dashboard." );



/*
 * Energy Power Graph Card
 * Drag-to-select energy integration add-on
 *
 * Paste at the END of the original JS file.
 */

(() => {
  const Card = customElements.get("energy-power-graph-card");
  if (!Card || Card.prototype._energyRangeInstalled) return;

  Card.prototype._energyRangeInstalled = true;

  const originalRender = Card.prototype._render;

  Card.prototype._render = function (...args) {
    originalRender.apply(this, args);

    if (!this._data || !this.isConnected) return;

    const root = this.shadowRoot;
    const svg = root.querySelector("svg");
    const hit = root.querySelector(".hit");
    const card = root.querySelector("ha-card");
    const tip = root.querySelector(".tip");
    const guide = root.querySelector(".guide");

    if (!svg || !hit || !card) return;

    const { times, nodes } = this._data;
    const n = times.length;
    if (n < 2) return;

    const t0 = times[0];
    const bucket = times[1] - times[0];
    const tEnd = times[n - 1];

    const L = 48;
    const W = 640;
    const R = 12;
    const T = 12;
    const H = 300;
    const B = 26;
    const pw = W - L - R;
    const ph = H - T - B;

    const style = document.createElement("style");
    style.textContent = `
      .energy-range-highlight {
        fill: var(--primary-color, #03a9f4);
        fill-opacity: 0.17;
        stroke: var(--primary-color, #03a9f4);
        stroke-width: 1.5;
        pointer-events: none;
      }

      .energy-integral-panel {
        margin-top: 12px;
        padding: 12px;
        border: 1px solid var(--divider-color);
        border-radius: 8px;
        color: var(--primary-text-color);
        font-size: 13px;
      }

      .energy-integral-title {
        font-size: 15px;
        font-weight: 600;
        margin-bottom: 5px;
      }

      .energy-integral-period {
        color: var(--secondary-text-color);
        font-size: 12px;
        margin-bottom: 10px;
      }

      .energy-integral-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        padding: 4px 0;
      }

      .energy-integral-label {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
      }

      .energy-integral-dot {
        width: 10px;
        height: 10px;
        flex-shrink: 0;
        border-radius: 2px;
      }

      .energy-integral-value {
        font-weight: 600;
        white-space: nowrap;
      }

      .energy-integral-note {
        color: var(--secondary-text-color);
        font-size: 11px;
        margin-top: 9px;
      }

      .energy-integral-panel[hidden] {
        display: none;
      }

      .hit {
        cursor: crosshair;
        touch-action: none;
      }
    `;
    root.appendChild(style);

    const selection = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "rect"
    );

    selection.setAttribute(
      "class",
      "energy-range-highlight"
    );
    selection.setAttribute("y", T);
    selection.setAttribute("height", ph);
    selection.style.display = "none";

    svg.insertBefore(selection, hit);
    
    const panel = tip;

    
    const positionEnergyTip = (start, end) => {
      if (!panel) return;
    
      panel.style.display = "block";
      panel.style.left = "-16px";
      panel.style.top = "8px";
      panel.style.minWidth = "220px";
      panel.style.maxWidth = "300px";
    };


    const clamp = (x, a, b) =>
      Math.max(a, Math.min(b, x));

    const timeAt = (event) => {
      const rect = svg.getBoundingClientRect();

      const x =
        (event.clientX - rect.left) *
        W / rect.width;

      return t0 +
        clamp((x - L) / pw, 0, 1) *
        (tEnd - t0);
    };

    const xAt = (time) =>
      L + (time - t0) /
      (tEnd - t0) * pw;

    const formatEnergy = (wh) => {
      const kwh = wh / 1000;
      return kwh.toFixed(
        Math.abs(kwh) < 10 ? 3 : 2
      ) + " kWh";
    };

    const formatTime = (time) => {
      if (typeof this._fmtTime === "function") {
        return this._fmtTime(time);
      }
      return new Date(time).toLocaleString();
    };

    const escapeHTML = (value) =>
      String(value).replace(
        /[&<>"']/g,
        c => ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;"
        })[c]
      );

    // Integrate sampled power over overlapping
    // time buckets. Output is Wh.
    const integrate = (values, start, end, filter) => {
      let wh = 0;
      let covered = 0;

      for (let i = 0; i < n; i++) {
        const a = Math.max(start, times[i]);
        const b = Math.min(
          end,
          times[i] + bucket,
          Date.now()
        );

        if (b <= a) continue;

        const v = values[i];
        if (!Number.isFinite(v)) continue;

        const hours = (b - a) / 3600000;
        covered += b - a;

        if (!filter || filter(v)) {
          wh += v * hours;
        }
      }

      return { wh, covered };
    };

    const clear = () => {
      this._energyRange = null;
      selection.style.display = "none";
      panel.hidden = true;
      panel.style.display = "none";
      panel.innerHTML = "";
      if (tip) tip.style.display = "none";
      if (guide) guide.style.display = "none";
    };

    const draw = (startTime, endTime, save = false) => {
      const start = clamp(
        Math.min(startTime, endTime),
        t0, tEnd
      );
      const end = clamp(
        Math.max(startTime, endTime),
        t0, tEnd
      );

      if (end <= start) return;

      selection.setAttribute("x", xAt(start));
      selection.setAttribute(
        "width",
        Math.max(0, xAt(end) - xAt(start))
      );
      selection.style.display = "";

      if (tip) tip.style.display = "none";
      if (guide) guide.style.display = "none";

      const duration = end - start;
      let minimumCoverage = 1;
      let rows = "";

      const addRow = (name, wh, color) => {
        rows += `
          <div class="energy-integral-row">
            <span class="energy-integral-label">
              <i class="energy-integral-dot"
                 style="background:${color}"></i>
              ${escapeHTML(name)}
            </span>
            <span class="energy-integral-value">
              ${formatEnergy(wh)}
            </span>
          </div>
        `;
      };

      let homeValues = new Float64Array(n);
      let homeCoverage = new Uint8Array(n);

      for (const nd of nodes) {
        for (let i = 0; i < n; i++) {
          if (Number.isFinite(nd.v[i])) {
            homeValues[i] += nd.v[i];
            homeCoverage[i]++;
          }
        }

        // Coverage is based on all valid samples.
        const coverage = integrate(
          nd.v, start, end
        ).covered / duration;

        minimumCoverage = Math.min(
          minimumCoverage,
          coverage
        );

        if (nd.kind === "solar") {
          const e = integrate(
            nd.v, start, end, v => v > 0
          );
          addRow(
            nd.label,
            e.wh,
            nd.posColor
          );
        } else {
          const positive = integrate(
            nd.v, start, end, v => v > 0
          );

          const negative = integrate(
            nd.v, start, end, v => v < 0
          );

          if (nd.kind === "grid") {
            addRow(
              nd.label + " import",
              positive.wh,
              nd.posColor
            );
            addRow(
              nd.label + " export",
              -negative.wh,
              nd.negColor
            );
          } else {
            addRow(
              nd.label + " discharge",
              positive.wh,
              nd.posColor
            );
            addRow(
              nd.label + " charge",
              -negative.wh,
              nd.negColor
            );
          }
        }
      }

      if (this._config.show_home) {
        for (let i = 0; i < n; i++) {
          if (homeCoverage[i] !== nodes.length) {
            homeValues[i] = NaN;
          }
        }

        const e = integrate(
          homeValues, start, end
        );

        minimumCoverage = Math.min(
          minimumCoverage,
          e.covered / duration
        );

        addRow(
          "Home net (signed)",
          e.wh,
          "var(--primary-text-color)"
        );
      }

      const durationHours =
        (duration / 3600000).toFixed(2);

      const warning = minimumCoverage < 0.999
        ? `<div class="energy-integral-note">
             Some data is missing.
             Minimum coverage:
             ${Math.round(minimumCoverage * 100)}%.
           </div>`
        : "";

      panel.innerHTML = `
        <div class="energy-integral-title">
          Energy over selected period
        </div>
        <div class="energy-integral-period">
          ${escapeHTML(formatTime(start))}
          –
          ${escapeHTML(formatTime(end))}
          (${durationHours} h)
        </div>
        ${rows}
        ${warning}
        <div class="energy-integral-note">
          Drag again to select another interval.
          Click anywhere to clear.
        </div>
      `;

      panel.hidden = positionEnergyTip(start, end);

      if (save) {
        this._energyRange = { start, end };
      }
    };

    // Restore selection after a data refresh.
    if (this._energyRange) {
      const { start, end } = this._energyRange;

      if (start < tEnd && end > t0) {
        draw(start, end, true);
      } else {
        clear();
      }
    }

    let drag = null;

    // Capture events before the original
    // hover handlers so dragging works correctly.
    hit.addEventListener("pointerdown", ev => {
      if (ev.button !== 0) return;

      ev.preventDefault();
      ev.stopImmediatePropagation();

      drag = {
        id: ev.pointerId,
        start: timeAt(ev),
        x: ev.clientX
      };

      hit.setPointerCapture(ev.pointerId);

      if (tip) tip.style.display = "none";
      if (guide) guide.style.display = "none";
    }, true);

    hit.addEventListener("pointermove", ev => {
      if (drag && ev.pointerId === drag.id) {
        ev.stopImmediatePropagation();

        if (Math.abs(ev.clientX - drag.x) >= 4) {
          draw(drag.start, timeAt(ev));
        }
      } else if (this._energyRange) {
        ev.stopImmediatePropagation();
      }
    }, true);

    hit.addEventListener("pointerup", ev => {
      if (!drag || ev.pointerId !== drag.id) return;

      ev.preventDefault();
      ev.stopImmediatePropagation();

      const d = drag;
      drag = null;

      if (hit.hasPointerCapture(ev.pointerId)) {
        hit.releasePointerCapture(ev.pointerId);
      }

      if (Math.abs(ev.clientX - d.x) >= 4) {
        draw(d.start, timeAt(ev), true);
      } else {
        clear();
      }
    }, true);

    hit.addEventListener("pointercancel", ev => {
      if (!drag) return;

      ev.stopImmediatePropagation();
      drag = null;

      if (this._energyRange) {
        draw(
          this._energyRange.start,
          this._energyRange.end,
          true
        );
      } else {
        clear();
      }
    }, true);

    // Click anywhere outside the plot to clear.
    // Install one document listener per card.
    if (!this._energyOutsideHandler) {
      this._energyOutsideHandler = ev => {
        if (!this._energyRange) return;

        const currentHit =
          this.shadowRoot.querySelector(".hit");

        if (
          currentHit &&
          ev.composedPath().includes(currentHit)
        ) return;

        this._energyRange = null;

        const currentSelection =
          this.shadowRoot.querySelector(
            ".energy-range-highlight"
          );

        const currentPanel =
          this.shadowRoot.querySelector(
            ".energy-integral-panel"
          );

        if (currentSelection) {
          currentSelection.style.display = "none";
        }

        const currentTip =
          this.shadowRoot.querySelector(".tip");
        
        if (currentTip) {
          currentTip.style.display = "none";
          currentTip.innerHTML = "";
        }
      };

      document.addEventListener(
        "pointerdown",
        this._energyOutsideHandler,
        true
      );
    }
  };
})();
