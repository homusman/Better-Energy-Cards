import {test} from "node:test";
import assert from "node:assert/strict";
import loadHighs from "highs";
import {prepareHindsight,capacityFromEnergy,solveHindsightScenario,runHindsight,summarizeHindsight} from "../src/hindsight-model.js";
const highs=await loadHighs();
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,`${a} != ${b}`);
const battery=(key,capacity=1)=>({key,label:key,kind:"battery",capacity,charge:1,discharge:1,efficiency:1});
function data(){return {assets:[battery('Leaf'),battery('Tesla')],order:[0,1],boundaryPct:0,seconds:5,curtail:false,hours:[{start:0,load:0,solar:[0,0],buy:0.1,sell:0.05,assumed:[]},{start:3600000,load:1,solar:[0,0],buy:0.5,sell:0.05,assumed:[]}]};}

test("remaining Leaf takes over Tesla's work under an independent optimum",async()=>{
 const input=data(),result=await runHindsight(highs,input);
 close(result.scenarios[0].cost,0.5);close(result.scenarios[1].cost,0.1);close(result.scenarios[2].cost,0.1);
 const sum=summarizeHindsight(result,0,7200000);close(sum.values[0],0.4);close(sum.values[1],0);close(sum.values.reduce((a,b)=>a+b,0),sum.total);
});
test("storage crosses midnight and is allocated to the most valuable later interval",()=>{
 const input=data();input.assets=[battery('Leaf')];input.hours=[{...input.hours[0],start:23*3600000},{...input.hours[1],start:24*3600000,buy:0.2},{...input.hours[1],start:25*3600000,buy:0.8}];
 close(solveHindsightScenario(highs,input,[0]).cost,0.3);
});
test("matching terminal energy prevents free initial energy",()=>{
 const input=data();input.assets=[battery('Leaf')];input.boundaryPct=100;input.hours=[{...input.hours[1],start:0,buy:0.5}];
 close(solveHindsightScenario(highs,input,[0]).cost,0.5);
});
test("power and efficiency constraints affect achievable savings",()=>{
 const input=data();input.assets=[{...battery('Leaf'),charge:0.5,discharge:0.5}];close(solveHindsightScenario(highs,input,[0]).cost,0.3);
 input.assets=[{...battery('Leaf'),capacity:2,efficiency:0.81}];close(solveHindsightScenario(highs,input,[0]).cost,0.195);
});
test("negative prices cannot create simultaneous import/export or impossible battery cycling",()=>{
 const input={...data(),assets:[{key:'Solar',kind:'solar'}],hours:[{start:0,load:1,solar:[1],buy:-0.1,sell:0.2,assumed:[]}]};
 close(solveHindsightScenario(highs,input,[0]).cost,0);
 const loss={...data(),assets:[{...battery('Leaf'),efficiency:0.81}],boundaryPct:50,hours:[{start:0,load:0,solar:[0],buy:-0.1,sell:-0.2,assumed:[]}]};
 close(solveHindsightScenario(highs,loss,[0]).cost,0);
});
test("optional solar curtailment is a scenario decision and does not hide battery-only exports",()=>{
 const input={...data(),assets:[{key:'Solar',kind:'solar'}],curtail:true,hours:[{start:0,load:0,solar:[2],buy:0,sell:-0.1,assumed:[]}]};
 close(solveHindsightScenario(highs,input,[0]).cost,0);input.curtail=false;close(solveHindsightScenario(highs,input,[0]).cost,0.2);
});
test("metadata uses usable Energy capacity and converts entity energy units",()=>{
 assert.equal(capacityFromEnergy({capacity:25},{}),25);
 assert.equal(capacityFromEnergy({entity_capacity:'cap'},{states:{cap:{state:'25000',attributes:{unit_of_measurement:'Wh'}}}}),25);
 assert.equal(capacityFromEnergy({entity_capacity:'cap'},{states:{cap:{state:'unavailable',attributes:{unit_of_measurement:'Wh'}}}}),undefined);
});
test("preparation refuses unknown power limits, internal gaps and missing rates unless explicitly supplied",()=>{
 const base={assets:[{key:'Leaf',kind:'battery',label:'Leaf'}],start:0,end:7200000,hours:[{start:0,net:0,assets:[0],buy:NaN,sell:0.1},{start:3600000,net:0,assets:[0],buy:0.3,sell:0.1}]};
 assert.throws(()=>prepareHindsight(base,{}),/capacity/);
 const settings={batteries:{Leaf:{capacity:25,charge:5,discharge:5}},importFallback:0.3};
 const payload=prepareHindsight(base,settings);assert.equal(payload.hours[0].fallback,true);
 assert.throws(()=>prepareHindsight(base,{...settings,importFallback:undefined}),/Historical import/);
 base.hours[1].error='Missing PV';assert.throws(()=>prepareHindsight(base,settings),/Missing energy/);
});
