import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { preferences, mockHass } from "./fixtures.mjs";
const { JSDOM } = createRequire(import.meta.url)("jsdom");
const bundle = await readFile(new URL("../dist/better-energy-cards.js", import.meta.url), "utf8");
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };

function setup(t) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  w.console.info = () => {};
  w.Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 300, right: 640, bottom: 300 });
  w.Element.prototype.setPointerCapture = function () { this._capture = true; };
  w.Element.prototype.hasPointerCapture = function () { return !!this._capture; };
  w.Element.prototype.releasePointerCapture = function () { this._capture = false; };
  w.eval(bundle);
  t.after(() => { w.document.body.replaceChildren(); w.close(); });
  return w;
}
function card(w, kind, config = {}, hass = mockHass()) {
  const el = w.document.createElement(`energy-power-${kind}-card`);
  el.setConfig({ type: `custom:energy-power-${kind}-card`, ...(kind === "graph" ? { date_picker:false } : {}), ...config });
  el.hass = hass;
  w.document.body.append(el);
  return el;
}

// The source types and layouts mirror the settings saved by HA's Energy dashboard.
test("one resource registers both existing card types once", t => {
  const w = setup(t);
  assert.ok(w.customElements.get("energy-power-flow-card"));
  assert.ok(w.customElements.get("energy-power-graph-card"));
  assert.equal(w.customCards.length, 2);
  w.eval(bundle);
  assert.equal(w.customCards.length, 2);
});

test("flow derives a GoodWe battery, SoC and W/kW values without capacity assumptions", async t => {
  const w = setup(t), hass = mockHass(), el = card(w, "flow", {}, hass);
  await flush();
  assert.equal(el._nodes.length, 3);
  assert.equal(el._value(el._nodes[0]), 1500);
  assert.equal(el._value(el._nodes[2]), -200);
  assert.match(el.shadowRoot.textContent, /64%/);
  assert.match(el.shadowRoot.textContent, /1.80 kW/);
  assert.ok(hass.requests.some(request => request.types?.includes("change")));
  assert.ok(el.shadowRoot.querySelector("svg"));
});

test("all battery and solar instances are preserved", async t => {
  const w = setup(t), prefs = preferences();
  prefs.energy_sources.push({ ...prefs.energy_sources[2], name: "Second battery" });
  const el = card(w, "flow", { show_energy: false }, mockHass(prefs));
  await flush();
  assert.equal(el._nodes.filter(node => node.kind === "battery").length, 2);
  assert.equal(el.shadowRoot.querySelectorAll('[data-k="soc"]').length, 2);
});

test("split power inputs, inversion and older nested layouts are understood", t => {
  const w = setup(t), el = card(w, "flow", { invert_grid: true, show_energy: false });
  const terms = el._terms({ power_config: { stat_rate_from: "sensor.grid_power", stat_rate_to: "sensor.battery_power" } });
  assert.deepEqual(JSON.parse(JSON.stringify(terms)), [{ id: "sensor.grid_power", sign: 1 }, { id: "sensor.battery_power", sign: -1 }]);
  assert.equal(el._terms({ power: [{ power_config: { stat_rate: "sensor.solar_power", stat_rate_inverted: true } }] })[0].sign, -1);
  assert.equal(el._value({ kind: "grid", terms: [{ id: "sensor.grid_power", sign: 1 }] }), -500);
});

test("an ambiguous legacy inverter power sensor is never silently guessed", t => {
  const w = setup(t), hass = mockHass();
  hass.entities = { "sensor.energy": { device_id: "goodwe" }, "sensor.solar_power": { device_id: "goodwe" }, "sensor.grid_power": { device_id: "goodwe" } };
  const el = card(w, "flow", {}, hass);
  assert.equal(el._findPower("sensor.energy"), null);
});

test("unavailable and nonfinite readings do not become zero power or a partial home total", async t => {
  const w = setup(t), hass = mockHass(); hass.states["sensor.battery_power"].state = "unavailable";
  const el = card(w, "flow", {}, hass); await flush();
  assert.equal(el._value(el._nodes[2]), null);
  assert.equal(el.shadowRoot.querySelector('[data-home] .val')?.textContent, "—");
  hass.states["sensor.battery_power"].state = "Infinity";
  assert.equal(el._value(el._nodes[2]), null);
});

