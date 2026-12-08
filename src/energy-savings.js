import { energyConnections, bucketValues, fillBeforeFirstData, fillLongEnergyGaps } from "./energy-history.js";

export const assetKey = node => `${node.kind}:${[...(node.energyIds || [])].sort().join("|")}`;
export const sourceKey = source => `${source.type}:${[source.stat_energy_from,source.stat_energy_to,source.stat_energy_from_grid,source.stat_energy_from_solar,source.stat_energy_to_home,source.stat_energy_to_grid,...(source.flow_from || []).map(flow=>flow.stat_energy_from),...(source.flow_to || []).map(flow=>flow.stat_energy_to),...(!source.stat_energy_from && !source.stat_energy_to ? [source.power_config?.stat_rate,source.power_config?.stat_rate_from,source.power_config?.stat_rate_to] : [])].filter(Boolean).sort().join("|") || source.name || "unnamed"}`;

export function savingsSources(prefs, info={}) {
  const connections=energyConnections(prefs), bySource=new Map();
  for (const node of connections.filter(n=>n.kind==="solar" || n.kind==="battery")) {
    if (!bySource.has(node.sourceIndex)) bySource.set(node.sourceIndex,{key:sourceKey(prefs.energy_sources[node.sourceIndex]),label:node.label,kind:node.kind,capacity:prefs.energy_sources[node.sourceIndex].capacity,entity_capacity:prefs.energy_sources[node.sourceIndex].entity_capacity,terms:[]});
    bySource.get(node.sourceIndex).terms.push(node);
  }
  const grids=(prefs.energy_sources || []).filter(n=>n.type==="grid");
  if (grids.length!==1) return {assets:[...bySource.values()],error:"Savings replay requires one grid connection."};
  const grid=grids[0];
  const imports=grid.stat_energy_from ? [grid] : (grid.flow_from || []);
  const exports=grid.stat_energy_to ? [{...grid,entity_energy_price:grid.entity_energy_price_export,number_energy_price:grid.number_energy_price_export}] : (grid.flow_to || []);
  if (imports.length!==1 || exports.length>1) return {assets:[...bySource.values()],error:"Savings replay requires one import tariff and at most one export tariff."};
  const tariff=(flow,direction)=> {
    const id=flow?.[direction==="import" ? "stat_energy_from" : "stat_energy_to"];
    return {id,cost:flow?.[direction==="import" ? "stat_cost" : "stat_compensation"] || info.cost_sensors?.[id],price:flow?.entity_energy_price,fixed:flow?.number_energy_price};
  };
  return {assets:[...bySource.values()],buy:tariff(imports[0],"import"),sell:tariff(exports[0],"export")};
}

const time=value=>typeof value==="number" ? (Math.abs(value)<1e11 ? value*1000 : value) : Date.parse(value);
const rowAt=(stats,id,start)=>stats[id] instanceof Map ? stats[id].get(start) : stats[id]?.find(row=>time(row.start)===start);
const change=(stats,id,start)=>id ? rowAt(stats,id,start)?.change : 0;

// Signed monetary changes are valid: negative wholesale prices must stay negative.
function rate(stats, tariff, energy, start) {
  const cost=change(stats,tariff.cost,start);
  if (energy>1e-9 && tariff.cost && Number.isFinite(cost)) return {value:cost/energy,derived:true};
  const price=tariff.price ? rowAt(stats,tariff.price,start)?.mean : undefined;
  if (Number.isFinite(price)) return {value:price*(tariff.priceFactor || 1)};
  if (typeof tariff.fixed==="number" && Number.isFinite(tariff.fixed)) return {value:tariff.fixed,fixed:true};
  return {value:NaN};
}
const bill=(net,buy,sell)=>Math.abs(net)<1e-9 ? 0 : net>0 ? net*buy : net*sell;

