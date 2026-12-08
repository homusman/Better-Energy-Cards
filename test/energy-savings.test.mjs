import {test} from "node:test";
import assert from "node:assert/strict";
import {savingsSources,replayHour,valueHour,summarizeSavings,loadSavings,hourlyPriceHistory} from "../src/energy-savings.js";

const prefs=()=>({energy_sources:[
 {type:"grid",stat_energy_from:"import",stat_energy_to:"export",stat_cost:"cost",stat_compensation:"income",number_energy_price:0.4,number_energy_price_export:0.1},
 {type:"solar",name:"Roof",stat_energy_from:"pv"},
 {type:"battery",name:"Leaf",stat_energy_from:"leaf_out",stat_energy_to:"leaf_in"},
 {type:"battery",name:"Tesla",stat_energy_from:"tesla_out",stat_energy_to:"tesla_in"},
]});
function hour(values={},start=0) {
 const model=savingsSources(prefs());
 const readings={import:0,export:2,cost:0,income:0.2,pv:5,leaf_out:0,leaf_in:1,tesla_out:0,tesla_in:1,...values};
 const stats=Object.fromEntries(Object.entries(readings).map(([id,change])=>[id,[{start,change}]]));
 return {model,stats,result:replayHour(model,stats,start)};
}
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);

test("marginal benefits are not additive while ordered increments telescope",()=>{
 const {result}=hour();
 const marginal=valueHour(result,[0,1,2],"marginal");
 close(marginal.values[0],1.4);close(marginal.values[1],-0.1);close(marginal.values[2],-0.1);close(marginal.total,0.6);
 assert.notEqual(marginal.values.reduce((a,b)=>a+b,0),marginal.total);
 for(const order of [[0,1,2],[1,2,0],[2,0,1]]) {
  const incremental=valueHour(result,order,"order");close(incremental.values.reduce((a,b)=>a+b,0),incremental.total);
 }
 assert.notEqual(valueHour(result,[0,1,2],"order").values[0],valueHour(result,[1,2,0],"order").values[0]);
});

test("recorded costs derive interval prices and retain negative wholesale costs",()=>{
 const {result}=hour({import:2,export:0,cost:-0.6,income:0,pv:1,leaf_in:0,tesla_in:0});
 close(result.buy,-0.3);close(result.actual,-0.6);
 const valued=valueHour(result,[0,1,2],"marginal");close(valued.values[0],-0.3);
 const negativeExport=hour({income:-0.2});close(negativeExport.result.sell,-0.1);close(negativeExport.result.actual,0.2);
});

test("missing unused-direction tariff stays unknown when a counterfactual requires it",()=>{
 const p=prefs();p.energy_sources[0].number_energy_price=null;
 const {stats}=hour();
 const result=valueHour(replayHour(savingsSources(p),stats,0),[0,1,2],"marginal");
 assert.match(result.error,/Missing historical tariff/);
});

test("missing asset data outside the configured zero policy stays unknown",()=>{
 const {model,stats}=hour();delete stats.pv;
 assert.match(replayHour(model,stats,0).error,/Missing asset energy/);
});

test("gross import/export preserves observed bill; replay changes net costs only",()=>{
 const {result}=hour({import:2,export:1,cost:0.8,income:0.1});
 close(result.actual,0.7);close(result.modeled,0.4);
 const value=valueHour(result,[0,1,2],"order");close(value.values.reduce((a,b)=>a+b,0),value.total);
});

test("legacy grid flow config and generated Energy cost sensors are discovered",()=>{
 const modern=prefs();modern.energy_sources[0].flow_from=[];modern.energy_sources[0].flow_to=[];assert.equal(savingsSources(modern).buy.id,"import");
 const model=savingsSources({energy_sources:[{type:"grid",flow_from:[{stat_energy_from:"imp",entity_energy_price:"price"}],flow_to:[{stat_energy_to:"exp",stat_compensation:"earn"}]},{type:"solar",stat_energy_from:"pv"}]},{cost_sensors:{imp:"generated_cost"}});
 assert.equal(model.buy.cost,"generated_cost");assert.equal(model.buy.price,"price");assert.equal(model.sell.cost,"earn");
});

test("coverage excludes partial/missing hours and cannot imply a complete period",()=>{
 const {model,result}=hour();
 const data={...model,start:0,end:7200000,hours:[result,{start:3600000,error:"Missing energy"}]};
 const total=summarizeSavings(data,0,7200000);assert.equal(total.covered,1);assert.equal(total.complete,false);assert.equal(total.expected,2);
 assert.ok(total.reasons.has("Missing energy"));
 const partial=summarizeSavings(data,60000,3600000);assert.equal(partial.covered,0);assert.ok(partial.reasons.has("Partial hour excluded"));
});

test("load uses historical hourly statistics and handles cents price units without live-price fallback",async()=>{
 const p=prefs();p.energy_sources[0].number_energy_price=null;p.energy_sources[0].entity_energy_price="tariff";
 const {stats}=hour();stats.tariff=[{start:0,mean:40}];
 const requests=[];const hass={config:{currency:"AUD"},states:{tariff:{state:"9999",attributes:{unit_of_measurement:"c/kWh"}}},callWS:async message=>{requests.push(message);return message.type==="energy/info" ? {} : stats;}};
 const data=await loadSavings(hass,p,{start:0,end:3600000});close(data.hours[0].buy,0.4);
 assert.equal(data.currency,"AUD");assert.equal(requests[1].period,"hour");
 assert.equal(valueHour(data.hours[0],[0,1,2],"marginal").error,undefined);
 const tooLong=await loadSavings(hass,p,{start:0,end:368*86400000});assert.match(tooLong.error,/one year/);
});


