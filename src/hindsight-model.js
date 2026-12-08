// Pure model/validation shared by the browser worker, tests and benchmarks.
const finite=(value,label,min,max)=>{if(typeof value!=="number" || !Number.isFinite(value) || value<min || value>max)throw new Error(`${label} must be between ${min} and ${max}`);return value;};
export function capacityFromEnergy(asset,hass) {
  if(typeof asset.capacity==="number" && Number.isFinite(asset.capacity) && asset.capacity>0)return asset.capacity;
  const state=hass?.states?.[asset.entity_capacity],value=Number(state?.state),unit=state?.attributes?.unit_of_measurement;
  return value>0 && ["Wh","kWh","MWh"].includes(unit) ? value*({Wh:0.001,kWh:1,MWh:1000}[unit]) : undefined;
}
export function prepareHindsight(data, settings={}, keys=[]) {
  if(!data || data.error)throw new Error(data?.error || "Energy history is not loaded");
  if(!data.assets.length || data.assets.length>12)throw new Error("Hindsight supports 1–12 assets");
  finite(settings.seconds ?? 20,"Time limit per scenario",1,120);
  const assets=data.assets.map(asset=>{
    if(asset.kind!=="battery")return {key:asset.key,label:asset.label,kind:asset.kind};
    const config=settings.batteries?.[asset.key] || {};
    return {key:asset.key,label:asset.label,kind:"battery",capacity:finite(config.capacity,"Usable battery capacity (kWh)",0.01,10000),charge:finite(config.charge,"Charge limit (kW)",0.001,1000),discharge:finite(config.discharge,"Discharge limit (kW)",0.001,1000),efficiency:finite(config.efficiency ?? 100,"Round-trip efficiency",50,100)/100};
  });
  if(assets.filter(a=>a.kind==="battery").length>6)throw new Error("Hindsight supports at most six batteries");
  if(!data.observed)return null;
  const gapMode=settings.gapMode || "chunks";
  if(!["chunks","strict"].includes(gapMode))throw new Error("Choose chunks or strict missing-data handling");
  for(const side of ["importFallback","exportFallback"])if(settings[side]!==undefined)finite(settings[side],side,-1000,1000);
  const first=Math.ceil(data.start/3600000)*3600000,expected=Math.max(0,Math.floor((data.end-first)/3600000));
  if(!expected || expected>8808)throw new Error("Select 1–8808 complete hourly intervals");
  const indexed=new Map(data.hours.map(hour=>[hour.start,hour])),hours=[],excluded=[],chunkStarts=[];
  let lastAccepted;
  for(let start=first;start+3600000<=data.end;start+=3600000) {
    const hour=indexed.get(start);
    try {
      if(!hour)throw new Error("Missing hourly record");
      if(hour.error)throw new Error(hour.error+(hour.missingEnergyIds?.length ? ": "+hour.missingEnergyIds.join(", ") : ""));
      const buy=Number.isFinite(hour.buy) ? hour.buy : settings.importFallback;
      const sell=Number.isFinite(hour.sell) ? hour.sell : settings.exportFallback;
      if(!Number.isFinite(buy))throw new Error("Missing historical import tariff");
      if(!Number.isFinite(sell))throw new Error("Missing historical export tariff");
      finite(buy,"Import tariff",-1000,1000);finite(sell,"Export tariff",-1000,1000);
      const observed=data.observed[start];
      if(!observed || observed.error)throw new Error(observed?.error || "Missing measured power history");
      if(!Number.isFinite(hour.actual))throw new Error("Missing recorded grid cost");
      const load=observed.net+observed.assets.reduce((a,b)=>a+b,0);
      finite(load,"Inferred household energy",-0.000001,100000);
      const solar=observed.assets.map((value,i)=>assets[i].kind==="solar" ? finite(value,"Solar energy",0,100000) : 0);
      if(lastAccepted===undefined || start!==lastAccepted+3600000)chunkStarts.push(hours.length);
      hours.push({observedCharge:finite(observed.charge,"Observed charge",0,100000),observedDischarge:finite(observed.discharge,"Observed discharge",0,100000),socStart:observed.socStart,socEnd:observed.socEnd,observedNet:observed.net,start,load:Math.max(0,load),solar,buy,sell,assumed:hour.assumed || [],fallback:!Number.isFinite(hour.buy) || !Number.isFinite(hour.sell) || Boolean(hour.fixed),recordedCost:Number.isFinite(hour.actual) ? hour.actual : null,recordedEstimated:hour.actualEstimated===true,recordedFlows:hour.recordedFlows || null,recordedModeled:hour.net>=0 ? hour.net*buy : hour.net*sell});
      lastAccepted=start;
    }catch(error) {
      if(gapMode==="strict")throw new Error(`Missing/invalid data at ${new Date(start).toISOString()}: ${error.message}`);
      excluded.push({start,reason:error.message});
    }
  }
  if(!hours.length)throw new Error(`No complete usable hours. ${excluded[0]?.reason || "Check energy and tariff data"}`);
  const order=[...new Set([...keys.map(key=>assets.findIndex(a=>a.key===key)).filter(i=>i>=0),...assets.map((_,i)=>i)])];
  return {assets,hours,order,expected,excluded,chunkStarts,gapMode,seconds:settings.seconds ?? 20,curtail:settings.curtail===true};
}
const terms=items=>items.filter(([c])=>c!==0).map(([c,name])=>`${c<0 ? "-" : "+"} ${Math.abs(c)} ${name}`).join(" ") || "0 i0";
export function buildHindsightLP(data,included) {
  const batteries=included.filter(i=>data.assets[i].kind==="battery"),N=data.hours.length;
  const objective=[],rows=[],bounds=[],binary=[];
  const chargeTotal=batteries.reduce((v,i)=>v+data.assets[i].charge,0),dischargeTotal=batteries.reduce((v,i)=>v+data.assets[i].discharge,0);
  for(let t=0;t<N;t++) {
    const h=data.hours[t],solar=included.reduce((v,i)=>v+h.solar[i],0),maxImport=h.load+chargeTotal,maxExport=solar+dischargeTotal;
    objective.push([h.buy,`i${t}`],[-h.sell,`x${t}`]);
    bounds.push(`0 <= i${t} <= ${maxImport}`,`0 <= x${t} <= ${maxExport}`);
    const balance=[[1,`i${t}`],[-1,`x${t}`]];
    if(data.curtail && solar>0) {bounds.push(`0 <= u${t} <= ${solar}`);balance.push([-1,`u${t}`]);}
    for(const b of batteries) {
      const a=data.assets[b],eta=Math.sqrt(a.efficiency),c=`c${b}_${t}`,d=`d${b}_${t}`;
      balance.push([-1,c],[1,d]);bounds.push(`0 <= ${c} <= ${a.charge}`,`0 <= ${d} <= ${a.discharge}`);
      objective.push([1e-8,c],[1e-8,d]);
      rows.push(`s${b}_${t}: ${terms([[1,`f${b}_${t}`],[-1,`e${b}_${t}`],[-eta,c],[1/eta,d]])} = 0`);
      if(a.efficiency<1) {
        const z=`b${b}_${t}`;binary.push(z);
        rows.push(`cm${b}_${t}: ${c} - ${a.charge} ${z} <= 0`,`dm${b}_${t}: ${d} + ${a.discharge} ${z} <= ${a.discharge}`);
      }
    }
    if(batteries.length)rows.push(`oc${t}: ${terms(batteries.map(b=>[1,`c${b}_${t}`]))} <= ${h.observedCharge}`,`od${t}: ${terms(batteries.map(b=>[1,`d${b}_${t}`]))} <= ${h.observedDischarge}`);
    rows.push(`g${t}: ${terms(balance)} = ${h.load-solar}`);
    // Prevent fictitious simultaneous import/export profit when hourly tariffs cross.
    if(h.buy<h.sell) {const z=`z${t}`;binary.push(z);rows.push(`im${t}: i${t} - ${maxImport} ${z} <= 0`,`xm${t}: x${t} + ${maxExport} ${z} <= ${maxExport}`);}
  }
  for(const b of batteries) {
    const a=data.assets[b];
    for(let t=0;t<N;t++) {
      bounds.push(`0 <= e${b}_${t} <= ${a.capacity}`,`0 <= f${b}_${t} <= ${a.capacity}`);
      const start=t===0 || (data.chunkStarts || []).includes(t),end=t===N-1 || (data.chunkStarts || []).includes(t+1);
      if(start)rows.push(`start${b}_${t}: e${b}_${t} = ${finite(data.hours[t].socStart?.[b],"Measured start SoC",0,1)*a.capacity}`);
      else rows.push(`link${b}_${t}: e${b}_${t} - f${b}_${t-1} = 0`);
      if(end)rows.push(`end${b}_${t}: f${b}_${t} = ${finite(data.hours[t].socEnd?.[b],"Measured end SoC",0,1)*a.capacity}`);
    }
  }
  return {text:`Minimize
 obj: ${terms(objective)}
Subject To
 ${rows.join("\n ")}
Bounds
 ${bounds.join("\n ")}
${binary.length ? "Binary\n "+binary.join(" ")+"\n" : ""}End`,batteries,integers:binary.length};
}
export function solveHindsightScenario(highs,data,included) {
  const built=buildHindsightLP(data,included),started=performance.now();
  const model=highs.createModel({format:"lp",data:built.text});
  try {
    model.options.set({output_flag:false,time_limit:data.seconds,mip_rel_gap:0.000001});
    model.run();
    if(model.getModelStatus()!==highs.constants.modelStatus.optimal)throw new Error(`Scenario did not reach an optimum (status ${model.getModelStatus()}); check measured SoC, capacity, efficiency and observed power limits, or increase the time limit`);
    const solution=model.getSolution().colValue;
    const value=name=>solution[model.getColByName(name)];
    const costs=[],flows=[],states=Object.fromEntries(built.batteries.map(b=>[b,value(`e${b}_0`)]));
    for(let t=0;t<data.hours.length;t++) {
      const h=data.hours[t],solar=included.reduce((v,i)=>v+h.solar[i],0);let imp=value(`i${t}`),exp=value(`x${t}`);
      if(Math.abs(h.buy-h.sell)<1e-12){const overlap=Math.min(imp,exp);imp-=overlap;exp-=overlap;}
      const curtailed=data.curtail && solar>0 ? value(`u${t}`) : 0;
      if(![imp,exp,curtailed].every(Number.isFinite) || imp<-1e-5 || exp<-1e-5 || curtailed<-1e-5 || curtailed>solar+1e-5 || Math.min(imp,exp)>1e-4)throw new Error("Invalid grid flow in solver result");
      let balance=imp-exp+solar-curtailed,charge=0,discharge=0,delta=0;
      for(const b of built.batteries) {
        const a=data.assets[b],e=value(`f${b}_${t}`),eta=Math.sqrt(a.efficiency);let c=value(`c${b}_${t}`),d=value(`d${b}_${t}`);
        if(eta===1){const overlap=Math.min(c,d);c-=overlap;d-=overlap;}
        if(t===0 || (data.chunkStarts || []).includes(t)){states[b]=value(`e${b}_${t}`);if(Math.abs(states[b]-h.socStart[b]*a.capacity)>1e-4)throw new Error("Measured starting energy check failed");}
        if(![c,d,e].every(Number.isFinite) || c<-1e-5 || d<-1e-5 || c>a.charge+1e-5 || d>a.discharge+1e-5 || e<-1e-5 || e>a.capacity+1e-5 || Math.abs(e-states[b]-eta*c+d/eta)>1e-4 || (eta<1 && Math.min(c,d)>1e-4))throw new Error("Invalid battery trajectory in solver result");
        if((t===data.hours.length-1 || (data.chunkStarts || []).includes(t+1)) && Math.abs(e-h.socEnd[b]*a.capacity)>1e-4)throw new Error("Measured boundary energy check failed");
        charge+=c;discharge+=d;delta+=e-states[b];
        states[b]=e;balance+=d-c;
      }
      if(Math.abs(balance-h.load)>1e-4)throw new Error("Solver power balance check failed");
      if(charge>h.observedCharge+1e-4 || discharge>h.observedDischarge+1e-4)throw new Error("Observed aggregate envelope exceeded");
      const observedBill=h.observedNet>=0 ? h.observedNet*h.buy : h.observedNet*h.sell;
      costs.push(imp*h.buy-exp*h.sell+h.recordedCost-observedBill);
      flows.push({import:imp,export:exp,charge,discharge,delta,solar,curtailed});
    }
    return {included,cost:costs.reduce((a,b)=>a+b,0),costs,flows,ms:performance.now()-started,integers:built.integers};
  } finally {model.dispose();}
}
export async function runHindsight(highs,data,progress=()=>{}) {
  const scenarios=[],included=[],started=performance.now();
  for(let step=0;step<=data.order.length;step++) {
    progress({step,total:data.order.length+1,label:step ? data.assets[data.order[step-1]].label : "No solar/batteries"});
    if(step===data.order.length) {
      const costs=data.hours.map(h=>h.recordedCost);
      const flows=data.hours.map(h=>({import:Math.max(0,h.observedNet),export:Math.max(0,-h.observedNet),charge:h.observedCharge,discharge:h.observedDischarge,solar:h.solar.reduce((a,b)=>a+b,0),curtailed:0,delta:data.assets.reduce((v,a,b)=>v+(a.kind==="battery" ? (h.socEnd[b]-h.socStart[b])*a.capacity : 0),0)}));
      scenarios.push({included:[...included],cost:costs.reduce((a,b)=>a+b,0),costs,flows,recorded:true,ms:0,integers:0});
    }else scenarios.push(solveHindsightScenario(highs,data,[...included]));
    if(step<data.order.length)included.push(data.order[step]);
    await new Promise(resolve=>setTimeout(resolve,0));
  }
  return {scenarios,order:data.order,assets:data.assets,expected:data.expected ?? data.hours.length,excluded:data.excluded || [],chunkStarts:data.chunkStarts || [0],start:data.hours[0].start,end:data.hours.at(-1).start+3600000,ms:performance.now()-started,hours:data.hours.map(h=>({start:h.start,assumed:h.assumed,fallback:h.fallback,recordedCost:h.recordedCost,recordedModeled:h.recordedModeled,recordedEstimated:h.recordedEstimated,recordedFlows:h.recordedFlows}))};
}
export function summarizeHindsight(result,start,end) {
  const selected=result.hours.map((h,i)=>h.start>=start && h.start+3600000<=end ? i : -1).filter(i=>i>=0);
  const sums=result.scenarios.map(s=>selected.reduce((v,i)=>v+s.costs[i],0)),values=new Array(result.assets.length).fill(0);
  result.order.forEach((asset,step)=>values[asset]=sums[step]-sums[step+1]);
  const actualHours=selected.filter(i=>Number.isFinite(result.hours[i].recordedCost));
  const proxyHours=selected.filter(i=>Number.isFinite(result.hours[i].recordedModeled));
  const fullFlows=result.scenarios.at(-1).flows || [];
  const recordedFlowHours=selected.filter(i=>result.hours[i].recordedFlows);
  const recordedFlows=Object.fromEntries(["import","export","charge","discharge"].map(key=>[key,recordedFlowHours.reduce((v,i)=>v+result.hours[i].recordedFlows[key],0)]));
  const flows=Object.fromEntries(["import","export","charge","discharge","delta","solar","curtailed"].map(key=>[key,selected.reduce((v,i)=>v+(fullFlows[i]?.[key] || 0),0)]));
  return {values,total:sums[0]-sums.at(-1),baseline:sums[0],full:sums.at(-1),covered:selected.length,assumedHours:selected.filter(i=>result.hours[i].assumed.length).length,fallbackHours:selected.filter(i=>result.hours[i].fallback).length,actual:actualHours.reduce((v,i)=>v+result.hours[i].recordedCost,0),actualCovered:actualHours.length,recordedFlows,recordedFlowCovered:recordedFlowHours.length,actualEstimated:actualHours.some(i=>result.hours[i].recordedEstimated),proxy:proxyHours.reduce((v,i)=>v+result.hours[i].recordedModeled,0),proxyCovered:proxyHours.length,excluded:(result.excluded || []).filter(h=>h.start>=start && h.start<end),expected:selected.length+(result.excluded || []).filter(h=>h.start>=start && h.start<end).length,chunks:(result.chunkStarts || [0]).filter((index,k,list)=>selected.some(i=>i>=index && i<(list[k+1] ?? result.hours.length))).length,flows};
}