export function replayHour(model, stats, start) {
  const incoming=change(stats,model.buy.id,start),outgoing=change(stats,model.sell.id,start);
  if (![incoming,outgoing].every(x=>Number.isFinite(x) && x>=0)) return {start,error:"Missing grid energy",missingEnergyIds:[model.buy.id,model.sell.id].filter(id=>id && (!Number.isFinite(change(stats,id,start)) || change(stats,id,start)<0))};
  const assets=model.assets.map(asset=>asset.terms.reduce((sum,term)=>sum+term.sign*term.energyIds.reduce((s,id)=>{
    const value=change(stats,id,start);return s+(Number.isFinite(value) && value>=0 ? value : NaN);
  },0),0));
  if (!assets.every(Number.isFinite)) return {start,error:"Missing asset energy outside the assumed-zero policy",missingEnergyIds:[...new Set(model.assets.flatMap(a=>a.terms.flatMap(t=>t.energyIds)))].filter(id=>!Number.isFinite(change(stats,id,start)) || change(stats,id,start)<0)};
  const buy=rate(stats,model.buy,incoming,start),sell=rate(stats,model.sell,outgoing,start);
  const net=incoming-outgoing;
  if(net+assets.reduce((a,b)=>a+b,0)<-1e-6) return {start,error:"Inconsistent energy balance: inferred household consumption is negative"};
  const modeled=bill(net,buy.value,sell.value);
  // Preserve measured bill, including simultaneous gross import/export; model only the counterfactual delta.
  const importCost=change(stats,model.buy.cost,start),exportIncome=change(stats,model.sell.cost,start);
  const actual=(Number.isFinite(importCost) && model.buy.cost ? importCost : incoming===0 ? 0 : incoming*buy.value)
    -(Number.isFinite(exportIncome) && model.sell.cost ? exportIncome : outgoing===0 ? 0 : outgoing*sell.value);
  const without=assets.map(value=>bill(net+value,buy.value,sell.value));
  const baseline=bill(net+assets.reduce((a,b)=>a+b,0),buy.value,sell.value);
  const actualEstimated=(incoming>0 && !(model.buy.cost && Number.isFinite(importCost))) || (outgoing>0 && !(model.sell.cost && Number.isFinite(exportIncome)));
  const recordedFlows={import:incoming,export:outgoing,charge:0,discharge:0};
  for(const asset of model.assets.filter(a=>a.kind==="battery"))for(const term of asset.terms)recordedFlows[term.sign<0 ? "charge" : "discharge"]+=term.energyIds.reduce((v,id)=>v+change(stats,id,start),0);
  return {start,net,assets,recordedFlows,actualEstimated,solar:assets.map((value,i)=>model.assets[i].kind==="solar" ? value : 0),buy:buy.value,sell:sell.value,actual,modeled,without,baseline,fixed:buy.fixed || sell.fixed};
}

export function valueHour(hour, order, method, curtail=false) {
  if (hour.error) return hour;
  const solar=hour.solar || hour.assets.map(()=>0),totalSolar=solar.reduce((a,b)=>a+b,0);
  const scenarioBill=(net,availableSolar)=>bill(curtail && hour.sell<0 && net<0 ? net+Math.min(-net,Math.max(0,availableSolar)) : net,hour.buy,hour.sell);
  const modeled=scenarioBill(hour.net,totalSolar);
  const baseline=scenarioBill(hour.net+hour.assets.reduce((a,b)=>a+b,0),0);
  const total=baseline-modeled;
  let values;
  if (method==="order") {
    let net=hour.net+hour.assets.reduce((a,b)=>a+b,0),availableSolar=0;
    values=new Array(hour.assets.length);
    for (const index of order) {
      const next=net-hour.assets[index],nextSolar=availableSolar+solar[index];
      values[index]=scenarioBill(net,availableSolar)-scenarioBill(next,nextSolar);
      net=next;availableSolar=nextSolar;
    }
  } else values=hour.assets.map((value,i)=>scenarioBill(hour.net+value,totalSolar-solar[i])-modeled);
  if (![total,hour.actual,...values].every(Number.isFinite)) return {...hour,error:"Missing historical tariff for a required import/export direction"};
  return {...hour,values,total,curtail};
}

// Time-weighted raw price history, requiring a known price for the entire hour.
export function hourlyPriceHistory(rows,start,end) {
  const points=(rows || []).map(row=>{
    const raw=row.s ?? row.state;
    return {t:time(row.lu ?? row.last_updated ?? row.lc ?? row.last_changed),v:raw===undefined || String(raw).trim()==="" ? NaN : Number(raw)};
  }).filter(p=>Number.isFinite(p.t)).sort((a,b)=>a.t-b.t);
  const result=new Map();let index=0,current=NaN;
  for(let hour=start;hour+3600000<=end;hour+=3600000) {
    while(index<points.length && points[index].t<=hour) current=points[index++].v;
    let at=hour,sum=0,valid=true;
    while(at<hour+3600000) {
      const next=Math.min(hour+3600000,index<points.length ? points[index].t : Infinity);
      if(next>at) {if(!Number.isFinite(current)) valid=false;else sum+=current*(next-at);at=next;}
      if(index<points.length && points[index].t<=at) current=points[index++].v;
    }
    if(valid) result.set(hour,{start:hour,mean:sum/3600000});
  }
  return result;
}

