import {test} from "node:test";
import assert from "node:assert/strict";
import {historyMode,energyBuckets,energyConnections,bucketValues,zonedDate,discoverEnergyStarts,fillBeforeFirstData,longEnergyGaps,fillLongEnergyGaps,discoverEnergyGaps} from "../src/energy-history.js";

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


test("only missing buckets strictly before proven first data become assumed zero",()=>{
 const buckets=[0,1,2,3,4].map(i=>({start:i*3600000,end:(i+1)*3600000}));
 const values=Float64Array.from([NaN,0,2,NaN,NaN]);
 const assumed=fillBeforeFirstData(values,buckets,2*3600000);
 assert.deepEqual([...values].slice(0,3),[0,0,2]);
 assert.ok(Number.isNaN(values[3]));assert.ok(Number.isNaN(values[4]));
 assert.deepEqual([...assumed],[1,0,0,0,0]);
 const unknown=Float64Array.from([NaN]);fillBeforeFirstData(unknown,buckets,undefined);assert.ok(Number.isNaN(unknown[0]));
});

test("discovery finds global first data outside the selected range, counts a recorded zero and caches by statistic",async()=>{
 const month=Date.parse("2026-11-01T00:00:00Z"),first=month+14*86400000+7*3600000;
 const requests=[];
 const hass={config:{time_zone:"UTC"},async callWS(request){requests.push(request);return Object.fromEntries(request.statistic_ids.map(id=>[id,[{start:request.period==="month" ? month : first,end:month+30*86400000,sum:0}]]));}};
 const cache=new Map(),now=Date.parse("2026-12-04T00:00:00Z");
 const result=await discoverEnergyStarts(hass,["new_pv"],cache,now);
 assert.equal(result.new_pv,first);
 assert.equal(requests[0].start_time,"1970-01-01T00:00:00.000Z");
 assert.equal(requests[0].end_time,new Date(now).toISOString());
 assert.equal(requests[1].period,"hour");
 assert.equal((Date.parse(requests[1].end_time)-Date.parse(requests[1].start_time))/86400000,30);
 await discoverEnergyStarts(hass,["new_pv"],cache,now+120000);assert.equal(requests.length,2);
});

test("failed discovery or a statistic with no recorded data never produces assumed zeros",async()=>{
 const cache=new Map(),now=1800000000000;
 const failed={async callWS(){throw new Error("No statistics access");}};
 assert.equal((await discoverEnergyStarts(failed,["missing"],cache,now)).missing,undefined);
 const empty={async callWS(){return {};}};
 assert.equal((await discoverEnergyStarts(empty,["empty"],cache,now)).empty,undefined);
});


test("a mixed bucket spanning first data flags its assumed-zero portion without filling later gaps",()=>{
 const buckets=[{start:0,end:86400000},{start:86400000,end:2*86400000}];
 const values=Float64Array.from([3,NaN]);
 assert.deepEqual([...fillBeforeFirstData(values,buckets,12*3600000)],[1,0]);
 assert.equal(values[0],3);assert.ok(Number.isNaN(values[1]));
});



test("old established readings no longer prevent zero assumptions during a long gap",()=>{
 const day=86400000,hour=3600000;
 const rows=[{start:new Date(0).toISOString(),end:new Date(day).toISOString(),sum:1},{start:new Date(day).toISOString(),end:new Date(2*day).toISOString(),sum:2},{start:new Date(10*day).toISOString(),end:new Date(11*day).toISOString(),sum:3}];
 const gaps=longEnergyGaps(rows,0,12*day,0,24,"day");
 assert.deepEqual(gaps,[{start:2*day,end:10*day},{start:11*day,end:12*day}]);
 const values=Float64Array.from([2,NaN,NaN]);
 const masks=fillLongEnergyGaps(values,[{start:day,end:2*day},{start:5*day,end:6*day},{start:12*day,end:13*day}],gaps,12*day);
 assert.equal(values[0],2);assert.equal(values[1],0);assert.ok(Number.isNaN(values[2]));assert.deepEqual([...masks],[0,1,0]);
 const short=longEnergyGaps([{start:new Date(0).toISOString(),end:new Date(hour).toISOString(),sum:0},{start:new Date(2*hour).toISOString(),end:new Date(3*hour).toISOString(),sum:0}],0,3*hour,0,24);
 assert.deepEqual(short,[]);
});

test("short windows inside a long outage use surrounding history and a configurable threshold",async()=>{
 const day=86400000,now=20*day;
 const hass={async callWS(request){assert.ok(Date.parse(request.start_time)<=8*day);return {pv:[]};}};
 const result=await discoverEnergyGaps(hass,["pv"],{start:10*day,end:11*day},{pv:day},24,now);
 assert.ok(result.gaps.pv.some(g=>g.start<=10*day && g.end>=11*day));
 assert.deepEqual((await discoverEnergyGaps(hass,["pv"],{start:10*day,end:11*day},{pv:day},0,now)).gaps,{});
 const failed=await discoverEnergyGaps({async callWS(){throw new Error("offline");}},["pv"],{start:10*day,end:11*day},{pv:day},24,now);
 assert.deepEqual(failed.gaps,{});assert.equal(failed.error,"offline");
});

test("unknown statistics without any proven record are not treated as intentional outages",()=>{
 assert.deepEqual(longEnergyGaps([],0,10*86400000,undefined,24),[]);
});
