import {test} from "node:test";
import assert from "node:assert/strict";
import loadHighs from "highs";
import {prepareHindsight,capacityFromEnergy,solveHindsightScenario,runHindsight,summarizeHindsight} from "../src/hindsight-model.js";
import {loadObservedHistory} from "../src/observed-history.js";
const highs=await loadHighs(),H=3600000;
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,`${a} != ${b}`);
const battery=(key,capacity=1)=>({key,label:key,kind:"battery",capacity,charge:1,discharge:1,efficiency:1});
function data(){return {assets:[battery('Leaf'),battery('Tesla')],order:[0,1],chunkStarts:[0],seconds:5,curtail:false,hours:[{start:0,load:0,solar:[0,0],buy:0.1,sell:0.05,assumed:[],observedCharge:1,observedDischarge:0,socStart:[0,0],socEnd:[0,1],observedNet:1,recordedCost:0.1},{start:H,load:1,solar:[0,0],buy:0.5,sell:0.05,assumed:[],observedCharge:0,observedDischarge:1,socStart:[0,1],socEnd:[0,0],observedNet:0,recordedCost:0}]};}
test("Leaf can take over Tesla's observed work; full cost stays recorded",async()=>{
 const result=await runHindsight(highs,data()),sum=summarizeHindsight(result,0,2*H);
 close(result.scenarios[0].cost,0.5);close(result.scenarios[1].cost,0.1);close(sum.full,0.1);close(sum.values[0],0.4);close(sum.values[1],0);close(sum.values.reduce((a,b)=>a+b,0),sum.total);assert.equal(result.scenarios.at(-1).recorded,true);
});
test("energy is allocated to the most valuable permitted hours across midnight",()=>{
 const input=data();input.assets=[battery('Leaf')];input.hours=[{...input.hours[0],start:23*H},{...input.hours[1],start:24*H,buy:0.2,observedNet:1,recordedCost:0.2},{...input.hours[1],start:25*H,buy:0.8}];
 close(solveHindsightScenario(highs,input,[0]).cost,0.3);
});
test("no additional charging or discharging outside the observed envelope",()=>{
 const input=data();input.hours[0].observedCharge=0;close(solveHindsightScenario(highs,input,[0]).cost,0.5);
 input.hours[0].observedCharge=0.25;close(solveHindsightScenario(highs,input,[0]).cost,0.4);
 input.hours[1].observedDischarge=0;close(solveHindsightScenario(highs,input,[0]).cost,0.5);
});
test("measured terminal inventory may differ from the start without a nightly reset",()=>{
 const input=data();input.assets=[battery('Leaf')];input.hours=[{...input.hours[1],start:0,socStart:[1],socEnd:[0.5],observedNet:0.5,recordedCost:0.25}];
 close(solveHindsightScenario(highs,input,[0]).flows[0].discharge,0.5);
 input.hours[0].socEnd=[1];close(solveHindsightScenario(highs,input,[0]).cost,0.5);
});
test("capacity, power, efficiency and measured endpoints remain hard constraints",()=>{
 const input=data();input.assets=[{...battery('Leaf'),charge:0.5,discharge:0.5}];close(solveHindsightScenario(highs,input,[0]).cost,0.3);
 input.assets=[{...battery('Leaf'),efficiency:0.81}];close(solveHindsightScenario(highs,input,[0]).cost,0.195);
 input.hours[0].socStart=[0];input.hours.at(-1).socEnd=[1];input.hours[0].observedCharge=0;
 assert.throws(()=>solveHindsightScenario(highs,input,[0]),/Scenario did not reach/);
});
test("separate chunks have independent measured endpoints, never energy across gaps",()=>{
 const input=data();input.assets=[battery('Leaf')];input.chunkStarts=[0,1];input.hours[0]={...input.hours[0],socStart:[0],socEnd:[0.5]};input.hours[1]={...input.hours[1],start:3*H,socStart:[0],socEnd:[0]};
 const result=solveHindsightScenario(highs,input,[0]);close(result.flows[0].charge,0.5);close(result.flows[1].discharge,0);close(result.cost,0.55);
});
test("recorded cost adjustments telescope and negative increments are preserved",async()=>{
 const input=data();input.hours[1].recordedCost=0.2;
 const result=await runHindsight(highs,input),summary=summarizeHindsight(result,0,2*H);
 close(summary.full,0.3);close(summary.values.reduce((a,b)=>a+b,0),summary.total);close(summary.total,0.4);
 // Recorded full operation may be worse than an optimised smaller system.
 input.hours[0].observedCharge=1;input.hours[1].buy=-0.5;input.hours[1].recordedCost=0;
 const negative=summarizeHindsight(await runHindsight(highs,input),0,2*H);assert.ok(negative.values[1]<0);
});
test("metadata converts usable capacity units",()=>{
 assert.equal(capacityFromEnergy({capacity:25},{}),25);assert.equal(capacityFromEnergy({entity_capacity:'cap'},{states:{cap:{state:'25000',attributes:{unit_of_measurement:'Wh'}}}}),25);
});
test("preparation validates configuration before loading, excludes gaps and honours strict mode",()=>{
 const base={assets:[{key:'Leaf',kind:'battery',label:'Leaf'}],start:0,end:2*H,hours:[{start:0,net:0,assets:[0],buy:0.1,sell:0.05,actual:0,assumed:[]},{start:H,error:'Missing PV'}]};
 assert.throws(()=>prepareHindsight(base,{}),/capacity/);const settings={batteries:{Leaf:{capacity:1,charge:1,discharge:1}}};assert.equal(prepareHindsight(base,settings),null);
 base.observed={0:{net:0,assets:[0],charge:0,discharge:0,socStart:[0],socEnd:[0]}};
 const payload=prepareHindsight(base,settings);assert.equal(payload.hours.length,1);assert.equal(payload.excluded.length,1);assert.equal('boundaryPct' in payload,false);assert.throws(()=>prepareHindsight(base,{...settings,gapMode:'strict'}),/Missing PV/);
});
test("history uses measured power despite zero counters and refuses stale or unavailable SoC",async()=>{
 const sources=[{kind:'grid',terms:[{id:'grid',sign:1}]},{kind:'battery',key:'Leaf',socId:'soc',terms:[{id:'bat',sign:1}]},{kind:'solar',key:'pv',terms:[{id:'pv',sign:1}]}];
 const input={powerSources:sources,assets:[{key:'Leaf',kind:'battery'},{key:'pv',kind:'solar',terms:[{energyIds:['pv_energy']}]}],start:0,end:2*H,hours:[{start:0,assumed:['pv_energy']},{start:H,assumed:['pv_energy']}]};
 const requests=[],hass={states:{grid:{attributes:{unit_of_measurement:'W'}},bat:{attributes:{unit_of_measurement:'kW'}},pv:{attributes:{unit_of_measurement:'kW'}}},callWS:async m=>{requests.push(m);return m.type.startsWith('recorder/') ? {grid:[{start:0,mean:500},{start:new Date(H).toISOString(),mean:500}],bat:[{start:0,mean:-1},{start:new Date(H).toISOString(),mean:1}],pv:[{start:0,mean:2}]} : {soc:[{lu:0,s:'50'},{lu:3600,s:'60'},{lu:7200,s:'unavailable'}]};}};
 const observed=await loadObservedHistory(hass,input);close(observed[0].net,0.5);close(observed[0].charge,1);close(observed[0].assets[1],2);close(observed[0].socEnd[0],0.6);assert.match(observed[H].error,/boundary SoC/);assert.equal(requests.length,2);
});