test("HA errors and absent power mappings have readable empty states", async t => {
  const w = setup(t), noPrefs = mockHass(preferences(), { "energy/get_prefs": async () => { throw { code: "not_found" }; } });
  const flow = card(w, "flow", {}, noPrefs); await flush();
  assert.match(flow.shadowRoot.textContent, /hasn't been set up/);
  const graph = card(w, "graph", {}, mockHass({ energy_sources: [{ type: "battery" }] })); await flush();
  assert.match(graph.shadowRoot.textContent, /Select power sensors/);
});

test("history graph loads statistics and exposes source layers", async t => {
  const w = setup(t), graph = card(w, "graph", { hours: 2 }); await flush();
  assert.equal(graph._data.nodes.length, 3);
  assert.equal(graph._data.nodes[0].v[0], 1500);
  assert.ok(graph.shadowRoot.querySelector(".area"));
  assert.ok(graph._energyOutsideHandler);
});

test("statistics accept ISO, seconds and milliseconds", async t => {
  const w = setup(t), el = card(w, "graph", { hours: 1 }); await flush();
  const t0 = 1800000000000, bucket = 300000;
  el._hass = mockHass(preferences(), { "recorder/statistics_during_period": () => ({ "sensor.solar_power": [
    { start: new Date(t0).toISOString(), mean: 1 }, { start: (t0 + bucket)/1000, mean: 2 }, { start: t0 + 2*bucket, mean: 3 },
  ] }) });
  const result = await el._fetch(["sensor.solar_power"], t0, 3, "5minute", bucket);
  assert.deepEqual([...result["sensor.solar_power"]], [1000, 2000, 3000]);
});

test("raw history fallback keeps unknown samples as gaps", async t => {
  const w = setup(t), el = card(w, "graph", { hours: 1 }); await flush();
  const t0 = Date.now()-1800000, bucket = 300000;
  el._hass = mockHass(preferences(), {
    "recorder/statistics_during_period": () => ({}),
    "history/history_during_period": () => ({ "sensor.solar_power": [{ lu: t0/1000, s: "1" }, { lu: (t0+2*bucket)/1000, s: "unavailable" }] }),
  });
  const result = await el._fetch(["sensor.solar_power"], t0, 4, "5minute", bucket);
  assert.equal(result["sensor.solar_power"][0], 1000);
  assert.ok(Number.isNaN(result["sensor.solar_power"][2]));
});

test("local midnight stays correct through Sydney daylight saving", t => {
  const w = setup(t), el = card(w, "flow");
  const actualNow = w.Date.now;
  w.Date.now = () => Date.parse("2026-10-04T01:00:00Z");
  assert.equal(el._dayStart().toISOString(), "2026-10-03T14:00:00.000Z");
  w.Date.now = actualNow;
});

test("configuration is bounded and visual editor keeps advanced YAML options", t => {
  const w = setup(t), graph = w.document.createElement("energy-power-graph-card");
  assert.throws(() => graph.setConfig({ hours: 1000000 }), /hours/);
  assert.throws(() => graph.setConfig({ refresh_minutes: 0 }), /refresh_minutes/);
  const editor = w.customElements.get("energy-power-flow-card").getConfigElement();
  editor.setConfig({ type: "custom:energy-power-flow-card", free_window: { start: "12:00", end: "15:00" } });
  let changed;
  editor.addEventListener("config-changed", event => changed = event.detail.config);
  const checkbox = editor.shadowRoot.querySelector('[data-key="invert_battery"]'); checkbox.checked = true;
  checkbox.dispatchEvent(new w.Event("change"));
  assert.equal(changed.invert_battery, true);
  assert.equal(changed.free_window.start, "12:00");
});

test("detach clears polling and document listeners; reattach restores graph interaction", async t => {
  const w = setup(t), el = card(w, "graph", { hours: 1 }); await flush();
  const old = el._energyOutsideHandler;
  el.remove();
  assert.equal(el._refreshTimer, undefined);
  assert.equal(el._energyOutsideHandler, null);
  w.document.body.append(el); await flush();
  assert.ok(el._energyOutsideHandler);
  assert.notEqual(el._energyOutsideHandler, old);
});

test("labels and titles are escaped in both cards", async t => {
  const w = setup(t), title = '<img src=x onerror="alert(1)">';
  for (const kind of ["flow", "graph"]) {
    const el = card(w, kind, { title, hours: 1 }); await flush();
    assert.equal(el.shadowRoot.querySelector("img"), null);
    assert.ok(el.shadowRoot.textContent.includes(title));
  }
});

test("cards only issue read-only Energy, statistics and history requests", async t => {
  const w = setup(t), hass = mockHass();
  card(w, "flow", {}, hass); card(w, "graph", { hours: 1 }, hass); await flush();
  assert.ok(hass.requests.length >= 3);
  assert.ok(hass.requests.every(message => ["energy/get_prefs", "recorder/statistics_during_period", "history/history_during_period"].includes(message.type)));
});


test("a config change cannot be overwritten by an older pending Energy response", async t => {
  const w = setup(t);
  let resolveOld;
  let calls = 0;
  const hass = mockHass(preferences(), { "energy/get_prefs": () => ++calls === 1 ? new Promise(resolve => resolveOld = resolve) : preferences() });
  const el = card(w, "flow", { show_energy: false }, hass);
  await flush();
  el.setConfig({ type: "custom:energy-power-flow-card", title: "New title", show_energy: false });
  await flush();
  resolveOld({ energy_sources: [] }); await flush();
  assert.equal(el._nodes.length, 3);
  assert.ok(el.shadowRoot.textContent.includes("New title"));
});

test("missing one side of a split grid measurement is not a valid net reading", t => {
  const w = setup(t), el = card(w, "flow");
  assert.equal(el._value({kind:"grid",terms:[{id:"sensor.grid_power",sign:1},{id:"sensor.missing",sign:-1}]}), null);
});


test("energy history plots gross solar and both battery directions without attribution", async t=>{
 const w=setup(t), prefs=preferences();
 prefs.energy_sources.push({...prefs.energy_sources[2],name:"Second battery"});
 const hass=mockHass(prefs);
 const graph=card(w,"graph",{hours:168,render_mode:"energy"},hass); await flush();
 assert.equal(graph._data.energy,true);
 assert.equal(graph._data.nodes.filter(n=>n.kind==="battery").length,4);
 assert.equal(graph._data.nodes.find(n=>n.kind==="solar").v[0],0.25);
 assert.equal(graph._data.nodes.find(n=>n.direction==="charge").v[0],-0.25);
 assert.equal(graph._data.nodes.find(n=>n.direction==="discharge").v[0],0.25);
 assert.ok(graph.shadowRoot.querySelector(".energy-bar"));
 assert.match(graph.shadowRoot.textContent,/Home \(balance\)/);
 assert.equal(graph._energyOutsideHandler,null);
 const request=hass.requests.find(r=>r.units?.energy==="kWh");
 assert.equal(request.period,"day"); assert.deepEqual([...request.types],["change"]);
 assert.ok(request.end_time);
});

test("stock picker shares a collection, responds before statistics finish and unsubscribes",async t=>{
 const w=setup(t), hass=mockHass(); let callback,unsubscribed=0;
 const start=new w.Date("2026-11-01T13:00:00Z"),end=new w.Date("2026-11-08T12:59:59.999Z");
 const collection={start,end,subscribe(fn){callback=fn;return ()=>unsubscribed++;}};
 hass.connection={};
 w.customElements.define("test-native-picker",class extends w.HTMLElement { connectedCallback(){hass.connection._energy_test=collection;} });
 w.loadCardHelpers=async()=>({createCardElement(config){assert.equal(config.type,"energy-date-selection");assert.equal(config.disable_compare,true);return w.document.createElement("test-native-picker");}});
 const graph=card(w,"graph",{date_picker:true,collection_key:"energy_test"},hass);await flush();
 assert.equal(graph._range.start,+start);assert.equal(graph._range.end,+end+1);
 assert.equal(graph._data.energy,true);
 const picker=graph._dateCard;
 collection.end=new w.Date("2026-11-02T12:59:59.999Z");callback({});await flush();
 assert.equal(graph._data.energy,undefined);
 assert.equal(graph._dateCard,picker);
 const req=hass.requests.filter(r=>r.types?.includes("mean")).at(-1);
 assert.equal(req.end_time,"2026-11-02T13:00:00.000Z");
 graph.remove();assert.equal(unsubscribed,1);assert.equal(graph._datePoll,null);
});

test("a slow response from an old range cannot replace the new selected range",async t=>{
 const w=setup(t);let release;
 const hass=mockHass(preferences(),{"recorder/statistics_during_period":message=>message.types.includes("change") ? new Promise(resolve=>release=resolve) : {}});
 const graph=card(w,"graph",{hours:168},hass);await flush();
 graph._rangeMode="calendar";graph._mode="power";graph._range={start:Date.now()-3600000,end:Date.now()};graph._generation++;graph._loading=false;graph._load();await flush();
 assert.equal(graph._data.energy,undefined);
 release({});await flush();assert.equal(graph._data.energy,undefined);
});


test("date picker lazy-load rebuild remains inside the card",async t=>{
 const w=setup(t), hass=mockHass();hass.connection={};let made=0;
 w.loadCardHelpers=async()=>({createCardElement(){made++;return w.document.createElement("div");}});
 const graph=card(w,"graph",{date_picker:true},hass);await flush();
 const previous=graph._dateCard;
 previous.dispatchEvent(new w.CustomEvent("ll-rebuild",{bubbles:true,composed:true}));await flush();
 assert.equal(made,2);assert.notEqual(graph._dateCard,previous);assert.equal(graph._dateCard.parentNode,graph._calendarHost);
});

test("range errors keep the mode switch usable",async t=>{
 const w=setup(t),graph=card(w,"graph",{hours:168},mockHass());await flush();
 graph._rangeMode="calendar";graph._mode="power";graph._range={start:Date.now()-365*86400000,end:Date.now()};graph._generation++;graph._load();await flush();
 assert.match(graph.shadowRoot.textContent,/longer than 62 days/);
 const select=graph.shadowRoot.querySelector('[aria-label="History view"]');select.value="energy";select.dispatchEvent(new w.Event("change"));await flush();
 assert.equal(graph._data.energy,true);assert.equal(graph._data.period,"month");
});


test("Now resets rolling/monthly energy to today's complete power domain and spreads ticks",async t=>{
 const w=setup(t),graph=card(w,"graph",{hours:168,render_mode:"energy",energy_bucket:"month"});await flush();
 graph.shadowRoot.querySelector('[aria-label="Now"]').click();await flush();
 assert.equal(graph._mode,"power");assert.equal(graph._bucketMode,"auto");assert.equal(graph._rangeMode,"calendar");
 assert.equal(graph._data.energy,undefined);
 const start=graph._range.start,end=graph._range.end;
 assert.ok(end-start>=23*3600000 && end-start<=25*3600000);
 const ticks=[...graph.shadowRoot.querySelectorAll('.time-tick')];
 assert.equal(ticks.length,5);
 assert.equal(ticks[0].getAttribute('x'),'48.0');assert.equal(ticks[4].getAttribute('x'),(640-graph._plotRight).toFixed(1));
 assert.ok(ticks.every(tick=>!/[A-Za-z]/.test(tick.textContent)));
});

test("weekly override queries daily counters and last N hours rolls independently of calendar",async t=>{
 const w=setup(t),hass=mockHass(),graph=card(w,"graph",{hours:720,render_mode:"energy",energy_bucket:"week"},hass);await flush();
 assert.equal(graph._data.period,"week");
 assert.equal(hass.requests.find(r=>r.types?.includes('change')).period,'day');
 const input=graph.shadowRoot.querySelector('[aria-label="Last hours"]');input.value='6';input.dispatchEvent(new w.Event('change'));await flush();
 assert.ok(Math.abs(graph._data.tEnd-graph._data.t0-6*3600000)<300001);
 assert.equal(graph._rollingHours,6);
});


test("new PV restores pre-data home buckets but a subsequent PV outage stays incomplete",async t=>{
 const w=setup(t),prefs=preferences(),now=Date.now();
 const start=Math.floor((now-7*86400000)/3600000)*3600000,first=start+2*86400000;
 const month=Date.UTC(new Date(first).getUTCFullYear(),new Date(first).getUTCMonth(),1);
 const hass=mockHass(prefs,{"recorder/statistics_during_period":request=>{
  if(request.types.includes("sum"))return Object.fromEntries(request.statistic_ids.map(id=>[id,[{start:request.period==="month" ? month : id==="sensor.solar_energy" ? first : start-86400000,end:month+31*86400000,sum:0}]]));
  const output={};
  for(const id of request.statistic_ids){
   output[id]=Array.from({length:7},(_,i)=>({start:start+i*86400000,change:1}));
   if(id==="sensor.solar_energy")output[id]=output[id].filter((_,i)=>i>=2 && i!==4);
  }
  return output;
 }});
 const graph=card(w,"graph",{hours:168,render_mode:"energy",energy_bucket:"day",assume_zero_gap_hours:0},hass);
 graph._rangeMode="calendar";graph._range={start,end:start+7*86400000};graph._generation++;graph._loading=false;graph._load();await flush();
 const solar=graph._data.nodes.find(n=>n.kind==="solar"),home=graph._data.nodes.find(n=>n.kind==="home");
 assert.equal(solar.v[0],0);assert.equal(solar.assumedZero[0],1);
 assert.ok(Number.isFinite(home.v[0]));assert.equal(home.assumedZero[0],1);
 assert.ok(Number.isNaN(solar.v[4]));assert.ok(Number.isNaN(home.v[4]));
 assert.match(graph.shadowRoot.textContent,/assumed zero/);
});


test("energy diagnostics name the selected energy statistic and detected cutoff",async t=>{
 const w=setup(t),graph=card(w,"graph",{hours:168,render_mode:"energy"});await flush();
 const diagnostics=graph.shadowRoot.querySelector('.availability-diagnostics');
 assert.ok(diagnostics);assert.match(diagnostics.textContent,/sensor.solar_energy/);
 assert.doesNotMatch(diagnostics.textContent,/sensor.solar_power/);
 assert.match(diagnostics.textContent,/First record:/);assert.match(diagnostics.textContent,/Long gaps in range:/);
 const previous=graph._energyStartCache;
 graph.setConfig({type:'custom:energy-power-graph-card',hours:168,render_mode:'energy',date_picker:false,assume_zero_gap_hours:0});await flush();
 assert.notEqual(graph._energyStartCache,previous);
});


test("Solis commissioning readings followed by weeks of missing energy restore historical home totals",async t=>{
 const w=setup(t),prefs=preferences(),day=86400000,start=Date.parse("2026-10-01T00:00:00Z"),resume=Date.parse("2026-12-04T00:00:00Z"),end=Date.parse("2026-12-07T00:00:00Z");
 w.Date.now=()=>end;
 const hass=mockHass(prefs,{"recorder/statistics_during_period":request=>{
  const from=Date.parse(request.start_time),until=Date.parse(request.end_time);
  if(request.types.includes("sum") && request.period==="month")return Object.fromEntries(request.statistic_ids.map(id=>[id,[{start,end:start+31*day,sum:0}]]));
  const step=request.period==="hour" ? 3600000 : day;
  return Object.fromEntries(request.statistic_ids.map(id=>{
   const rows=[];
   for(let time=Math.max(start,from);time<until;time+=step){
    if(id==="sensor.solar_energy" && time>=start+2*day && time<resume)continue;
    rows.push({start:time,end:time+step,sum:1,change:1});
   }
   return [id,rows];
  }));
 }});hass.config.time_zone="UTC";
 const graph=card(w,"graph",{hours:168,render_mode:"energy",energy_bucket:"day"},hass);
 graph._rangeMode="calendar";graph._range={start,end};graph._generation++;graph._loading=false;graph._load();await flush();
 const pv=graph._data.nodes.find(node=>node.kind==="solar"),home=graph._data.nodes.find(node=>node.kind==="home");
 assert.equal(pv.v[0],1);assert.equal(pv.v[10],0);assert.equal(pv.assumedZero[10],1);assert.ok(Number.isFinite(home.v[10]));
 assert.match(graph.shadowRoot.querySelector('.availability-diagnostics').textContent,/Long gaps in range: 1/);
});


test("energy bars are side by side as magnitudes with stable series slots and zero baselines",async t=>{
 const w=setup(t),graph=card(w,"graph",{hours:168,render_mode:"energy"});await flush();
 const bars=[...graph.shadowRoot.querySelectorAll('.energy-bar[data-bucket="0"]')];
 assert.ok(bars.length>=5);
 const ordered=bars.toSorted((a,b)=>Number(a.getAttribute('x'))-Number(b.getAttribute('x')));
 for(let i=1;i<ordered.length;i++)assert.ok(Number(ordered[i-1].getAttribute('x'))+Number(ordered[i-1].getAttribute('width'))<Number(ordered[i].getAttribute('x')));
 for(const bar of bars){
  const zero=Number(bar.dataset.zeroY),top=Number(bar.getAttribute('y')),height=Number(bar.getAttribute('height'));
  assert.ok(Number(bar.dataset.value)>0);
  assert.ok(Math.abs(top+height-zero)<0.02);
 }
 const next=graph.shadowRoot.querySelector('.energy-bar[data-bucket="1"][data-series="0"]');
 const first=graph.shadowRoot.querySelector('.energy-bar[data-bucket="0"][data-series="0"]');
 assert.ok(Number(next.getAttribute('x'))>Number(first.getAttribute('x')));
 assert.equal(next.dataset.series,first.dataset.series);
});


test("power graph derives every battery SoC from Energy settings and keeps the axis at 0–100",async t=>{
 const w=setup(t),prefs=preferences();prefs.energy_sources.push({...prefs.energy_sources[2],name:"Second battery",stat_soc:"sensor.second_soc"});
 const hass=mockHass(prefs);hass.states['sensor.second_soc']={state:'80',attributes:{unit_of_measurement:'%',device_class:'battery'}};
 const base=hass.callWS.bind(hass);hass.callWS=async request=>{const result=await base(request);if(request.types?.includes('mean') && result['sensor.second_soc'])for(const row of result['sensor.second_soc'])row.mean=80;return result;};
 const graph=card(w,"graph",{hours:2},hass);await flush();
 const batteries=graph._data.nodes.filter(node=>node.kind==='battery');
 assert.equal(batteries[0].soc[0],64);assert.equal(batteries[1].soc[0],80);
 assert.equal(graph.shadowRoot.querySelectorAll('.soc-line').length,2);
 assert.deepEqual([...graph.shadowRoot.querySelectorAll('.soc-tick')].map(node=>node.textContent),['0','25','50','75','100']);
 assert.ok(hass.requests.some(request=>request.statistic_ids?.includes('sensor.battery_soc')));
 assert.match(graph.shadowRoot.querySelector('[data-kind="soc"]').textContent,/Second battery/);
});

test("SoC history gaps do not invalidate power and can be hidden",async t=>{
 const w=setup(t),hass=mockHass(preferences(),{'recorder/statistics_during_period':request=>Object.fromEntries(request.statistic_ids.map(id=>[id,[{start:Date.parse(request.start_time),mean:id==='sensor.battery_soc' ? -1 : 100}]]))});
 const graph=card(w,'graph',{hours:1},hass);await flush();
 assert.ok(Number.isNaN(graph._data.nodes.find(node=>node.kind==='battery').soc[0]));
 assert.ok(Number.isFinite(graph._data.nodes.find(node=>node.kind==='battery').v[0]));
 graph.setConfig({type:'custom:energy-power-graph-card',hours:1,show_soc:false});await flush();
 assert.equal(graph.shadowRoot.querySelector('.soc-tick'),null);assert.equal(graph._plotRight,12);
});


test("energy classes stack sources, separate directions, and report totals with contributions",async t=>{
 const w=setup(t),graph=card(w,"graph",{hours:168,render_mode:"energy"});await flush();
 const battery=graph._data.nodes.find(node=>node.kind==='battery' && node.direction==='discharge');
 battery.sourceLabel='Solis';battery.v.fill(10);
 graph._data.nodes.push({...battery,sourceLabel:'Tesla',label:'Tesla discharge',v:Float64Array.from(battery.v,()=>15)});
 const solar=graph._data.nodes.find(node=>node.kind==='solar');
 graph._data.nodes.push({...solar,sourceLabel:'Second solar',label:'Second solar production',v:Float64Array.from(solar.v)});
 graph._render();
 const bars=[...graph.shadowRoot.querySelectorAll('.energy-bar[data-bucket="0"][data-class="battery:discharge"]')];
 assert.equal(bars.length,2);assert.equal(bars[0].getAttribute('x'),bars[1].getAttribute('x'));
 assert.equal(Number(bars[1].dataset.stackBase),10);
 assert.ok(Math.abs(Number(bars[1].getAttribute('y'))+Number(bars[1].getAttribute('height'))-Number(bars[0].getAttribute('y')))<0.02);
 const charge=graph.shadowRoot.querySelector('.energy-bar[data-bucket="0"][data-class="battery:charge"]');
 assert.notEqual(charge.getAttribute('x'),bars[0].getAttribute('x'));
 assert.equal(graph.shadowRoot.querySelectorAll('.energy-bar[data-bucket="0"][data-class="solar:production"]').length,2);
 graph.shadowRoot.querySelector('.hit').dispatchEvent(new w.MouseEvent('pointermove',{clientX:49,clientY:100}));
 assert.match(graph.shadowRoot.querySelector('.tip').textContent,/Discharge25.00 kWh/);
 assert.match(graph.shadowRoot.querySelector('.tip').textContent,/Solis10.00 kWh/);
 assert.match(graph.shadowRoot.querySelector('.tip').textContent,/Tesla15.00 kWh/);
 battery.v[0]=NaN;graph._render();
 graph.shadowRoot.querySelector('.hit').dispatchEvent(new w.MouseEvent('pointermove',{clientX:49,clientY:100}));
 assert.match(graph.shadowRoot.querySelector('.tip').textContent,/DischargeUnavailable \(known: 15.00 kWh\)/);
});


test("series checkboxes persist and never change stored energy or home accounting",async t=>{
 const w=setup(t),hass=mockHass(),graph=card(w,"graph",{hours:168,render_mode:"energy"},hass);await flush();
 const values=graph._data.nodes.find(node=>node.kind==='home').v.slice();
 const checkbox=[...graph.shadowRoot.querySelectorAll('[data-series-key]')].find(input=>input.dataset.seriesKey.includes('solar'));
 const key=checkbox.dataset.seriesKey;checkbox.checked=false;checkbox.dispatchEvent(new w.Event('change'));
 assert.equal(graph.shadowRoot.querySelectorAll('.energy-bar[data-class="solar:production"]').length,0);
 assert.deepEqual([...graph._data.nodes.find(node=>node.kind==='home').v],[...values]);
 assert.equal(graph.shadowRoot.querySelector(`[data-series-key="${key}"]`).checked,false);
 const second=card(w,"graph",{hours:168,render_mode:"energy"},hass);await flush();
 assert.equal(second.shadowRoot.querySelector(`[data-series-key="${key}"]`).checked,false);
 second.shadowRoot.querySelector(`[data-series-key="${key}"]`).click();
 assert.ok(second.shadowRoot.querySelector('.energy-bar[data-class="solar:production"]'));
});

test("power and SoC visibility can be toggled independently without changing home balance",async t=>{
 const w=setup(t),graph=card(w,"graph",{hours:6});await flush();
 const home=graph.shadowRoot.querySelector('.home').getAttribute('d');
 const checkbox=[...graph.shadowRoot.querySelectorAll('[data-series-key]')].find(input=>input.dataset.seriesKey.startsWith('power:solar'));
 checkbox.click();assert.equal(graph.shadowRoot.querySelector('.home').getAttribute('d'),home);
 assert.equal(graph.shadowRoot.querySelectorAll('.soc-line').length,1);
 graph.shadowRoot.querySelector('[data-series-key^="soc:"]').click();assert.equal(graph.shadowRoot.querySelectorAll('.soc-line').length,0);
 graph.shadowRoot.querySelector('[data-series-key="power:home"]').click();assert.equal(graph.shadowRoot.querySelectorAll('path.home').length,0);
});

test("savings panel provides ordered attribution, hover values and optional payback inputs",async t=>{
 const w=setup(t),prefs=preferences();Object.assign(prefs.energy_sources[1],{number_energy_price:0.4,number_energy_price_export:0.1});
 const graph=card(w,"graph",{hours:168,render_mode:"energy"},mockHass(prefs));await flush();
 assert.ok(graph.shadowRoot.querySelector('.saving-asset'));
 assert.match(graph.shadowRoot.querySelector('.savings-panel').textContent,/Known subtotal only/);
 const selector=graph.shadowRoot.querySelector('[aria-label="Savings attribution"]');selector.value='order';selector.dispatchEvent(new w.Event('change'));
 assert.ok(graph.shadowRoot.querySelector('[data-move]'));
 const cost=graph.shadowRoot.querySelector('[data-investment]');cost.value='5000';cost.dispatchEvent(new w.Event('change'));
 assert.equal(graph.shadowRoot.querySelector('[data-investment]').value,'5000');
 graph.shadowRoot.querySelector('.hit').dispatchEvent(new w.MouseEvent('pointermove',{clientX:200,clientY:100}));
 assert.match(graph.shadowRoot.querySelector('.tip').textContent,/Estimated incremental savings/);
});


test("disabling savings prevents financial lookups and hides money hover details",async t=>{
 const w=setup(t),hass=mockHass(),graph=card(w,"graph",{hours:168,render_mode:"energy",show_savings:false},hass);await flush();
 assert.equal(hass.requests.some(m=>m.type==='energy/info'),false);
 assert.equal(graph.shadowRoot.querySelector('.savings-panel'),null);
 graph.shadowRoot.querySelector('.hit').dispatchEvent(new w.MouseEvent('pointermove',{clientX:200,clientY:100}));
 assert.doesNotMatch(graph.shadowRoot.querySelector('.tip').textContent,/Estimated marginal savings/);
});


test("type visibility controls select all children and show partial selection",async t=>{
 const w=setup(t),prefs=preferences();prefs.energy_sources.push({...prefs.energy_sources[0],name:'Second solar',stat_energy_from:'sensor.second_pv'});
 const graph=card(w,"graph",{hours:168,render_mode:'energy'},mockHass(prefs));await flush();
 const group=()=>graph.shadowRoot.querySelector('[data-series-group="solar"]');
 const children=()=>[...group().closest('.visibility-group').querySelectorAll('[data-series-key]')];
 assert.equal(children().length,2);children()[0].click();assert.equal(group().indeterminate,true);
 group().click();assert.ok(children().every(input=>input.checked));
 group().click();assert.ok(children().every(input=>!input.checked));
 assert.equal(graph.shadowRoot.querySelectorAll('.energy-bar[data-class="solar:production"]').length,0);
 assert.ok(graph.shadowRoot.querySelector('.energy-bar[data-class="battery:discharge"]'));
});

test("hover uses adjacent energy and savings columns and stays open when entering the panel",async t=>{
 const w=setup(t),prefs=preferences();Object.assign(prefs.energy_sources[1],{number_energy_price:0.4,number_energy_price_export:0.1});
 const graph=card(w,'graph',{hours:168,render_mode:'energy'},mockHass(prefs));await flush();
 const hit=graph.shadowRoot.querySelector('.hit'),tip=graph.shadowRoot.querySelector('.tip');
 hit.dispatchEvent(new w.MouseEvent('pointermove',{clientX:200,clientY:100}));
 assert.ok(tip.querySelector('.hover-energy'));assert.ok(tip.querySelector('.hover-savings'));
 hit.dispatchEvent(new w.MouseEvent('pointerleave',{relatedTarget:tip}));
 tip.dispatchEvent(new w.MouseEvent('pointerenter'));
 await new Promise(resolve=>setTimeout(resolve,300));assert.equal(tip.style.display,'block');
 tip.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape'}));assert.equal(tip.style.display,'none');
});


test("battery visibility has direction groups and power masking preserves the home trace",async t=>{
 const w=setup(t),graph=card(w,'graph',{hours:6});await flush();
 const battery=graph._data.nodes.find(node=>node.kind==='battery');battery.v[0]=-200;battery.v[1]=400;graph._render();
 const home=graph.shadowRoot.querySelector('path.home').getAttribute('d');
 const discharge=()=>graph.shadowRoot.querySelector('[data-series-group="battery:discharge"]');
 discharge().click();
 assert.equal(discharge().checked,false);assert.equal(graph.shadowRoot.querySelector('[data-series-group="battery:charge"]').checked,true);
 assert.equal(graph.shadowRoot.querySelector('[data-series-group="battery"]').indeterminate,true);
 assert.equal(graph.shadowRoot.querySelector('path.home').getAttribute('d'),home);
 graph.shadowRoot.querySelector('[data-series-group="battery"]').click();assert.equal(discharge().checked,true);
 const energy=card(w,'graph',{hours:168,render_mode:'energy'});await flush();
 energy.shadowRoot.querySelector('[data-series-group="battery:charge"]').click();
 assert.equal(energy.shadowRoot.querySelectorAll('.energy-bar[data-class="battery:charge"]').length,0);
 assert.ok(energy.shadowRoot.querySelector('.energy-bar[data-class="battery:discharge"]'));
});

test("curtailment option defaults off, persists, and exposes the assumed replay mode",async t=>{
 const w=setup(t),prefs=preferences();Object.assign(prefs.energy_sources[1],{number_energy_price:0,number_energy_price_export:-0.05});
 const graph=card(w,'graph',{hours:168,render_mode:'energy'},mockHass(prefs));await flush();
 const option=()=>graph.shadowRoot.querySelector('[aria-label="Allow solar curtailment in replay"]');
 assert.equal(option().checked,false);option().click();assert.equal(option().checked,true);
 assert.match(graph.shadowRoot.querySelector('.savings-panel').textContent,/Hypothetical solar curtailment/);
 const duplicate=card(w,'graph',{hours:168,render_mode:'energy'},mockHass(prefs));await flush();
 assert.equal(duplicate.shadowRoot.querySelector('[aria-label="Allow solar curtailment in replay"]').checked,true);
});


test("hindsight mode requires explicit power limits, reads capacity metadata and never starts automatically",async t=>{
 const w=setup(t),prefs=preferences();prefs.energy_sources[2].capacity=42;Object.assign(prefs.energy_sources[1],{number_energy_price:0.4,number_energy_price_export:0.1});
 const graph=card(w,'graph',{hours:168,render_mode:'energy'},mockHass(prefs));await flush();
 const selector=graph.shadowRoot.querySelector('[aria-label="Savings attribution"]');selector.value='hindsight';selector.dispatchEvent(new w.Event('change'));
 assert.equal(graph.shadowRoot.querySelector('[data-hindsight-field="capacity"]').value,'42');
 assert.equal(graph.shadowRoot.querySelector('.hindsight-run').disabled,true);
 for(const field of ['charge','discharge']){const input=graph.shadowRoot.querySelector(`[data-hindsight-field="${field}"]`);input.value='5';input.dispatchEvent(new w.Event('change'));}
 assert.equal(graph.shadowRoot.querySelector('.hindsight-run').disabled,false);
 assert.equal(graph._hindsightJob,null);
 graph.shadowRoot.querySelector('.hindsight-run').click();await flush();
 assert.match(graph.shadowRoot.querySelector('.hindsight-status').textContent,/does not support background workers/);
 assert.match(graph.shadowRoot.querySelector('.savings-panel').textContent,/perfect knowledge/i);
});


test("hindsight exposes valid-chunk selection without treating excluded data as zero",async t=>{
 const w=setup(t),prefs=preferences();prefs.energy_sources[2].capacity=42;Object.assign(prefs.energy_sources[1],{number_energy_price:0.4,number_energy_price_export:0.1});
 const graph=card(w,'graph',{hours:168,render_mode:'energy'},mockHass(prefs));await flush();
 const selector=graph.shadowRoot.querySelector('[aria-label="Savings attribution"]');selector.value='hindsight';selector.dispatchEvent(new w.Event('change'));
 const gapMode=graph.shadowRoot.querySelector('[aria-label="Hindsight missing data"]');assert.equal(gapMode.value,'chunks');gapMode.value='strict';gapMode.dispatchEvent(new w.Event('change'));
 assert.equal(graph._hindsightSettings.gapMode,'strict');
});


test("cancelled physical-history read cannot resume or cancel a newer run",async t=>{
 const w=setup(t),prefs=preferences();prefs.energy_sources[2].capacity=42;Object.assign(prefs.energy_sources[1],{number_energy_price:0.4,number_energy_price_export:0.1});
 const hass=mockHass(prefs),graph=card(w,'graph',{hours:168,render_mode:'energy'},hass);await flush();
 graph._savingsMethod='hindsight';graph._hindsightSettings={batteries:{[graph._data.savings.assets.find(a=>a.kind==='battery').key]:{capacity:42,charge:5,discharge:5}}};graph._render();
 const original=hass.callWS.bind(hass),pending=[];
 hass.callWS=message=>message.type==='history/history_during_period' && message.entity_ids.includes('sensor.battery_soc') ? new Promise(resolve=>pending.push(()=>original(message).then(resolve))) : original(message);
 const first=graph._runHindsight();graph._cancelHindsight();const second=graph._runHindsight();assert.equal(pending.length,2);
 await pending[0]();await first;assert.equal(graph._hindsightState.running,true);assert.equal(graph._data.savings.observed,undefined);
 await pending[1]();await second;assert.equal(graph._hindsightState.running,false);assert.match(graph._hindsightState.error,/background workers/);
});
