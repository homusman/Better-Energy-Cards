import { loadObservedHistory } from "./observed-history.js";
import { prepareHindsight, capacityFromEnergy, summarizeHindsight } from "./hindsight-model.js";
import { startHindsight, hindsightCache } from "./hindsight-client.js";
import { sourceKey, loadSavings, summarizeSavings } from "./energy-savings.js";
import { historyMode, energyBuckets, energyConnections, bucketValues, discoverEnergyStarts, fillBeforeFirstData, discoverEnergyGaps, fillLongEnergyGaps } from "./energy-history.js";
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
 *   date_picker: true      # native day/week/month/year/custom range selection
 *   render_mode: auto      # short ranges: power; longer ranges: energy
 *   hours: 24              # legacy rolling window when date_picker is false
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

const niceStep = (range, minimum = 100) => {
  const raw = Math.max(range, minimum) / 5;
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
    this._disconnectDates();
    this._cancelHindsight?.();
    this._generation = (this._generation ?? 0) + 1;
    this._loading = false;
    this._engLoading = false;
    this._config = {
      hours: 24,
      refresh_minutes: 2,
      show_home: true,
      show_soc: true,
      show_savings: true,
      date_picker: config.hours === undefined,
      render_mode: "auto",
      assume_zero_gap_hours: 24,
      invert_grid: false,
      invert_battery: false,
      ...config,
    };
    this._preferencesKey="better-energy-graph:"+JSON.stringify([config.visibility_key || "",config.title || "",config.collection_key || "energy_better_graph",config.hours || "calendar"]);
    let saved={};try {saved=JSON.parse(localStorage.getItem(this._preferencesKey) || "{}");}catch {}
    this._hidden=new Set(Array.isArray(saved.hidden) ? saved.hidden.filter(x=>typeof x==="string") : []);
    this._investments=saved.costs && typeof saved.costs==="object" ? saved.costs : {};
    this._savingsCurtail=saved.curtail===true;
    this._savingsMethod=["order","hindsight"].includes(saved.method) ? saved.method : "marginal";
    this._hindsightSettings=saved.hindsight && typeof saved.hindsight==="object" ? saved.hindsight : {};
    this._savingsOrder=Array.isArray(saved.order) ? saved.order.filter(x=>typeof x==="string") : [];
    this._data = null;
    this._range = null;
    this._mode = this._config.render_mode;
    this._bucketMode=this._config.energy_bucket || "auto";
    this._rangeMode=this._config.range_mode || (this._config.date_picker ? "calendar" : "rolling");
    this._rollingHours=Number(this._config.last_hours || this._config.hours || 24);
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
    this._setupDates();
    clearInterval(this._refreshTimer);
    this._refreshTimer = setInterval(() => { if (this._hass) this.hass = this._hass; }, 15000);
    if (this._hass) this.hass = this._hass;
  }

  disconnectedCallback() {
    this._disconnectDates();
    this._cancelHindsight();
    clearInterval(this._refreshTimer);
    this._refreshTimer = undefined;
    if (this._energyOutsideHandler) {
      document.removeEventListener("pointerdown", this._energyOutsideHandler, true);
      this._energyOutsideHandler = null;
    }
    this._energyRange = null;
    clearTimeout(this._hoverHideTimer);
    if (this.shadowRoot.querySelector(".tip")) this.shadowRoot.querySelector(".tip").style.display = "none";
  }

  set hass(hass) {
    this._hass = hass;
    if (!hass || !this._config || !this.isConnected) return;
    if (this._dateCard) this._dateCard.hass = hass;
    this._setupDates();
    if (this._config.date_picker && this._rangeMode !== "rolling" && !this._range) return;
    if (!this._loading && !this._hindsightState?.running && Date.now() - this._at > this._config.refresh_minutes * 60000) this._load();
  }

  // Keep the stock picker mounted while chart content refreshes, so its popup stays open.
  _setBody(html) {
    if (!this._calendarHost) {
      this.shadowRoot.innerHTML = '<div class="calendar"></div><div class="plot-content"></div>';
      this._calendarHost = this.shadowRoot.querySelector(".calendar");
    }
    this.shadowRoot.querySelector(".plot-content").innerHTML = html;
    this._calendarHost.hidden = !this._config?.date_picker || this._rangeMode === "rolling";
  }

  _disconnectDates() {
    this._dateToken = (this._dateToken || 0) + 1;
    clearInterval(this._datePoll);
    this._datePoll = null;
    this._dateUnsub?.();
    this._dateUnsub = null;
    this._dateCollection = null;
    this._dateCard?.remove();
    this._dateCard = null;
    this._dateStarting = false;
  }

  async _setupDates() {
    if (!this.isConnected || !this._hass || !this._config?.date_picker || this._dateStarting || this._dateCard) return;
    this._dateStarting = true;
    const token = this._dateToken;
    try {
      if (typeof window.loadCardHelpers !== "function") throw new Error("Home Assistant's date picker could not be loaded. Reload the dashboard, or set date_picker: false for rolling power history.");
      const helpers = await window.loadCardHelpers();
      if (!this.isConnected || token !== this._dateToken) return;
      const key = this._config.collection_key || "energy_better_graph";
      const mount = (previous) => {
        const picker=helpers.createCardElement({type:"energy-date-selection",collection_key:key,disable_compare:true});
        picker.hass=this._hass;
        picker.addEventListener("click",event=>{
          const nowLabel=this._hass.localize?.("ui.panel.lovelace.components.energy_period_selector.now") || "Now";
          if (event.composedPath().some(node=>["ha-button","ha-icon-button"].includes(node.localName) && (node.label===nowLabel || node.getAttribute?.("aria-label")===nowLabel || node.textContent?.trim()===nowLabel))) {
            event.preventDefault();event.stopPropagation();this._goNow();
          }
        },true);
        picker.addEventListener("ll-rebuild",event=>{
          event.stopPropagation();
          if (this.isConnected && token===this._dateToken) mount(picker);
        });
        picker.addEventListener("ll-upgrade",()=>{picker.hass=this._hass;});
        this._dateCard=picker;
        if (previous?.parentNode) previous.replaceWith(picker); else this._calendarHost.append(picker);
      };
      mount();
      const read = () => {
        const collection=this._hass.connection?.[`_${key}`];
        if (!collection) return;
        if (collection !== this._dateCollection) {
          this._dateUnsub?.();
          this._dateCollection=collection;
          this._dateUnsub=collection.subscribe?.(() => this._readDateRange(collection));
        }
        this._readDateRange(collection);
      };
      read();
      // Read selection immediately while HA's shared collection fetch is pending.
      this._datePoll=setInterval(read,500);
    } catch (error) {
      if (token === this._dateToken) this._message(error.message);
    } finally {
      if (token === this._dateToken) this._dateStarting=false;
    }
  }

  _readDateRange(collection) {
    const start=Number(collection.start || collection.state?.start);
    const selectedEnd=Number(collection.end || collection.state?.end);
    // HA's end is inclusive, while our fetch/plot intervals are half open.
    const today=Number(localDayStart(Date.now(),this._tz()));
    const end=Number.isFinite(selectedEnd) && selectedEnd>start ? selectedEnd+1 : Number(localDayStart(today+36*3600000,this._tz()));
    if (!Number.isFinite(start) || end<=start) return;
    const key=`${start}:${end}`;
    this._calendarRange={start,end,key};
    if (this._rangeMode === "rolling" || key===this._range?.key) return;
    this._range={start,end,key};
    this._generation++;
    this._loading=false;
    this._at=0;
    this._load();
  }

  _toolbar() {
    return `<div class="history-toolbar"><div class="range-controls"><button type="button" aria-label="Now">Now</button><label>Range <select aria-label="History range">${this._config.date_picker ? '<option value="calendar">Calendar</option>' : '<option value="calendar">Today</option>'}<option value="rolling">Last N hours</option></select></label>${this._rangeMode === "rolling" ? `<label>Hours <input aria-label="Last hours" type="number" min="1" max="744" step="1" value="${this._rollingHours}"></label>` : ""}</div><div class="view-controls"><label>View <select aria-label="History view"><option value="auto">Auto</option><option value="power">Power</option><option value="energy">Energy</option></select></label><label>Energy buckets <select aria-label="Energy bucket size"><option value="auto">Auto</option><option value="hour">Hourly</option><option value="day">Daily</option><option value="week">Weekly</option><option value="month">Monthly</option></select></label></div></div><div class="history-caption">${this._data?.energy ? `Energy · ${this._data.period} buckets · kWh` : "Power · W / kW"}</div>`;
  }

  _goNow() {
    const start=Number(localDayStart(Date.now(),this._tz()));
    const end=Number(localDayStart(start+36*3600000,this._tz()));
    this._rangeMode="calendar";
    this._mode="power";
    this._bucketMode="auto";
    this._range=this._calendarRange={start,end,key:`${start}:${end}`};
    const key=this._config.collection_key || "energy_better_graph";
    const collection=this._dateCollection || this._hass.connection?.[`_${key}`];
    collection?.setPeriod?.(new Date(start),new Date(end-1));
    collection?.refresh?.()?.catch?.(()=>{});
    this._generation++;this._loading=false;this._load();
  }

  _wireToolbar() {
    const root=this.shadowRoot;
    root.querySelector('[aria-label="Now"]')?.addEventListener("click",()=>this._goNow());
    const reload=()=>{this._generation++;this._loading=false;this._load();};
    const view=root.querySelector('[aria-label="History view"]');
    if (!view) return;
    view.value=this._mode;
    view.addEventListener("change",()=>{this._mode=view.value;reload();});
    const bucket=root.querySelector('[aria-label="Energy bucket size"]');
    bucket.value=this._bucketMode;
    bucket.addEventListener("change",()=>{
      this._bucketMode=bucket.value;
      if (bucket.value !== "auto") this._mode="energy";
      reload();
    });
    const range=root.querySelector('[aria-label="History range"]');
    range.value=this._rangeMode;
    range.addEventListener("change",()=>{
      this._rangeMode=range.value;
      this._range=this._rangeMode === "calendar" ? this._calendarRange : null;
      if (this._rangeMode === "calendar" && !this._config.date_picker) {this._goNow();return;}
      this._calendarHost.hidden=this._rangeMode === "rolling" || !this._config.date_picker;
      if (this._rangeMode === "calendar" && !this._range) {this._message("Loading selected calendar range…");return;}
      reload();
    });
    const hours=root.querySelector('[aria-label="Last hours"]');
    hours?.addEventListener("change",()=>{
      if (!hours.checkValidity()) {hours.reportValidity();return;}
      this._rollingHours=Number(hours.value);reload();
    });
  }

  async _loadEnergy(prefs, range, period, generation) {
    const nodes=energyConnections(prefs);
    if (!nodes.length) throw new Error("Select energy counters for your sources in Energy dashboard settings.");
    const buckets=energyBuckets(range.start,range.end,period,this._tz());
    if (buckets.length>2000) throw new Error("Too many energy buckets. Choose a larger bucket size or a shorter range.");
    const ids=[...new Set(nodes.flatMap(n=>n.energyIds))];
    const stats=await this._hass.callWS({type:"recorder/statistics_during_period", start_time:new Date(range.start).toISOString(), end_time:new Date(Math.min(range.end,Date.now())).toISOString(), statistic_ids:ids, period:period === "week" ? "day" : period, types:["change"], units:{energy:"kWh"}});
    if (generation!==this._generation) return;
    const connection=this._hass.connection || this._hass.callWS;
    if (connection!==this._energyStartConnection || this._energyStartPolicy!==this._config.assume_zero_gap_hours) {
      this._energyStartConnection=connection;
      this._energyStartPolicy=this._config.assume_zero_gap_hours;
      this._energyStartCache=new Map();
    }
    const starts=await discoverEnergyStarts(this._hass,ids,this._energyStartCache);
    if (generation!==this._generation) return;
    const availability=await discoverEnergyGaps(this._hass,ids,range,starts,this._config.assume_zero_gap_hours);
    if (generation!==this._generation) return;
    const raw=Object.fromEntries(ids.map(id=>[id,bucketValues(stats?.[id],buckets)]));
    const assumed=Object.fromEntries(ids.map(id=>{
      const before=fillBeforeFirstData(raw[id],buckets,starts[id]);
      const long=fillLongEnergyGaps(raw[id],buckets,availability.gaps[id] || []);
      return [id,Uint8Array.from(before,(value,i)=>value || long[i])];
    }));
    const counts={};
    for (const node of nodes) {
      const index=counts[node.kind] ??= new Map();
      if (!index.has(node.sourceIndex)) index.set(node.sourceIndex,index.size);
      node.idx=index.get(node.sourceIndex);
      node.key=sourceKey(prefs.energy_sources[node.sourceIndex])+":"+node.direction;
      node.sourceLabel=node.label;
      node.label=`${node.label} ${node.direction}`;
      node.assumedZero=Uint8Array.from(buckets,(_,i)=>node.energyIds.some(id=>assumed[id][i]) ? 1 : 0);
      node.v=Float64Array.from(buckets,(_,i)=>node.energyIds.every(id=>Number.isFinite(raw[id][i])) ? node.sign*node.energyIds.reduce((sum,id)=>sum+raw[id][i],0) : NaN);
      const base=node.kind==="solar" ? BASE.solar : node.kind==="grid" ? (node.sign>0 ? BASE.gridIn : BASE.gridOut) : node.kind==="home" ? ["--primary-text-color","#777"] : (node.sign>0 ? BASE.battOut : BASE.battIn);
      node.posColor=node.negColor=shade(cssVar(base),node.idx);
    }
    if (this._config.show_home && !nodes.some(n=>n.kind==="home")) {
      const v=Float64Array.from(buckets,(_,i)=>nodes.every(n=>Number.isFinite(n.v[i])) ? -nodes.reduce((sum,n)=>sum+n.v[i],0) : NaN);
      const assumedZero=Uint8Array.from(buckets,(_,i)=>nodes.some(node=>node.assumedZero?.[i]) ? 1 : 0);
      nodes.push({key:"home",kind:"home",label:"Home (balance)",v,assumedZero,posColor:"var(--primary-text-color)",negColor:"var(--primary-text-color)"});
    }
    const seen={};
    for (const node of nodes) {const name=node.label; seen[name]=(seen[name]||0)+1; if (seen[name]>1) node.label=`${name} ${seen[name]}`;}
    let savings;
    if (this._config.show_savings) {
      try {savings=await loadSavings(this._hass,prefs,range,{starts,gaps:availability.gaps});savings.powerSources=this._derive(prefs);}catch(error){savings={error:"Cost data unavailable: "+(error?.message || error?.code || "request failed")};}
      if(generation!==this._generation) return;
    }
    this._data={savings,times:buckets.map(b=>b.start),nodes,t0:range.start,tEnd:range.end,buckets,energy:true,period,availability:ids.map(id=>({id,...this._energyStartCache.get(id),gaps:(availability.gaps[id] || []).filter(g=>g.end>range.start && g.start<range.end).length,gapError:availability.error,assumedBuckets:[...assumed[id]].filter(Boolean).length}))};
    this._at=Date.now();
    this._render();
  }

  _availabilityDiagnostics() {
    if (!this._data?.energy) return "";
    const rows=(this._data.availability || []).map(item=>`<div class="availability-source"><b>${esc(item.id)}</b><div>First record: ${Number.isFinite(item.first) ? esc(this._fmtTime(item.first)) : "Unknown"}</div><div>Long gaps in range: ${item.gaps || 0}; buckets using assumptions: ${item.assumedBuckets || 0}</div><div>Gap policy: ${this._config.assume_zero_gap_hours>0 ? `assume zero after ${this._config.assume_zero_gap_hours} hours` : "disabled"}</div><div>${esc(item.gapError || item.reason || "No first-data result")}</div></div>`).join("");
    return `<details class="availability-diagnostics" ${this._availabilityOpen ? "open" : ""}><summary>Energy data diagnostics · v${VERSION}</summary>${rows}<button type="button" class="refresh-availability">Refresh data checks</button></details>`;
  }

  _visibilityControls(nodes,energy,cfg) {
    const groups=new Map();
    const add=(kind,label,key,chips,direction)=>{if(!groups.has(kind))groups.set(kind,[]);groups.get(kind).push({label,key,chips,direction});};
    for(const node of nodes) {
      if(node.kind==="battery") {
        for(const direction of ["discharge","charge"]) {
          if(energy && node.direction!==direction) continue;
          const color=direction==="discharge" ? node.posColor : node.negColor;
          add("battery",energy ? node.sourceLabel || node.label : node.label,energy ? this._seriesKey(node,true) : this._seriesKey(node,false)+":"+direction,`<i class="chip" style="background:${color}"></i>`,direction);
        }
      } else {
        const chips=energy || node.kind==="solar" ? `<i class="chip" style="background:${node.posColor}"></i>` : `<i class="chip" style="background:${node.posColor}"></i><i class="chip" style="background:${node.negColor}"></i>`;
        add(node.kind,node.label,this._seriesKey(node,energy),chips);
      }
    }
    if(!energy && cfg.show_home) add("home","Home","power:home",'<i class="chip home"></i>');
    if(!energy && cfg.show_soc) for(const node of nodes.filter(node=>node.soc)) add("soc",node.label,"soc:"+node.key,`<i class="chip soc" style="border-color:${node.posColor}"></i>`);
    const names={solar:"Solar",battery:"Battery",grid:"Grid",home:"Home",soc:"Battery SoC"};
    const children=items=>items.map(item=>`<label class="series-toggle"><input type="checkbox" data-series-key="${esc(item.key)}" ${this._visible(item.key) ? "checked" : ""}>${item.chips}${esc(item.label)}</label>`).join("");
    return ["solar","battery","grid","home","soc"].filter(kind=>groups.has(kind)).map(kind=>{
      const items=groups.get(kind),all=items.every(item=>this._visible(item.key));
      const content=kind==="battery" ? ["discharge","charge"].map(direction=>{
        const subset=items.filter(item=>item.direction===direction);
        if(!subset.length)return "";
        return `<div class="visibility-subgroup"><label class="group-toggle"><input type="checkbox" data-series-group="battery:${direction}" aria-label="Show all battery ${direction} series" ${subset.every(item=>this._visible(item.key)) ? "checked" : ""}>${direction==="charge" ? "Charge" : "Discharge"}</label><div class="group-items">${children(subset)}</div></div>`;
      }).join("") : children(items);
      return `<div class="visibility-group" data-kind="${kind}"><label class="group-toggle"><input type="checkbox" data-series-group="${kind}" aria-label="Show all ${names[kind]} series" ${all ? "checked" : ""}>${names[kind]}</label><div class="group-items ${kind==="battery" ? "battery-directions" : ""}">${content}</div></div>`;
    }).join("");
  }
  _visible(key) {return !this._hidden?.has(key);}
  _seriesKey(node,energy=this._data?.energy) {return `${energy ? "energy" : "power"}:${node.key || node.label}`;}
  _savePreferences() {
    try {localStorage.setItem(this._preferencesKey,JSON.stringify({hidden:[...this._hidden],method:this._savingsMethod,order:this._savingsOrder,costs:this._investments,curtail:this._savingsCurtail,hindsight:this._hindsightSettings}));}catch {}
  }
  _money(value) {return `${this._data?.savings?.currency || this._hass.config?.currency || "currency"} ${(Math.abs(value)<0.005 ? 0 : value).toFixed(2)}`;}
  _effectiveHindsightSettings() {
    const stored=this._hindsightSettings || {},assets=this._data?.savings?.assets || [];
    return {...stored,seconds:stored.seconds ?? 20,gapMode:stored.gapMode || "chunks",curtail:this._savingsCurtail,batteries:Object.fromEntries(assets.filter(a=>a.kind==="battery").map(asset=>{
      const config=stored.batteries?.[asset.key] || {};
      return [asset.key,{...config,capacity:config.capacity ?? capacityFromEnergy(asset,this._hass),efficiency:config.efficiency ?? 100}];
    }))};
  }
  _syncHindsight() {
    const data=this._data?.savings,settings=this._effectiveHindsightSettings();
    const stamp=JSON.stringify([settings,this._savingsOrder]);
    if(this._hindsightState?.data===data && this._hindsightState.stamp===stamp)return this._hindsightState;
    this._cancelHindsight();
    const state={data,stamp,settings,running:false,message:"Press Run to compute; results are cached in this page."};
    try {
      state.payload=prepareHindsight(data,settings,this._savingsOrder);
      if(state.payload){state.key=JSON.stringify(state.payload);state.result=hindsightCache(state.key);}
      if(state.result)state.message=`Cached result · ${(state.result.ms/1000).toFixed(2)} s solver time`;
    }catch(error){state.invalid=error.message;state.message=error.message;}
    this._hindsightState=state;return state;
  }
  _cancelHindsight() {
    this._hindsightRunId=(this._hindsightRunId || 0)+1;
    if(this._hindsightState?.timer)clearInterval(this._hindsightState.timer);
    this._hindsightJob?.cancel();this._hindsightJob=null;
    if(this._hindsightState?.running){this._hindsightState.running=false;this._hindsightState.message="Analysis cancelled";}
  }
  _updateHindsightStatus() {
    const state=this._hindsightState,element=this.shadowRoot.querySelector('.hindsight-status');
    if(element)element.textContent=state.message+(state.running ? ` · ${((performance.now()-state.started)/1000).toFixed(0)} s elapsed` : "");
  }
  async _runHindsight() {
    const state=this._syncHindsight();
    if(state.invalid || state.running)return;
    const runId=this._hindsightRunId=(this._hindsightRunId || 0)+1;
    if(state.result){state.message="Using cached result";this._render();return;}
    state.running=true;state.started=performance.now();state.message="Starting background solver";state.error=undefined;
    try {
      if(!state.data.observed) {
        state.message="Reading measured power and boundary SoC history";this._render();
        const observed=await loadObservedHistory(this._hass,state.data);
        if(this._hindsightState!==state || this._hindsightRunId!==runId || !state.running)return;
        state.data.observed=observed;
        state.payload=prepareHindsight(state.data,state.settings,this._savingsOrder);
        state.key=JSON.stringify(state.payload);
      }
      const job=startHindsight(state.payload,progress=>{
        if(this._hindsightState!==state || this._hindsightRunId!==runId)return;
        state.message=`${progress.step+1}/${progress.total}: ${progress.label}`;this._updateHindsightStatus();
      });
      this._hindsightJob=job;state.timer=setInterval(()=>this._updateHindsightStatus(),1000);this._render();
      const result=await job.promise;
      if(this._hindsightState!==state || this._hindsightRunId!==runId)return;
      state.result=result;hindsightCache(state.key,result);state.message=`Optimal · ${(result.ms/1000).toFixed(2)} s solver time`;
    }catch(error){if(this._hindsightState===state && this._hindsightRunId===runId){state.error=error.message;state.message=error.message;}}
    finally {
      if(this._hindsightRunId!==runId)return;
      clearInterval(state.timer);state.running=false;
      if(this._hindsightState===state){this._hindsightJob=null;if(this.isConnected)this._render();}
    }
  }
  _hindsightRows(start,end,controls) {
    const data=this._data?.savings,state=this._syncHindsight(),settings=state.settings;
    let form="";
    const field=(key,label,value,min,max,asset)=>`<label>${esc(label)}<input type="number" step="any" min="${min}" max="${max}" data-hindsight-field="${key}" ${asset ? `data-battery="${esc(asset)}"` : ""} value="${Number.isFinite(value) ? value : ""}" ${state.running ? "disabled" : ""}></label>`;
    if(controls) {
      form=`<div class="hindsight-settings">${(data?.assets || []).filter(asset=>asset.kind==="battery").map(asset=>{
        const config=settings.batteries[asset.key];
        return `<fieldset><legend>${esc(asset.label)}</legend>${field("capacity","Usable capacity (kWh)",config.capacity,0.01,10000,asset.key)}${field("charge","Charge limit (kW)",config.charge,0.001,1000,asset.key)}${field("discharge","Discharge limit (kW)",config.discharge,0.001,1000,asset.key)}${field("efficiency","Round-trip efficiency (%)",config.efficiency,50,100,asset.key)}</fieldset>`;
      }).join("")}<label>Missing data<select aria-label="Hindsight missing data"><option value="chunks" ${settings.gapMode==="chunks" ? "selected" : ""}>Optimise valid chunks separately</option><option value="strict" ${settings.gapMode==="strict" ? "selected" : ""}>Require continuous data</option></select></label><div class="history-note">Measured boundary SoC from Energy settings (as-of within one hour). No daily reset.</div>${field("seconds","Time limit per scenario (seconds)",settings.seconds,1,120)}${field("importFallback",`Missing import tariff fallback (${data?.currency || "currency"}/kWh, optional)`,settings.importFallback,-1000,1000)}${field("exportFallback",`Missing export tariff fallback (${data?.currency || "currency"}/kWh, optional)`,settings.exportFallback,-1000,1000)}<button type="button" class="hindsight-run" ${state.running || state.invalid ? "disabled" : ""}>Run rollback optimisation</button> <button type="button" class="hindsight-cancel" ${state.running ? "" : "disabled"}>Cancel</button><div class="hindsight-status" role="status">${esc(state.message)}</div></div><div class="history-note">Observed-envelope estimate; full-system cost is recorded. Default efficiency is 100%. Read Method and limitations.</div>`;
    }
    if(!state.result && controls && data?.assets)form+=`<div class="history-note">Installation order:</div>`+[...new Set([...this._savingsOrder.filter(key=>data.assets.some(a=>a.key===key)),...data.assets.map(a=>a.key)])].map((key,rank,order)=>{
      const asset=data.assets.find(a=>a.key===key);
      return `<div class="r"><span>${esc(asset.label)}</span><span><button type="button" data-move="${esc(key)}" data-step="-1" ${rank===0 || state.running ? "disabled" : ""}>↑</button><button type="button" data-move="${esc(key)}" data-step="1" ${rank===order.length-1 || state.running ? "disabled" : ""}>↓</button></span></div>`;
    }).join("");
    if(!state.result)return form+(controls ? "" : `<div class="history-note">${esc(state.running ? "Analysis running" : state.message)}</div>`);
    const result=state.result,summary=summarizeHindsight(result,start,end);
    if(!summary.covered)return form+'<div class="history-note">No optimised coverage for this bucket; its missing-data hours were excluded, not valued at zero.</div>';
    const rows=result.order.map((index,rank)=>{
      const asset=result.assets[index],cost=Number(this._investments[asset.key]),value=summary.values[index];
      const buttons=controls ? `<button type="button" data-move="${esc(asset.key)}" data-step="-1" ${rank===0 || state.running ? "disabled" : ""}>↑</button><button type="button" data-move="${esc(asset.key)}" data-step="1" ${rank===result.order.length-1 || state.running ? "disabled" : ""}>↓</button>` : "";
      const investment=controls ? `<div class="investment"><label>Installed cost<input type="number" min="0" max="1000000000" step="any" data-investment="${esc(asset.key)}" value="${cost>0 ? cost : ""}"></label>${cost>0 && summary.covered>=24 && value>0 ? `<small>${(cost/(value/summary.covered*8760)).toFixed(1)} years simple payback at this period's average; not a forecast</small>` : ""}</div>` : "";
      return `<div class="r saving-asset"><span>${buttons}${esc(asset.label)}</span><b>${esc(this._money(value))}</b></div>${investment}`;
    }).join("");
    const actualLabel=summary.actualEstimated ? "Recorded/replay grid cost" : "Recorded grid cost";
    const coverage=`${summary.covered} / ${summary.expected} complete hours · ${summary.chunks} independently bounded chunk${summary.chunks===1 ? "" : "s"}`;
    const excluded=summary.excluded.length ? `<details class="history-note gap-diagnostics"><summary>${summary.excluded.length} excluded hours — reasons</summary>${Object.entries(summary.excluded.reduce((out,hour)=>{out[hour.reason]=(out[hour.reason] || 0)+1;return out;},{})).map(([reason,count])=>`<div>${count} hours: ${esc(reason)}</div>`).join("")}<div>First excluded: ${esc(this._fmtTime(summary.excluded[0].start))}</div></details>` : "";
    const reconciliation=controls ? `<details class="history-note cost-reconciliation"><summary>Cost and energy reconciliation</summary><div class="r"><span>No-assets model cost</span><b>${esc(this._money(summary.baseline))}</b></div><div class="r"><span>Recorded hourly-net replay cost</span><b>${summary.proxyCovered===summary.covered ? esc(this._money(summary.proxy)) : "Unavailable"}</b></div><div>Combined saving = no-assets model cost minus recorded full-system cost. Device increments telescope between those scenarios; they are not added to the bill again.</div><table><thead><tr><th>Energy (kWh, covered hours)</th><th>Recorded</th><th>Power reference</th></tr></thead><tbody>${["import","export","charge","discharge"].map(key=>`<tr><td>${key}</td><td>${summary.recordedFlowCovered===summary.covered ? summary.recordedFlows[key].toFixed(2) : "—"}</td><td>${summary.flows[key].toFixed(2)}</td></tr>`).join("")}</tbody></table><div>Measured stored-energy change: ${(Math.abs(summary.flows.delta)<0.005 ? 0 : summary.flows.delta).toFixed(2)} kWh. Counterfactuals use each retained battery’s measured endpoint SoCs. Hourly power means can hide within-hour cycling. Negative increments are possible when a smaller optimised system beats recorded dispatch. The actual bill adjustment is shared across scenarios.</div></details>` : "";
    return form+`<div class="history-note">${coverage} · ${summary.assumedHours} with assumed-zero energy · ${summary.fallbackHours} with configured/explicit fallback tariffs. Rollback increments, not measured device savings.</div>${excluded}${rows}<div class="r class-total"><span>Combined saving</span><b>${esc(this._money(summary.total))}</b></div><div class="r"><span>${controls ? actualLabel+" (same covered hours)" : "Recorded cost"}</span><b>${summary.actualCovered===summary.covered ? esc(this._money(summary.actual)) : "Unavailable"}</b></div><div class="r"><span>${controls ? "Full-system cost (recorded reference)" : "Recorded reference"}</span><b>${esc(this._money(summary.full))}</b></div>${reconciliation}`;

  }
  _savingsRows(start,end,controls=false) {
    if(this._savingsMethod==="hindsight")return this._hindsightRows(start,end,controls);
    const data=this._data?.savings;
    if(!data) return "";
    const summary=summarizeSavings(data,start,end,this._savingsMethod,this._savingsOrder,this._savingsCurtail);
    if(summary.error) return `<div class="history-note">${esc(summary.error)}</div>`;
    if(!summary.covered) return `<div class="history-note">Savings unavailable: ${esc([...summary.reasons].join("; ") || "No completed hourly records")}</div>`;
    const ordered=[...data.assets].sort((a,b)=>{
      const rank=a=>{const i=this._savingsOrder.indexOf(a.key);return i<0 ? this._savingsOrder.length+data.assets.indexOf(a) : i;};return rank(a)-rank(b);
    });
    const rows=ordered.map((asset,rank)=>{
      const value=summary.values[data.assets.indexOf(asset)];
      const buttons=controls && this._savingsMethod==="order" ? `<button type="button" data-move="${esc(asset.key)}" data-step="-1" aria-label="Move ${esc(asset.label)} earlier" ${rank===0 ? "disabled" : ""}>↑</button><button type="button" data-move="${esc(asset.key)}" data-step="1" aria-label="Move ${esc(asset.label)} later" ${rank===ordered.length-1 ? "disabled" : ""}>↓</button>` : "";
      const cost=Number(this._investments[asset.key]);
      const payback=cost>0 && summary.covered>=24 && value>0 ? `At this period's average: ${(cost/(value/summary.covered*8760)).toFixed(1)} years simple payback` : cost>0 ? "Payback needs at least 24 covered hours and positive estimated savings" : "";
      const investment=controls ? `<div class="investment"><label>Installed cost (${esc(data.currency || "currency")}) <input type="number" min="0" max="1000000000" step="any" aria-label="Installed cost for ${esc(asset.label)}" data-investment="${esc(asset.key)}" value="${cost>0 ? cost : ""}" placeholder="Optional"></label>${payback ? `<small>${esc(payback)} · extrapolation, not a forecast</small>` : ""}</div>` : "";
      return `<div class="r saving-asset"><span>${buttons}${esc(asset.label)} <small>${controls ? asset.kind : ""}</small></span><b>${esc(this._money(value))}</b></div>${investment}`;
    }).join("");
    const rate=values=>values.length ? `${Math.min(...values).toFixed(4)}${Math.max(...values)!==Math.min(...values) ? " to "+Math.max(...values).toFixed(4) : ""}` : "unknown";
    const rates=!controls ? `<div class="history-note effective-rates">Rates per kWh (${esc(data.currency || "currency")}): import ${rate(summary.buyRates)}; export ${rate(summary.sellRates)}</div>` : "";
    return `<div class="history-note">${summary.complete ? "" : "Known subtotal only · "}${summary.covered.toFixed(0)} / ${summary.expected.toFixed(1)} hours covered${summary.fixed ? " · configured fixed tariff used" : ""}</div>${this._savingsCurtail ? '<div class="history-note">Hypothetical solar curtailment; recorded bill unchanged.</div>' : ""}${rates}${summary.assumedHours ? `<div class="history-note savings-assumption">Includes assumed-zero inputs in ${summary.assumedHours} covered hours: ${esc([...summary.assumed].join(", "))}</div>` : ""}${rows}<div class="r class-total"><span>${controls ? "Combined saving vs no solar/batteries" : "Combined saving"}</span><b>${esc(this._money(summary.total))}</b></div><div class="r"><span>Grid energy cost, covered hours</span><b>${esc(this._money(summary.actual))}</b></div>${summary.reasons.size ? `<div class="history-note">Excluded: ${esc([...summary.reasons].join("; "))}</div>` : ""}`;
  }
  _savingsPanel() {
    if(!this._data?.energy || !this._config.show_savings) return "";
    const data=this._data.savings;
    const sources=data?.buy ? `<details class="history-note"><summary>Cost data sources</summary>${["buy","sell"].map(side=>`<div>${side==="buy" ? "Import" : "Export"}: energy ${esc(data[side].id || "not configured")}; cost ${esc(data[side].cost || "not configured")}; historical price ${esc(data[side].price || "not configured")}; configured fixed price ${typeof data[side].fixed==="number" ? esc(data[side].fixed) : "not configured"}</div>`).join("")}</details>` : "";
    if(this._savingsMethod==="hindsight")return `<details class="savings-panel" open><summary>Observed-envelope rollback · local background solver</summary><label>Attribution <select aria-label="Savings attribution"><option value="marginal">Marginal: remove each asset</option><option value="order">Installation order: add each asset</option><option value="hindsight" selected>Observed-envelope rollback: installation order</option></select></label><label class="curtailment-option"><input type="checkbox" aria-label="Allow solar curtailment in replay" ${this._savingsCurtail ? "checked" : ""}>Allow economic solar curtailment in each optimised scenario</label>${this._savingsRows(this._data.t0,this._data.tEnd,true)}<details class="history-note"><summary>Method and limitations</summary>The full system uses its recorded grid cost, never a new optimum. Reduced systems optimise only within observed aggregate hourly battery charge/discharge, using historical measured power from Energy settings. Retained batteries can take over other batteries’ work within their capacity, power and efficiency limits. Each valid chunk uses measured endpoint SoCs; there is no midnight reset or energy transfer across gaps. Missing power, tariffs, cost or SoC is excluded or refused. Assumed-uncommissioned assets can fill missing power with zero, never replacing real readings. SoC must match the configured usable capacity scale; incompatible power/SoC/efficiency data can make a rollback infeasible. Hourly means miss within-hour cycling. Perfect knowledge selects useful observed work; no additional charging/discharging is invented. Negative increments are possible if a reduced system beats recorded dispatch. Optional curtailment applies only to counterfactuals; the full reference stays recorded. No wear costs, demand charges or historical capacity changes. Changing settings/order/history invalidates results.</details>${sources}</details>`;
    return `<details class="savings-panel" open><summary>Estimated savings · hourly replay</summary><label>Attribution <select aria-label="Savings attribution"><option value="marginal" ${this._savingsMethod==="marginal" ? "selected" : ""}>Marginal: remove each asset</option><option value="order" ${this._savingsMethod==="order" ? "selected" : ""}>Installation order: add each asset</option><option value="hindsight" ${this._savingsMethod==="hindsight" ? "selected" : ""}>Observed-envelope rollback: installation order</option></select></label><label class="curtailment-option"><input type="checkbox" aria-label="Allow solar curtailment in replay" ${this._savingsCurtail ? "checked" : ""}>Allow solar curtailment to avoid negative-price exports (hypothetical)</label>${this._savingsRows(this._data.t0,this._data.tEnd,true)}<details class="history-note"><summary>Method and limitations</summary><div>${this._savingsMethod==="marginal" ? "Each asset is compared with the full system minus that asset. Individual marginal values are not additive." : "Use arrows to set installation order. Incremental values sum to the combined saving."} Other assets retain their recorded behaviour, except optional solar curtailment in each comparison. Values use the tariffs, inferred household load and asset mix of the selected dates: they do not reconstruct earlier payback or a different tariff plan. Charging can save negative export costs, not just import costs; stored energy gets no future credit here. No battery re-optimisation, degradation, fixed charges or opening/closing stored-energy valuation. Optional installed costs give a simple payback extrapolation, not lifetime savings or a forecast. Hourly average tariffs and net energy can miss within-hour timing. Financial estimates use the same pre-first-record and prolonged-gap zero assumptions as energy, flagged in coverage. Hide/show affects plots only.</div></details>${sources}</details>`;
  }

  // ---------- Energy settings -> nodes ----------

  _derive(prefs) {
    const out = [];
    for (const src of prefs.energy_sources || []) {
      if (!["solar", "battery", "grid"].includes(src.type)) continue;
      out.push({ key:sourceKey(src), kind: src.type, name: src.name, terms: this._terms(src), socId:src.type === "battery" && typeof src.stat_soc === "string" ? src.stat_soc : undefined });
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
    this._cancelHindsight();
    this._loading = true;
    try {
      const prefs = await this._hass.callWS({ type: "energy/get_prefs" });
      if (generation !== this._generation) return;
      const hours = this._rangeMode === "rolling" ? this._rollingHours : Math.min(744,Math.max(1,Number(this._config.hours)||24));
      const range=this._rangeMode === "rolling" ? {start:Date.now()-hours*3600000,end:Date.now()} : this._range || {start:Date.now()-hours*3600000,end:Date.now()};
      const chosen=historyMode(range.start,range.end,this._mode);
      if (chosen.mode==="energy") {
        await this._loadEnergy(prefs,range,this._bucketMode === "auto" ? chosen.period : this._bucketMode,generation);
        if (generation===this._generation) this._loading=false;
        return;
      }
      if (range.end-range.start > 62*86400000) throw new Error("Select Energy or Auto for ranges longer than 62 days.");
      const nodes = this._derive(prefs);
      if (!nodes.length) throw new Error("No solar, grid or battery sources in the Energy settings.");
      if (!nodes.some(node => node.terms.length)) throw new Error("Select power sensors for your sources in Energy dashboard settings.");

      const period = (range.end-range.start)>48*3600000 ? "hour" : "5minute";
      const bucket = period === "hour" ? 3600000 : 300000;
      const now = Math.min(range.end,Date.now());
      const t0 = Math.floor(range.start / bucket) * bucket;
      const n = Math.max(1,Math.ceil((now-t0)/bucket));
      const times = Array.from({ length: n }, (_, i) => t0 + i * bucket);

      const ids = [...new Set(nodes.flatMap(node => [...node.terms.map(term=>term.id),...(this._config.show_soc && node.socId ? [node.socId] : [])]))];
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
        if (this._config.show_soc && nd.socId) nd.soc=Float64Array.from(raw[nd.socId] || new Float64Array(n).fill(NaN),value=>Number.isFinite(value) && value>=0 && value<=100 ? value : NaN);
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
      this._data = { times, nodes, t0, tEnd:range.end };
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
          end_time:new Date(t0+n*bucket).toISOString(),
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
        if (i >= 0 && i < n && Number.isFinite(r.mean)) out[id][i] = r.mean * f[id];
      }
    }

    if (missing.length) {
      try {
        const hist =
          (await this._hass.callWS({
            type: "history/history_during_period",
            start_time: new Date(t0).toISOString(),
            end_time: new Date(Math.min(Date.now(),t0+n*bucket)).toISOString(),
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
              v: Number.isFinite(parseFloat(r.s ?? r.state)) ? parseFloat(r.s ?? r.state) : NaN,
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
      .soc-line{fill:none;stroke-width:1.8;stroke-dasharray:3 3}
      .chip.soc{width:14px;height:0;border-radius:0;border-top:2px dashed;background:none}
      .home{fill:none;stroke:var(--primary-text-color);stroke-width:1.5;stroke-dasharray:4 3}
      .guide{stroke:var(--primary-text-color);stroke-width:1;opacity:.5}
      .legend{display:flex;flex-wrap:wrap;gap:6px 16px;padding-top:8px;font-size:12px;color:var(--primary-text-color)}
      .legend span{display:inline-flex;align-items:center;gap:6px}
      .chip{width:10px;height:10px;border-radius:2px;display:inline-block}
      .chip.home{width:14px;height:0;border-radius:0;border-top:2px dashed var(--primary-text-color);background:none}
      .tip{position:absolute;pointer-events:none;display:none;z-index:2;min-width:160px;padding:8px 10px;font-size:12px;
        background:var(--card-background-color,#fff);color:var(--primary-text-color);
        border:1px solid var(--divider-color);border-radius:8px;box-shadow:0 2px 8px rgba(0,0,0,.25)}
      .legend{display:block!important}
      .visibility-group{display:grid;grid-template-columns:100px minmax(0,1fr);gap:8px;margin:6px 0;align-items:start}
      .battery-directions{display:block!important}
      .visibility-subgroup{display:grid;grid-template-columns:82px minmax(0,1fr);gap:8px;margin-bottom:6px}
      .visibility-group[data-kind="battery"]{grid-template-columns:75px minmax(0,1fr)}
      .group-toggle{display:flex;align-items:center;gap:4px;font-weight:600}
      .group-toggle input{margin:0;width:14px;height:14px}
      .group-items{display:flex;flex-wrap:wrap;gap:5px 12px;min-width:0}
      .hover-columns{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px}
      .hover-columns section{min-width:0;overflow-wrap:anywhere}
      .hover-columns .r{align-items:start!important;gap:4px!important}
      .hover-columns .r b{margin-left:4px!important;white-space:nowrap}
      .tip:has(.hover-columns){width:580px;box-sizing:border-box}
      .hover-savings{border-left:1px solid var(--divider-color);padding-left:10px}
      .hover-savings .history-note{font-size:10px;margin-top:4px}
      .series-toggle{display:inline-flex;align-items:center;gap:4px;cursor:pointer}
      .series-toggle input{margin:0;width:14px;height:14px}
      .savings-panel{font-size:12px;margin-top:12px;border-top:1px solid var(--divider-color);padding-top:10px}
      .savings-panel .r{display:flex;justify-content:space-between;gap:12px;margin:6px 0}
      .hindsight-settings fieldset{margin:8px 0;border:1px solid var(--divider-color);min-width:0}
      .hindsight-settings label{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:6px 0}
      .hindsight-settings input{width:85px;box-sizing:border-box}
      .cost-reconciliation table{width:100%;border-collapse:collapse;text-align:left}
      .cost-reconciliation th,.cost-reconciliation td{padding:3px}
      .hindsight-status{margin:8px 0;overflow-wrap:anywhere}
      .curtailment-option{display:flex;align-items:flex-start;gap:6px;margin:10px 0}
      .curtailment-option input{flex-shrink:0;margin:2px 0 0}
      .savings-panel select{max-width:100%}
      .investment{font-size:11px;color:var(--secondary-text-color);margin-bottom:10px}
      .investment input{width:90px;padding:3px}
      .investment small{display:block;margin-top:3px}
      .saving-asset button{padding:2px 6px;margin-right:3px}
      .tip{max-width:calc(100% - 16px);max-height:85%;overflow:auto;pointer-events:auto;overscroll-behavior:contain}
      .tip .r{white-space:normal!important}
      .tip .t{color:var(--secondary-text-color);margin-bottom:4px}
      .tip .r{display:flex;align-items:center;gap:6px;justify-content:space-between;white-space:nowrap}
      .tip .class-total{margin-top:8px;border-top:1px solid var(--divider-color);padding-top:4px}
      .tip .contribution{padding-left:12px}
      .tip .r b{font-weight:500;margin-left:12px}
      .history-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--secondary-text-color);padding-bottom:10px}
      .range-controls,.view-controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
      .history-caption{font-size:12px;color:var(--secondary-text-color);margin:0 0 8px}
      .history-toolbar label{display:flex;gap:5px;align-items:center}
      input[aria-label="Last hours"]{width:64px;box-sizing:border-box}
      select,input,button{font:inherit;color:var(--primary-text-color);background:var(--card-background-color);padding:6px;border:1px solid var(--divider-color);border-radius:6px}
      .availability-diagnostics{font-size:12px;margin-top:10px;color:var(--secondary-text-color)}
      .availability-source{padding:8px 0;overflow-wrap:anywhere;border-bottom:1px solid var(--divider-color)}
      .availability-diagnostics summary{cursor:pointer}
      .history-note{font-size:11px;color:var(--secondary-text-color);margin-top:10px}
      .msg{padding:8px 0;color:var(--secondary-text-color)}
    </style>`;
  }

  _message(text) {
    this._setBody(`${this._style()}<ha-card>${this._config ? this._toolbar() : ""}<div class="msg">${esc(text)}</div></ha-card>`);
    this._wireToolbar();
  }

  _render() {
    const cfg = this._config;
    const { times, nodes:allNodes, t0, energy=false, buckets } = this._data;
    if(!energy) for(const node of allNodes.filter(node=>node.kind==="battery")) {
      const key=this._seriesKey(node,false);
      if(this._hidden.has(key)){this._hidden.delete(key);this._hidden.add(key+":charge");this._hidden.add(key+":discharge");this._savePreferences();}
    }
    const nodes=allNodes.filter(node=>node.kind==="battery" && !energy ? ["charge","discharge"].some(direction=>this._visible(this._seriesKey(node,false)+":"+direction)) : this._visible(this._seriesKey(node,energy))).map(node=>{
      if(energy || node.kind!=="battery")return node;
      return {...node,v:Float64Array.from(node.v,value=>Number.isFinite(value) && !this._visible(this._seriesKey(node,false)+(value<0 ? ":charge" : ":discharge")) ? 0 : value)};
    });
    const showHome=cfg.show_home && this._visible("power:home");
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
    for (const k of (energy ? ["home", "battery", "grid"] : ORDER_NEG)) {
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
      for (const nd of allNodes) {
        if (!Number.isNaN(nd.v[i])) {
          s += nd.v[i];
          any = true;
        }
      }
      homeV[i] = any && allNodes.every(nd => Number.isFinite(nd.v[i])) ? s : NaN;
    }

    const energyGroups=[];
    if (energy) for (const [index,node] of nodes.entries()) {
      const key=`${node.kind}:${node.direction || "consumption"}`;
      let group=energyGroups.find(group=>group.key===key);
      if (!group) {
        const label=node.kind==="solar" ? "Solar" : node.kind==="battery" ? (node.direction==="charge" ? "Charge" : "Discharge") : node.kind==="grid" ? (node.direction==="import" ? "Import" : "Export") : "Load";
        group={key,label,members:[]};energyGroups.push(group);
      }
      group.members.push({node,index});
    }

    let maxPos = 0;
    let maxNeg = 0;
    for (let i = 0; i < n; i++) {
      if (energy) {
        for (const group of energyGroups) maxPos=Math.max(maxPos,group.members.reduce((total,{node})=>total+(Number.isFinite(node.v[i]) ? Math.abs(node.v[i]) : 0),0));
      } else {
        if (runP[i] > maxPos) maxPos = runP[i];
        if (-runN[i] > maxNeg) maxNeg = -runN[i];
      }
      if (!energy && showHome && homeV[i] > maxPos) maxPos = homeV[i];
    }

    const step = niceStep(maxPos + maxNeg,energy ? 0.1 : 100);
    let yMax = Math.ceil(maxPos / step) * step;
    const yMin = -Math.ceil(maxNeg / step) * step;
    if (yMax - yMin <= 0) yMax = step * 5;

    const W = 640;
    const H = 300;
    const L = 48;
    const socNodes=!energy && cfg.show_soc ? allNodes.filter(node=>node.soc && this._visible("soc:"+node.key)) : [];
    const Rm = socNodes.length ? 44 : 12;
    this._plotRight=Rm;
    const T = 28;
    const B = 26;
    const pw = W - L - Rm;
    const ph = H - T - B;
    const tEnd=this._data.tEnd ?? times[n-1];
    const tx=t=>L+(t-t0)/Math.max(1,tEnd-t0)*pw;
    const x = (i) => tx(energy ? (buckets[i].start+buckets[i].end)/2 : times[i]);
    const y = (v) => T + ((yMax - v) / (yMax - yMin)) * ph;

    const area = (lo, hi) => {
      let path="",start=0;
      const valid=i=>nodes.every(nd=>Number.isFinite(nd.v[i]));
      while(start<n) {
        while(start<n && !valid(start)) start++;
        let end=start;
        while(end<n && valid(end)) end++;
        if (end>start) {
          let d="";
          for(let i=start;i<end;i++) d+=`${i===start ? "M" : "L"}${x(i).toFixed(1)},${y(hi[i]).toFixed(1)}`;
          for(let i=end-1;i>=start;i--) d+=`L${x(i).toFixed(1)},${y(lo[i]).toFixed(1)}`;
          path+=d+"Z";
        }
        start=end+1;
      }
      return path;
    };

    // Fixed class slots stack source magnitudes, keeping opposite directions separate.
    const socY=value=>T+(100-value)/100*ph;
    let socPaths="",socAxis="";
    for (const node of socNodes) {
      let path="",pen=false;
      for (let i=0;i<n;i++) {
        if (!Number.isFinite(node.soc[i])) {pen=false;continue;}
        path+=`${pen ? "L" : "M"}${x(i).toFixed(1)},${socY(node.soc[i]).toFixed(1)}`;pen=true;
      }
      if (path) socPaths+=`<path class="soc-line" stroke="${node.posColor}" d="${path}"></path>`;
    }
    if (socNodes.length) {
      for (const value of [0,25,50,75,100]) socAxis+=`<text class="tick soc-tick" x="${W-Rm+6}" y="${socY(value)+4}" text-anchor="start">${value}</text>`;
      socAxis+=`<text class="tick" x="${W-Rm+6}" y="${T-15}">SoC %</text>`;
    }

    const areas = energy ? buckets.map((bucket,i)=>{
      const left=tx(bucket.start),width=tx(bucket.end)-left,slot=width*.8/Math.max(1,energyGroups.length);
      return energyGroups.map((group,j)=>{
        let total=0;
        const barX=left+width*.1+slot*j+slot*.07;
        return group.members.map(({node,index})=>{
          const signed=node.v[i],value=Math.abs(signed);
          if (!Number.isFinite(value) || value===0) return "";
          const bottom=total;total+=value;
          return `<rect class="area energy-bar" data-bucket="${i}" data-series="${index}" data-class="${group.key}" data-stack-base="${bottom}" data-value="${value}" data-signed-value="${signed}" data-zero-y="${y(0).toFixed(2)}" fill="${signed>=0 ? node.posColor : node.negColor}" x="${barX.toFixed(3)}" width="${(slot*.86).toFixed(3)}" y="${y(total).toFixed(2)}" height="${Math.abs(y(total)-y(bottom)).toFixed(2)}"></rect>`;
        }).join("");
      }).join("");
    }).join("") : [...posL,...negL].map(layer=>`<path class="area" fill="${layer.color}" d="${area(layer.lo,layer.hi)}"></path>`).join("");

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
    const homePath = !energy && showHome && hd ? `<path class="home" d="${hd}"></path>` : "";

    // y grid / labels
    const big = !energy && Math.max(yMax, -yMin) >= 1000;
    const div = big ? 1000 : 1;
    let yTicks = "";
    for (let k = Math.ceil(yMin / step - 1e-9); k <= Math.floor(yMax / step + 1e-9); k++) {
      const v = k * step;
      const py = y(v).toFixed(1);
      yTicks += `<line class="${v === 0 ? "zero" : "grid"}" x1="${L}" x2="${W - Rm}" y1="${py}" y2="${py}"></line>`;
      yTicks += `<text class="tick" x="${L - 6}" y="${(+py + 4).toFixed(1)}" text-anchor="end">${Number((v / div).toFixed(2))}</text>`;
    }
    yTicks += `<text class="tick" x="${L - 12}" y="${T - 15}" text-anchor="end">${energy ? "kWh" : big ? "kW" : "W"}</text>`;

    // Labels use HA's timezone; positions use elapsed time across DST boundaries.
    let xTicks = "";
    // Space labels over the full selected domain, including today's future hours.
    // Sampling only the recorded portion previously crowded every tick before "now".
    const shortRange=tEnd-t0<=49*3600000;
    const tickCount=5;
    for (let j=0;j<tickCount;j++) {
      const time=t0+(tEnd-t0)*j/(tickCount-1);
      const px=tx(time).toFixed(1);
      const options=shortRange ? {hour:"2-digit",minute:"2-digit",hourCycle:"h23"} : this._data.period==="month" ? {month:"short",year:"2-digit"} : {day:"numeric",month:"short"};
      const label=new Intl.DateTimeFormat(undefined,{timeZone:this._tz(),...options}).format(time);
      xTicks+=`<text class="tick time-tick" x="${px}" y="${H-8}" text-anchor="${j===0 ? "start" : j===tickCount-1 ? "end" : "middle"}">${esc(label)}</text>`;
    }

    const legend=this._visibilityControls(allNodes,energy,cfg);

    const title = cfg.title ? `<div class="hdr">${esc(cfg.title)}</div>` : "";
    this._setBody(`${this._style()}<ha-card>${title}${this._toolbar()}
      <div class="wrap">
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${energy ? "Energy per period" : "Power over time"}">
          ${yTicks}${xTicks}${areas}${homePath}${socPaths}${socAxis}
          <line class="guide" style="display:none" x1="0" x2="0" y1="${T}" y2="${T + ph}"></line>
          <rect class="hit" x="${L}" y="${T}" width="${pw}" height="${ph}" fill="transparent"></rect>
        </svg>
        <div class="tip"></div>
      </div>
      <div class="legend">${legend}</div>${energy && nodes.some(nd=>nd.assumedZero?.some(Boolean)) ? '<div class="history-note assumed-zero-note">Source gaps before first data, or prolonged gaps meeting the configured duration, are assumed zero. See Energy data diagnostics. Home totals include this assumption.</div>' : ""}${energy ? '<div class="history-note">Recorded energy counters · no source allocation. Home (balance), when shown, includes losses and measurement differences. Shorter gaps remain unavailable; hover to check availability.</div>' : ""}${this._savingsPanel()}${this._availabilityDiagnostics()}</ha-card>`);
    this._wireToolbar();
    for(const parent of this.shadowRoot.querySelectorAll("[data-series-group]")) {
      const children=[...parent.closest(parent.dataset.seriesGroup.includes(":") ? ".visibility-subgroup" : ".visibility-group").querySelectorAll("[data-series-key]")];
      parent.indeterminate=children.some(input=>input.checked) && !children.every(input=>input.checked);
      parent.addEventListener("change",()=>{
        for(const input of children){const key=input.dataset.seriesKey;if(parent.checked)this._hidden.delete(key);else this._hidden.add(key);}
        this._energyRange=null;this._savePreferences();this._render();
      });
    }
    for(const input of this.shadowRoot.querySelectorAll("[data-series-key]")) input.addEventListener("change",()=>{
      const key=input.dataset.seriesKey;if(input.checked)this._hidden.delete(key);else this._hidden.add(key);
      this._energyRange=null;this._savePreferences();this._render();
    });
    this.shadowRoot.querySelector('[aria-label="Savings attribution"]')?.addEventListener("change",event=>{this._cancelHindsight();this._savingsMethod=event.target.value;this._savePreferences();this._render();});
    this.shadowRoot.querySelector('[aria-label="Hindsight missing data"]')?.addEventListener("change",event=>{this._hindsightSettings.gapMode=event.target.value;this._savePreferences();this._render();});
    this.shadowRoot.querySelector('.hindsight-run')?.addEventListener("click",()=>this._runHindsight());
    this.shadowRoot.querySelector('.hindsight-cancel')?.addEventListener("click",()=>{this._cancelHindsight();this._render();});
    for(const input of this.shadowRoot.querySelectorAll('[data-hindsight-field]'))input.addEventListener("change",()=>{
      if(!input.checkValidity()){input.reportValidity();return;}
      const target=input.dataset.battery ? ((this._hindsightSettings.batteries ||= {})[input.dataset.battery] ||= {}) : this._hindsightSettings;
      if(input.value==="")delete target[input.dataset.hindsightField];else target[input.dataset.hindsightField]=Number(input.value);
      this._savePreferences();this._render();
    });
    this.shadowRoot.querySelector('[aria-label="Allow solar curtailment in replay"]')?.addEventListener("change",event=>{this._savingsCurtail=event.target.checked;this._savePreferences();this._render();});
    for(const input of this.shadowRoot.querySelectorAll("[data-investment]")) input.addEventListener("change",()=>{
      if(!input.checkValidity()) {input.reportValidity();return;}
      this._investments[input.dataset.investment]=Number(input.value);this._savePreferences();this._render();
    });
    for(const button of this.shadowRoot.querySelectorAll("[data-move]")) button.addEventListener("click",()=>{
      const assets=this._data.savings.assets.map(a=>a.key);
      const order=[...new Set([...this._savingsOrder.filter(key=>assets.includes(key)),...assets])];
      const index=order.indexOf(button.dataset.move),next=index+Number(button.dataset.step);
      if(next>=0 && next<order.length){[order[index],order[next]]=[order[next],order[index]];this._savingsOrder=order;this._savePreferences();this._render();}
    });
    const diagnostics=this.shadowRoot.querySelector(".availability-diagnostics");
    diagnostics?.addEventListener("toggle",()=>{this._availabilityOpen=diagnostics.open;});
    this.shadowRoot.querySelector(".refresh-availability")?.addEventListener("click",()=>{this._energyStartCache?.clear();this._generation++;this._loading=false;this._load();});

    // hover
    const svg = this.shadowRoot.querySelector("svg");
    const hit = this.shadowRoot.querySelector(".hit");
    const guide = this.shadowRoot.querySelector(".guide");
    const tip = this.shadowRoot.querySelector(".tip");
    const wrap = this.shadowRoot.querySelector(".wrap");
    if (!svg || !hit || !guide || !tip || !wrap) return;

    const suffix = (nd, v) =>
      nd.kind === "grid" ? (v >= 0 ? " import" : " export") : nd.kind === "battery" ? (v >= 0 ? " discharge" : " charge") : "";

    let hoveredIndex=-1;
    const show = (ev) => {
      clearTimeout(this._hoverHideTimer);
      const rect = svg.getBoundingClientRect();
      const px = ((ev.clientX - rect.left) / rect.width) * W;
      const cursor=Math.min(tEnd-1,t0+((px-L)/pw)*(tEnd-t0));
      const i = Math.max(0,Math.min(n-1,energy ? buckets.findIndex(b=>cursor<b.end) : Math.round((cursor-times[0])/Math.max(1,times[1]-times[0] || 300000))));
      if(hoveredIndex===i && tip.style.display==="block") return;
      hoveredIndex=i;
      const gx = x(i);
      guide.setAttribute("x1", gx);
      guide.setAttribute("x2", gx);
      guide.style.display = "";
      let rows = nodes
        .map((nd) => {
          const v = nd.v[i];
          const val = Number.isNaN(v) ? "Unavailable" : energy ? `${Math.abs(v).toFixed(2)} kWh${nd.assumedZero?.[i] ? " (includes assumed zero)" : ""}` : `${fmtPower(v)}${suffix(nd, v)}`;
          const col = !Number.isNaN(v) && v < 0 ? nd.negColor : nd.posColor;
          return `<div class="r"><span><i class="chip" style="background:${col}"></i> ${esc(nd.label)}</span><b>${val}</b></div>`;
        })
        .join("");
      if (energy) rows=energyGroups.map(group=>{
        const complete=group.members.every(({node})=>Number.isFinite(node.v[i]));
        const total=group.members.reduce((sum,{node})=>sum+(Number.isFinite(node.v[i]) ? Math.abs(node.v[i]) : 0),0);
        const assumed=group.members.some(({node})=>node.assumedZero?.[i]);
        const heading=`<div class="r class-total"><span>${esc(group.label)}</span><b>${complete ? total.toFixed(2)+" kWh" : "Unavailable (known: "+total.toFixed(2)+" kWh)"}${assumed ? " (includes assumed zero)" : ""}</b></div>`;
        return heading+group.members.map(({node})=>`<div class="r contribution"><span><i class="chip" style="background:${node.posColor}"></i> ${esc(node.sourceLabel || node.label)}</span><b>${Number.isFinite(node.v[i]) ? Math.abs(node.v[i]).toFixed(2)+" kWh" : "Unavailable"}${node.assumedZero?.[i] ? " (includes assumed zero)" : ""}</b></div>`).join("");
      }).join("");
      for (const node of socNodes) rows+=`<div class="r"><span><i class="chip soc" style="border-color:${node.posColor}"></i> ${esc(node.label)} SoC</span><b>${Number.isFinite(node.soc[i]) ? node.soc[i].toFixed(1)+"%" : "Unavailable"}</b></div>`;
      if (!energy && showHome) {
        rows += `<div class="r"><span><i class="chip home"></i> Home</span><b>${Number.isNaN(homeV[i]) ? "—" : fmtPower(homeV[i])}</b></div>`;
      }
      if(energy && cfg.show_savings) rows=`<div class="hover-columns"><section class="hover-energy"><div class="t">Energy (kWh)</div>${rows}</section><section class="hover-savings"><div class="t">Estimated ${this._savingsMethod==="hindsight" ? "hindsight incremental" : this._savingsMethod=== "order" ? "incremental" : "marginal"} savings</div>${this._savingsRows(buckets[i].start,buckets[i].end)}</section></div>`;
      tip.innerHTML = `<div class="t">${esc(this._fmtTime(times[i])+(energy ? " – "+this._fmtTime(buckets[i].end) : ""))}</div>${rows}`;
      tip.style.display = "block";
      const wr = wrap.getBoundingClientRect();
      const cx = (gx / W) * rect.width + (rect.left - wr.left);
      const tw = tip.offsetWidth || 180;
      tip.style.left = `${cx + 12 + tw > wr.width ? Math.max(0, cx - 12 - tw) : cx + 12}px`;
      tip.style.top = "8px";
    };
    const hide = () => {
      hoveredIndex=-1;
      guide.style.display = "none";
      tip.style.display = "none";
    };
    const scheduleHide=event=>{
      clearTimeout(this._hoverHideTimer);
      if(event?.relatedTarget && tip.contains(event.relatedTarget)) return;
      this._hoverHideTimer=setTimeout(()=>{if(this.shadowRoot.activeElement!==tip && !tip.contains(this.shadowRoot.activeElement))hide();},250);
    };
    tip.tabIndex=0;
    tip.setAttribute("aria-label","History energy and savings details");
    tip.addEventListener("pointerenter",()=>clearTimeout(this._hoverHideTimer));
    tip.addEventListener("pointerleave",scheduleHide);
    tip.addEventListener("focusin",()=>clearTimeout(this._hoverHideTimer));
    tip.addEventListener("focusout",scheduleHide);
    tip.addEventListener("pointerdown",event=>event.stopPropagation());
    tip.addEventListener("keydown",event=>{if(event.key==="Escape")hide();});
    hit.addEventListener("pointermove", show);
    hit.addEventListener("pointerdown", show);
    hit.addEventListener("pointerleave",scheduleHide);
  }
}

registerCard("energy-power-graph-card", EnergyPowerGraphCard, "Better Energy: Power Graph",
  "Power traces and gross energy bars with the Home Assistant date picker." );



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

    if (!this._data || !this.isConnected || this._data.energy) {
      if (this._energyOutsideHandler) document.removeEventListener("pointerdown",this._energyOutsideHandler,true);
      this._energyOutsideHandler=null;
      this._energyRange=null;
      return;
    }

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
    const domainEnd=this._data.tEnd ?? times[n-1];
    const tEnd = Math.min(domainEnd,Date.now());

    const L = 48;
    const W = 640;
    const R = this._plotRight ?? 12;
    const T = 28;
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

      return Math.min(tEnd,t0 +
        clamp((x - L) / pw, 0, 1) *
        (domainEnd - t0));
    };

    const xAt = (time) =>
      L + (time - t0) /
      (domainEnd - t0) * pw;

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
        const battery=nodes.find(node=>node.kind==="battery" && (name===node.label+" charge" || name===node.label+" discharge"));
        if(battery && !this._visible(this._seriesKey(battery,false)+(name.endsWith(" charge") ? ":charge" : ":discharge")))return;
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

        if (nd.kind!=="battery" && !this._visible(this._seriesKey(nd,false))) continue;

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

      if (this._config.show_home && this._visible("power:home")) {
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