export async function loadSavings(hass,prefs,range,policy={}) {
  if (range.end-range.start>367*86400000) return {error:"Select a range of at most one year for hourly savings replay."};
  const info=await hass.callWS({type:"energy/info"});
  const model=savingsSources(prefs,info);
  if (model.error || !model.assets.length) return {...model,error:model.error || "No solar or battery energy counters configured."};
  for(const tariff of [model.buy,model.sell]) {
    const unit=hass.states?.[tariff.price]?.attributes?.unit_of_measurement || "";
    tariff.priceFactor=/^(?:c|¢)\/kWh$/i.test(unit) ? 0.01 : /\/Wh$/i.test(unit) ? 1000 : 1;
  }
  const first=Math.floor(range.start/3600000)*3600000,last=Math.min(range.end,Date.now());
  const ids=[...new Set([...model.assets.flatMap(a=>a.terms.flatMap(t=>t.energyIds)),...[model.buy,model.sell].flatMap(t=>[t.id,t.cost,t.price])].filter(Boolean))];
  const stats=await hass.callWS({type:"recorder/statistics_during_period",statistic_ids:ids,start_time:new Date(first).toISOString(),end_time:new Date(last).toISOString(),period:"hour",types:["change","mean"],units:{energy:"kWh"}});
  const indexed=Object.fromEntries(Object.entries(stats).map(([id,rows])=>[id,new Map(rows.map(row=>[time(row.start),row]))]));
  const hourlyBuckets=[];
  for(let start=first;start<last;start+=3600000) hourlyBuckets.push({start,end:start+3600000});
  const assumedByHour=new Map();
  const energyIds=[...new Set([...model.assets.flatMap(a=>a.terms.flatMap(t=>t.energyIds)),model.buy.id,model.sell.id].filter(Boolean))];
  for(const id of energyIds) {
    const values=bucketValues(stats[id],hourlyBuckets);
    const before=fillBeforeFirstData(values,hourlyBuckets,policy.starts?.[id]);
    const gaps=fillLongEnergyGaps(values,hourlyBuckets,policy.gaps?.[id] || []);
    for(let i=0;i<values.length;i++) if(before[i] || gaps[i]) {
      const start=hourlyBuckets[i].start;
      indexed[id] ||= new Map();
      if(!Number.isFinite(indexed[id].get(start)?.change) || indexed[id].get(start).change<0) indexed[id].set(start,{...indexed[id].get(start),start,change:values[i]});
      if(!assumedByHour.has(start)) assumedByHour.set(start,[]);
      assumedByHour.get(start).push(id);
    }
  }
  const missingPrices=[...new Set([model.buy,model.sell].map(t=>t.price).filter(id=>id && Array.from({length:Math.ceil((last-first)/3600000)},(_,i)=>first+i*3600000).some(start=>!Number.isFinite(indexed[id]?.get(start)?.mean))))];
  if(missingPrices.length) {
    // Bound raw-history volume; long-term mean statistics remain preferred for older ranges.
    const historyStart=Math.max(first,Math.ceil((last-31*86400000)/3600000)*3600000);
    try {
      const history=await hass.callWS({type:"history/history_during_period",start_time:new Date(historyStart).toISOString(),end_time:new Date(last).toISOString(),entity_ids:missingPrices,include_start_time_state:true,significant_changes_only:false,minimal_response:true,no_attributes:true});
      for(const id of missingPrices) {
        indexed[id] ||= new Map();
        for(const [start,row] of hourlyPriceHistory(history[id],historyStart,last)) if(!Number.isFinite(indexed[id].get(start)?.mean)) indexed[id].set(start,row);
      }
    }catch { /* Missing tariffs remain unknown; never substitute a live price. */ }
  }
  const hours=[];
  for(let start=first;start<last;start+=3600000) {
    hours.push(start<range.start || start+3600000>last ? {start,error:"Partial hour excluded"} : {...replayHour(model,indexed,start),assumed:assumedByHour.get(start) || []});
  }
  return {...model,hours,start:range.start,end:last,currency:hass.config?.currency || "",resolution:"hour"};
}

export function summarizeSavings(data,start,end,method="marginal",keys=[],curtail=false) {
  if (data.error) return {error:data.error};
  const order=[...new Set([...keys.map(key=>data.assets.findIndex(a=>a.key===key)).filter(i=>i>=0),...data.assets.map((_,i)=>i)])];
  const result={values:new Array(data.assets.length).fill(0),total:0,actual:0,covered:0,expected:Math.max(0,Math.min(end,data.end)-Math.max(start,data.start))/3600000,reasons:new Set(),fixed:false,buyRates:[],sellRates:[],assumed:new Set(),assumedHours:0};
  for(const raw of data.hours) {
    if(raw.start>=end || raw.start+3600000<=start) continue;
    const hour=raw.start<start || raw.start+3600000>end ? {error:"Partial hour excluded"} : valueHour(raw,order,method,curtail);
    if(hour.error) {result.reasons.add(hour.error);continue;}
    if(hour.assumed?.length) {result.assumedHours++;hour.assumed.forEach(id=>result.assumed.add(id));}
    if(Number.isFinite(hour.buy))result.buyRates.push(hour.buy);if(Number.isFinite(hour.sell))result.sellRates.push(hour.sell);
    result.covered++;result.total+=hour.total;result.actual+=hour.actual;result.fixed ||= hour.fixed;
    hour.values.forEach((v,i)=>result.values[i]+=v);
  }
  result.complete=result.covered>0 && Math.abs(result.covered-result.expected)<1e-6;
  return result;
}
