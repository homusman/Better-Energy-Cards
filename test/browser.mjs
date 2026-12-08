import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const { chromium, webkit, devices } = createRequire(import.meta.url)("@playwright/test");
const fixture = await readFile("test/fixtures.mjs", "utf8");
const bundle = await readFile("dist/better-energy-cards.js", "utf8");
const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
  body{font:16px Arial;margin:24px;background:#f2f4f7;color:#18222b;--primary-text-color:#18222b;--secondary-text-color:#5d6874;--divider-color:#d1d7df;--card-background-color:#fff;--primary-color:#03a9f4}
  body.dark{background:#10151c;color:#e6edf3;--primary-text-color:#e6edf3;--secondary-text-color:#a2afbd;--divider-color:#3b4652;--card-background-color:#202832}
  h1{font-size:24px;margin-bottom:6px}.intro{color:var(--secondary-text-color);margin-bottom:24px}
  main{display:grid;grid-template-columns:1fr 1fr;gap:20px;align-items:start}ha-card{display:block;background:var(--card-background-color);border:1px solid var(--divider-color);border-radius:16px;overflow:hidden}
  @media(max-width:800px){main{grid-template-columns:1fr}}
</style></head><body><h1>Better Energy Cards</h1><div class="intro">Synthetic GoodWe 42 kWh example · Sources configured once in the Energy dashboard</div><main></main>
<script>
customElements.define('ha-card',class extends HTMLElement{constructor(){super();this.attachShadow({mode:'open'}).innerHTML='<style>:host{display:block;background:var(--card-background-color);border:1px solid var(--divider-color);border-radius:16px;box-sizing:border-box}</style><slot></slot>';}});
customElements.define('ha-icon',class extends HTMLElement{connectedCallback(){this.textContent=({'mdi:solar-power':'☀','mdi:transmission-tower':'↕','mdi:battery-high':'▰','mdi:home':'⌂'})[this.getAttribute('icon')]||'';this.style.fontSize='28px';}});
</script><script src="/better-energy-cards.js"></script><script type="module">
import {mockHass,preferences} from '/fixtures.mjs';
if(location.search.includes('dark'))document.body.classList.add('dark');
const demoPreferences=preferences();Object.assign(demoPreferences.energy_sources[1],{number_energy_price:0.4,number_energy_price_export:0.1});
window.demoHass=mockHass(demoPreferences);
// Stand-in only for HA's native picker/collection shell; the real card loads HA's own UI.
const listeners=new Set();
const collection={start:new Date('2026-11-01T13:00:00Z'),end:new Date('2026-11-08T12:59:59.999Z'),subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn);}};
window.demoHass.connection={};
customElements.define('test-energy-date-picker',class extends HTMLElement{connectedCallback(){window.demoHass.connection._energy_better_graph=collection;this.textContent='Home Assistant date picker (test stand-in)';this.style.display='block';this.style.padding='12px';}});
window.loadCardHelpers=async()=>({createCardElement(){return document.createElement('test-energy-date-picker');}});
window.setHistoryDays=days=>{collection.end=new Date(+collection.start+days*86400000-1);for(const fn of listeners)fn({});};
const read=window.demoHass.callWS.bind(window.demoHass);
window.demoHass.callWS=async message=>{
 const result=await read(message);
 if(message.types?.includes('mean'))for(const [id,rows] of Object.entries(result))rows.forEach((row,i)=>{
  const phase=i/Math.max(1,rows.length-1);
  if(id==='sensor.solar_power')row.mean=1.5*(0.4+0.6*Math.sin(phase*Math.PI));
  if(id==='sensor.grid_power')row.mean=500*Math.cos(phase*Math.PI*3);
  if(id==='sensor.battery_power')row.mean=phase<0.4?-350:phase<0.75?700:100;
 });
 return result;
};
for(const kind of ['flow','graph']){
 const card=document.createElement('energy-power-'+kind+'-card');
 const config={type:'custom:energy-power-'+kind+'-card',...(kind==='graph' && location.search.includes('calendar') ? {date_picker:true} : {hours:6})};
 if(location.search.includes('late')){card.hass=window.demoHass;document.querySelector('main').append(card);card.setConfig(config);}
 else{card.setConfig(config);card.hass=window.demoHass;document.querySelector('main').append(card);}
}
</script></body></html>`;
const server = createServer((req, res) => {
  const path = req.url.split("?")[0];
  res.setHeader("Content-Type", path.endsWith(".js") || path.endsWith(".mjs") ? "text/javascript" : "text/html");
  res.end(path === "/fixtures.mjs" ? fixture : path === "/better-energy-cards.js" ? bundle : html);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const engine = process.env.BEC_ENGINE === "webkit" ? webkit : chromium;
const browser = await engine.launch({ headless: true, ...(process.env.BEC_BROWSER ? { executablePath: process.env.BEC_BROWSER } : {}) });
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 1000 }, deviceScaleFactor: 1 });
  const solverNetwork=[];page.context().on("request",request=>{if(!request.url().startsWith("http://127.0.0.1:") && !request.url().startsWith("blob:"))solverNetwork.push(request.url());});
  const errors=[]; page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForSelector("energy-power-flow-card svg");
  await page.waitForSelector("energy-power-graph-card .hit");
  assert.equal(await page.locator('energy-power-flow-card [data-k="soc"] text').textContent(), "64%");
  assert.equal(await page.locator("energy-power-graph-card .soc-line").count(),1);
  assert.equal(await page.locator("energy-power-graph-card .soc-tick").count(),5);
  const solarToggle=page.locator('energy-power-graph-card input[data-series-key^="power:solar"]');
  await solarToggle.uncheck();assert.equal(await solarToggle.isChecked(),false);
  await solarToggle.check();
  await page.locator('energy-power-graph-card input[data-series-key^="soc:"]').uncheck();
  assert.equal(await page.locator('energy-power-graph-card .soc-line').count(),0);
  await page.locator('energy-power-graph-card input[data-series-key^="soc:"]').check();
  await mkdir("docs", { recursive: true });
  await page.screenshot({ path: "docs/preview-light.png", fullPage: true });
  await page.evaluate(() => document.body.classList.add("dark"));
  await page.screenshot({ path: "docs/preview-dark.png", fullPage: true });
  const hit=page.locator("energy-power-graph-card .hit");
  const box=await hit.boundingBox();
  await page.mouse.move(box.x+box.width*0.15,box.y+box.height/2);
  await page.mouse.down(); await page.mouse.move(box.x+box.width*0.8,box.y+box.height/2,{steps:10}); await page.mouse.up();
  assert.match(await page.locator("energy-power-graph-card .tip").textContent(), /Energy over selected period/);
  await page.mouse.click(20,20);
  assert.equal(await page.locator("energy-power-graph-card .tip").isVisible(), false);
  await page.evaluate(() => { const graph=document.querySelector('energy-power-graph-card'); graph.remove(); document.querySelector('main').append(graph); });
  await page.waitForSelector("energy-power-graph-card .hit");
  assert.equal(await page.evaluate(() => typeof document.querySelector('energy-power-graph-card')._energyOutsideHandler), "function");
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(errors,[]);
  console.log("Browser checks passed: light/dark render, SoC, range selection, clear, reconnect, mobile width.");
  await page.goto(`http://127.0.0.1:${server.address().port}/?calendar`);
  await page.waitForSelector("energy-power-graph-card .energy-bar");
  assert.equal(await page.evaluate(()=>document.querySelector('energy-power-graph-card')._data.period),"day");
  assert.equal(await page.locator("energy-power-graph-card .soc-line").count(),0);
  assert.ok(await page.locator("energy-power-graph-card .energy-bar").evaluateAll(bars=>bars.every(bar=>Number(bar.dataset.value)>0)));
  await page.waitForSelector('energy-power-graph-card .saving-asset');
  await page.locator('energy-power-graph-card select[aria-label="Savings attribution"]').selectOption('order');
  await page.locator('energy-power-graph-card [data-move][data-step="-1"]:enabled').first().click();
  await page.locator('energy-power-graph-card [data-investment]').first().fill('5000');
  await page.locator('energy-power-graph-card [data-investment]').first().dispatchEvent('change');
  await page.locator('energy-power-graph-card input[data-series-key^="energy:solar"]').uncheck();
  assert.equal(await page.locator('energy-power-graph-card .energy-bar[data-class="solar:production"]').count(),0);
  await page.locator('energy-power-graph-card input[data-series-key^="energy:solar"]').check();
  const solarGroup=page.locator('energy-power-graph-card [data-series-group="solar"]');
  await solarGroup.uncheck();assert.equal(await page.locator('energy-power-graph-card input[data-series-key^="energy:solar"]').isChecked(),false);
  await solarGroup.check();
  const energyHit=await page.locator('energy-power-graph-card .hit').boundingBox();
  await page.mouse.move(energyHit.x+energyHit.width*.4,energyHit.y+energyHit.height*.3);
  const hoverPanel=page.locator('energy-power-graph-card .tip');
  await hoverPanel.waitFor({state:'visible'});
  assert.equal(await hoverPanel.locator('.hover-columns').count(),1);
  await hoverPanel.hover();
  await page.waitForTimeout(350);
  assert.equal(await hoverPanel.isVisible(),true);
  assert.equal(await hoverPanel.evaluate(element=>element.scrollWidth>element.clientWidth),false);
  await page.screenshot({path:'build-hover.png',fullPage:true});
  await page.mouse.wheel(0,350);
  await page.waitForTimeout(100);
  assert.ok(await hoverPanel.evaluate(element=>element.scrollTop>0));
  await hoverPanel.focus();await page.keyboard.press('Escape');
  assert.equal(await hoverPanel.isVisible(),false);
  await page.locator('energy-power-graph-card [data-series-group="battery:charge"]').uncheck();
  assert.equal(await page.locator('energy-power-graph-card .energy-bar[data-class="battery:charge"]').count(),0);
  assert.ok(await page.locator('energy-power-graph-card .energy-bar[data-class="battery:discharge"]').count());
  await page.locator('energy-power-graph-card [data-series-group="battery:charge"]').check();
  const curtail=page.locator('energy-power-graph-card [aria-label="Allow solar curtailment in replay"]');
  assert.equal(await curtail.isChecked(),false);await curtail.check();assert.equal(await curtail.isChecked(),true);await curtail.uncheck();
  await page.screenshot({path:"docs/preview-energy.png",fullPage:true});
  await page.locator('energy-power-graph-card [aria-label="Savings attribution"]').selectOption('hindsight');
  for(const [field,value] of [['capacity','42'],['charge','5'],['discharge','5']]) {
    const input=page.locator(`energy-power-graph-card [data-hindsight-field="${field}"]`);
    await input.fill(value);await input.dispatchEvent('change');
  }
  assert.equal(await page.locator('energy-power-graph-card .hindsight-run').isEnabled(),true);
  await page.evaluate(()=>{const root=document.querySelector('energy-power-graph-card').shadowRoot;root.querySelector('.hindsight-run').click();root.querySelector('.hindsight-cancel').click();});
  await page.waitForFunction(()=>document.querySelector('energy-power-graph-card').shadowRoot.querySelector('.hindsight-status')?.textContent.includes('cancelled'));
  await page.locator('energy-power-graph-card .hindsight-run').click();
  await page.waitForFunction(()=>{const card=document.querySelector('energy-power-graph-card');return card._hindsightState?.error || card.shadowRoot.querySelector('.hindsight-status')?.textContent.startsWith('Optimal');},{},{timeout:60000});
  assert.match(await page.locator('energy-power-graph-card .hindsight-status').textContent(),/^Optimal/);
  assert.ok(await page.locator('energy-power-graph-card .saving-asset').count());
  await page.locator('energy-power-graph-card .hindsight-run').click();
  assert.match(await page.locator('energy-power-graph-card .hindsight-status').textContent(),/cached/);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.screenshot({path:'docs/preview-hindsight.png',fullPage:true});
  assert.ok(await page.locator('energy-power-graph-card .cost-reconciliation').count());
  assert.match(await page.locator('energy-power-graph-card .savings-panel').textContent(),/same covered hours/);
  await page.evaluate(()=>{
    const graph=document.querySelector('energy-power-graph-card');window.cleanHindsightData=graph._data;
    graph._data={...graph._data,savings:{...graph._data.savings,hours:graph._data.savings.hours.map((hour,index)=>index===3 ? {start:hour.start,error:'Synthetic missing energy',missingEnergyIds:['sensor.test_pv']} : hour)}};
    graph._render();
  });
  assert.equal(await page.locator('energy-power-graph-card .hindsight-run').isEnabled(),true);
  await page.locator('energy-power-graph-card .hindsight-run').click();
  await page.waitForFunction(()=>document.querySelector('energy-power-graph-card').shadowRoot.querySelector('.hindsight-status')?.textContent.startsWith('Optimal'),{},{timeout:60000});
  assert.match(await page.locator('energy-power-graph-card .gap-diagnostics').textContent(),/1 excluded hours/);
  await page.locator('energy-power-graph-card [aria-label="Hindsight missing data"]').selectOption('strict');
  assert.equal(await page.locator('energy-power-graph-card .hindsight-run').isEnabled(),false);
  await page.locator('energy-power-graph-card [aria-label="Hindsight missing data"]').selectOption('chunks');
  await page.evaluate(()=>{const graph=document.querySelector('energy-power-graph-card');graph._data=window.cleanHindsightData;graph._render();});
  await page.locator('energy-power-graph-card [data-hindsight-field="charge"]').fill('6');
  await page.locator('energy-power-graph-card [data-hindsight-field="charge"]').dispatchEvent('change');
  assert.match(await page.locator('energy-power-graph-card .hindsight-status').textContent(),/Press Run/);
  await page.locator('energy-power-graph-card [aria-label="Savings attribution"]').selectOption('order');
  assert.deepEqual(solverNetwork,[]);
  console.log('Hindsight checks passed: bundled worker solve, cancel, cached result, input invalidation, mobile layout.');
  await page.evaluate(()=>window.setHistoryDays(365));
  await page.waitForFunction(()=>document.querySelector('energy-power-graph-card')._data?.period==='month');
  await page.evaluate(()=>window.setHistoryDays(1));
  await page.waitForFunction(()=>!document.querySelector('energy-power-graph-card')._data?.energy);
  await page.locator('energy-power-graph-card select[aria-label="History view"]').selectOption('energy');
  await page.waitForFunction(()=>document.querySelector('energy-power-graph-card')._data?.energy);
  assert.equal(await page.evaluate(()=>document.querySelector('energy-power-graph-card')._data.period),"hour");
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.locator('energy-power-graph-card select[aria-label="Energy bucket size"]').selectOption('week');
  await page.waitForFunction(()=>document.querySelector('energy-power-graph-card')._data?.period==='week');
  await page.locator('energy-power-graph-card select[aria-label="History range"]').selectOption('rolling');
  await page.locator('energy-power-graph-card input[aria-label="Last hours"]').fill('6');
  await page.locator('energy-power-graph-card input[aria-label="Last hours"]').dispatchEvent('change');
  await page.waitForFunction(()=>document.querySelector('energy-power-graph-card')._rollingHours===6);
  await page.locator('energy-power-graph-card button[aria-label="Now"]').click();
  await page.waitForFunction(()=>document.querySelector('energy-power-graph-card')._mode==='power' && !document.querySelector('energy-power-graph-card')._data?.energy);
  assert.equal(await page.locator('energy-power-graph-card .time-tick').count(),5);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.deepEqual(errors,[]);
  console.log("Calendar checks passed: day/week/year ranges, automatic modes, manual hourly energy, mobile width.");
  const profiles = process.env.BEC_ENGINE === "webkit" ? ["iPhone 13", "iPad (gen 7)"] : ["Pixel 7", "Galaxy Tab S4"];
  for (const profile of profiles) {
    for (const late of [false, true]) {
      const context = await browser.newContext(devices[profile]);
      const phone = await context.newPage();
      const mobileErrors = []; phone.on("pageerror", error => mobileErrors.push(error.message));
      await phone.goto(`http://127.0.0.1:${server.address().port}/?${late ? "late" : "normal"}`);
      await phone.waitForSelector("energy-power-flow-card svg");
      await phone.waitForSelector("energy-power-graph-card .hit");
      assert.equal(await phone.locator('energy-power-flow-card [data-k="soc"] text').textContent(), "64%");
      assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await phone.locator("energy-power-graph-card .hit").tap();
      assert.deepEqual(mobileErrors, [], `${profile} initial load ${late ? "late" : "normal"}`);
      console.log(`Fresh mobile load passed: ${profile}, ${late ? "late" : "normal"} config, engine ${process.env.BEC_ENGINE || "chromium"}`);
      await context.close();
    }
  }
} finally { await browser.close(); await new Promise(resolve=>server.close(resolve)); }
