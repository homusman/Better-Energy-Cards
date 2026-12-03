import {test} from "node:test";
import assert from "node:assert/strict";
import {historyMode,energyBuckets,energyConnections,bucketValues,zonedDate} from "../src/energy-history.js";

test("automatic mode and aggregation use the selected full range",()=>{
  assert.deepEqual(historyMode(0,86400000),{mode:"power",period:"hour"});
  assert.deepEqual(historyMode(0,7*86400000),{mode:"energy",period:"day"});
  assert.deepEqual(historyMode(0,365*86400000),{mode:"energy",period:"month"});
  assert.deepEqual(historyMode(0,86400000,"energy"),{mode:"energy",period:"hour"});
});
test("Sydney calendar buckets preserve 23/25-hour days and calendar months",()=>{
  const tz="Australia/Sydney";
  const spring=energyBuckets(zonedDate(2026,10,3,tz),zonedDate(2026,10,6,tz),"day",tz);
  assert.deepEqual(spring.map(b=>(b.end-b.start)/3600000),[24,23,24]);
  const autumn=energyBuckets(zonedDate(2026,4,4,tz),zonedDate(2026,4,7,tz),"day",tz);
  assert.deepEqual(autumn.map(b=>(b.end-b.start)/3600000),[24,25,24]);
  const months=energyBuckets(zonedDate(2026,1,1,tz),zonedDate(2027,1,1,tz),"month",tz);
  assert.equal(months.length,12);
  assert.equal((months[1].end-months[1].start)/86400000,28);
});
test("separate energy counters preserve simultaneous opposite flows and every battery",()=>{
 const nodes=energyConnections({energy_sources:[{type:"solar",stat_energy_from:"solar"},{type:"grid",stat_energy_from:"import",stat_energy_to:"export"},{type:"battery",name:"One",stat_energy_from:"out1",stat_energy_to:"in1"},{type:"battery",name:"Two",stat_energy_from:"out2",stat_energy_to:"in2"}]});
 assert.equal(nodes.length,7);
 assert.equal(nodes.filter(n=>n.kind==="battery").length,4);
 assert.deepEqual(nodes.find(n=>n.direction==="export").energyIds,["export"]);
 assert.equal(nodes.find(n=>n.direction==="charge").sign,-1);
});
test("missing statistics stay unknown, measured zero stays zero, invalid corrections are not energy",()=>{
 const start=1800000000000,buckets=[0,1,2,3].map(i=>({start:start+i*3600000,end:start+(i+1)*3600000}));
 const values=bucketValues([{start:start/1000,change:0},{start:new Date(start+3600000).toISOString(),change:2},{start:start+2*3600000,change:-9}],buckets);
 assert.equal(values[0],0);assert.equal(values[1],2);assert.ok(Number.isNaN(values[2]));assert.ok(Number.isNaN(values[3]));
});


test("weekly energy buckets follow Monday boundaries and preserve clipped range edges",()=>{
 const tz="Australia/Sydney",start=zonedDate(2026,10,1,tz),end=zonedDate(2026,11,1,tz);
 const weeks=energyBuckets(start,end,"week",tz);
 assert.equal(weeks.length,5);assert.equal(weeks[0].start,start);assert.equal(weeks.at(-1).end,end);
 assert.equal(weeks[0].end,zonedDate(2026,10,5,tz));
 for(let i=1;i<weeks.length;i++)assert.equal(weeks[i].start,weeks[i-1].end);
});