test("raw price history is time weighted and never fills unknown spans or looks ahead",()=>{
 const rows=[{lu:0,s:"0.2"},{lu:1800,s:"0.6"},{lu:3600,s:"unavailable"},{lu:5400,s:"0.4"},{lu:7200,s:"0.1"}];
 const hours=hourlyPriceHistory(rows,0,10800000);
 close(hours.get(0).mean,0.4);assert.equal(hours.has(3600000),false);close(hours.get(7200000).mean,0.1);
 assert.equal(hourlyPriceHistory([{lu:1800,s:"0.4"}],0,3600000).size,0);
});

test("partial financial support and disabling financial requests do not fabricate prices",async()=>{
 const p=prefs();p.energy_sources[0].entity_energy_price="price";p.energy_sources[0].number_energy_price=null;
 const {stats}=hour();const requests=[];
 const data=await loadSavings({config:{},callWS:async message=>{requests.push(message);return message.type==='energy/info' ? {} : message.type==='history/history_during_period' ? {price:[{lu:0,s:'0.4'}]} : stats;}},p,{start:0,end:3600000});
 close(data.hours[0].buy,0.4);assert.ok(requests.some(m=>m.type==='history/history_during_period'));
});


test("pre-first-data and long-gap energy zero assumptions also restore financial coverage",async()=>{
 const p=prefs();p.energy_sources.push({type:"solar",name:"New Solis PV",stat_energy_from:"new_pv"});
 const {stats}=hour();
 const hass={config:{currency:'AUD'},callWS:async message=>message.type==='energy/info' ? {} : stats};
 const unknown=await loadSavings(hass,p,{start:0,end:3600000});assert.match(unknown.hours[0].error,/Missing asset/);
 const pre=await loadSavings(hass,p,{start:0,end:3600000},{starts:{new_pv:7200000}});
 assert.equal(pre.hours[0].assets.at(-1),0);assert.deepEqual(pre.hours[0].assumed,['new_pv']);
 const summary=summarizeSavings(pre,0,3600000);assert.equal(summary.covered,1);assert.equal(summary.assumedHours,1);assert.ok(summary.assumed.has('new_pv'));
 const long=await loadSavings(hass,p,{start:0,end:3600000},{gaps:{new_pv:[{start:0,end:86400000}]}});
 assert.equal(summarizeSavings(long,0,3600000).covered,1);
 stats.new_pv=[{start:0,change:0.5}];
 const measured=await loadSavings(hass,p,{start:0,end:3600000},{starts:{new_pv:7200000}});
 assert.equal(measured.hours[0].assets.at(-1),0.5);
});


test("zero import price can still give charging a benefit by avoiding negative export costs",()=>{
 const p=prefs();Object.assign(p.energy_sources[0],{number_energy_price:0,number_energy_price_export:-0.05});
 const {stats}=hour({import:0,export:2,cost:0,income:-0.1,pv:5,leaf_in:1,tesla_in:1});
 const raw=replayHour(savingsSources(p),stats,0);
 const recorded=valueHour(raw,[0,1,2],'order');
 close(recorded.values[0],-0.2);close(recorded.values[1],0.05);close(recorded.values[2],0.05);close(recorded.total,-0.1);
 const curtailed=valueHour(raw,[0,1,2],'order',true);
 close(curtailed.values[0],0);close(curtailed.values[1],0);close(curtailed.values[2],0);close(curtailed.total,0);
 close(curtailed.actual,0.1);
 for(const order of [[0,1,2],[2,0,1],[1,2,0]]) {
  const estimate=valueHour(raw,order,'order',true);close(estimate.values.reduce((a,b)=>a+b,0),estimate.total);
 }
 const marginal=valueHour(raw,[0,1,2],'marginal',true);marginal.values.forEach(value=>close(value,0));
});

test("solar curtailment cannot erase export originating only from a battery",()=>{
 const p=prefs();Object.assign(p.energy_sources[0],{number_energy_price:0,number_energy_price_export:-0.05});
 const {stats}=hour({import:0,export:2,cost:0,income:-0.1,pv:0,leaf_in:0,leaf_out:2,tesla_in:0});
 const raw=replayHour(savingsSources(p),stats,0);
 const result=valueHour(raw,[0,1,2],'marginal',true);close(result.total,-0.1);close(result.values[1],-0.1);
});


test("assumed-uncommissioned energy remains usable by hindsight preparation",async()=>{
 const {prepareHindsight}=await import('../src/hindsight-model.js');
 const p=prefs();p.energy_sources.push({type:'solar',name:'Uncommissioned PV',stat_energy_from:'new_pv'});
 const {stats}=hour();const data=await loadSavings({config:{currency:'AUD'},callWS:async m=>m.type==='energy/info' ? {} : stats},p,{start:0,end:3600000},{starts:{new_pv:86400000}});
 const batteries=Object.fromEntries(data.assets.filter(a=>a.kind==='battery').map(a=>[a.key,{capacity:25,charge:5,discharge:5}]));
 data.observed=Object.fromEntries(data.hours.map(h=>[h.start,{net:h.net,assets:h.assets,charge:0,discharge:0,socStart:data.assets.map(()=>0.5),socEnd:data.assets.map(()=>0.5)}]));
 const prepared=prepareHindsight(data,{batteries});assert.equal(prepared.hours.length,1);assert.ok(prepared.hours[0].assumed.includes('new_pv'));assert.equal(prepared.excluded.length,0);
});
