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
  finite(settings.boundaryPct ?? 50,"Boundary usable SoC",0,100);
  finite(settings.seconds ?? 20,"Time limit per scenario",1,120);
  const assets=data.assets.map(asset=>{
    if(asset.kind!=="battery")return {key:asset.key,label:asset.label,kind:asset.kind};
    const config=settings.batteries?.[asset.key] || {};
    return {key:asset.key,label:asset.label,kind:"battery",capacity:finite(config.capacity,"Usable battery capacity (kWh)",0.01,10000),charge:finite(config.charge,"Charge limit (kW)",0.001,1000),discharge:finite(config.discharge,"Discharge limit (kW)",0.001,1000),efficiency:finite(config.efficiency ?? 100,"Round-trip efficiency",50,100)/100};
  });
  if(assets.filter(a=>a.kind==="battery").length>6)throw new Error("Hindsight supports at most six batteries");
  const full=data.hours.filter(hour=>hour.start>=data.start && hour.start+3600000<=data.end);
  if(!full.length || full.length>8808)throw new Error("Select 1–8808 complete hourly intervals");
  const hours=full.map((hour,index)=>{
    if(hour.error)throw new Error(`Missing energy at ${new Date(hour.start).toISOString()}: ${hour.error}`);
    if(index && hour.start!==full[index-1].start+3600000)throw new Error("History has a gap; choose a continuous range");
    const buy=Number.isFinite(hour.buy) ? hour.buy : settings.importFallback;
    const sell=Number.isFinite(hour.sell) ? hour.sell : settings.exportFallback;
    finite(buy,`Historical import price at ${new Date(hour.start).toISOString()} (or explicit fallback)`,-1000,1000);
    finite(sell,`Historical export price at ${new Date(hour.start).toISOString()} (or explicit fallback)`,-1000,1000);
    const load=hour.net+hour.assets.reduce((a,b)=>a+b,0);
    finite(load,"Inferred household energy",-0.000001,100000);
    const solar=hour.assets.map((value,i)=>assets[i].kind==="solar" ? finite(value,"Solar energy",0,100000) : 0);
    return {start:hour.start,load:Math.max(0,load),solar,buy,sell,assumed:hour.assumed || [],fallback:!Number.isFinite(hour.buy) || !Number.isFinite(hour.sell) || Boolean(hour.fixed)};
  });
  const order=[...new Set([...keys.map(key=>assets.findIndex(a=>a.key===key)).filter(i=>i>=0),...assets.map((_,i)=>i)])];
  return {assets,hours,order,boundaryPct:settings.boundaryPct ?? 50,seconds:settings.seconds ?? 20,curtail:settings.curtail===true};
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
      rows.push(`s${b}_${t}: ${terms([[1,`e${b}_${t+1}`],[-1,`e${b}_${t}`],[-eta,c],[1/eta,d]])} = 0`);
      if(a.efficiency<1) {
        const z=`b${b}_${t}`;binary.push(z);
        rows.push(`cm${b}_${t}: ${c} - ${a.charge} ${z} <= 0`,`dm${b}_${t}: ${d} + ${a.discharge} ${z} <= ${a.discharge}`);
      }
    }
    rows.push(`g${t}: ${terms(balance)} = ${h.load-solar}`);
    // Prevent fictitious simultaneous import/export profit when hourly tariffs cross.
    if(h.buy<h.sell) {const z=`z${t}`;binary.push(z);rows.push(`im${t}: i${t} - ${maxImport} ${z} <= 0`,`xm${t}: x${t} + ${maxExport} ${z} <= ${maxExport}`);}
  }
  for(const b of batteries) {
    const a=data.assets[b],boundary=a.capacity*data.boundaryPct/100;
    for(let t=0;t<=N;t++)bounds.push(`0 <= e${b}_${t} <= ${a.capacity}`);
    rows.push(`start${b}: e${b}_0 = ${boundary}`,`end${b}: e${b}_${N} = ${boundary}`);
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
    if(model.getModelStatus()!==highs.constants.modelStatus.optimal)throw new Error(`Scenario did not reach an optimum (status ${model.getModelStatus()}); increase the time limit or shorten the range`);
    const solution=model.getSolution().colValue;
    const value=name=>solution[model.getColByName(name)];
    const costs=[],states=Object.fromEntries(built.batteries.map(b=>[b,value(`e${b}_0`)]));
    for(let t=0;t<data.hours.length;t++) {
      const h=data.hours[t],solar=included.reduce((v,i)=>v+h.solar[i],0);let imp=value(`i${t}`),exp=value(`x${t}`);
      if(Math.abs(h.buy-h.sell)<1e-12){const overlap=Math.min(imp,exp);imp-=overlap;exp-=overlap;}
      const curtailed=data.curtail && solar>0 ? value(`u${t}`) : 0;
      if(![imp,exp,curtailed].every(Number.isFinite) || imp<-1e-5 || exp<-1e-5 || curtailed<-1e-5 || curtailed>solar+1e-5 || Math.min(imp,exp)>1e-4)throw new Error("Invalid grid flow in solver result");
      let balance=imp-exp+solar-curtailed;
      for(const b of built.batteries) {
        const a=data.assets[b],e=value(`e${b}_${t+1}`),eta=Math.sqrt(a.efficiency);let c=value(`c${b}_${t}`),d=value(`d${b}_${t}`);
        if(eta===1){const overlap=Math.min(c,d);c-=overlap;d-=overlap;}
        if(![c,d,e].every(Number.isFinite) || c<-1e-5 || d<-1e-5 || c>a.charge+1e-5 || d>a.discharge+1e-5 || e<-1e-5 || e>a.capacity+1e-5 || Math.abs(e-states[b]-eta*c+d/eta)>1e-4 || (eta<1 && Math.min(c,d)>1e-4))throw new Error("Invalid battery trajectory in solver result");
        states[b]=e;balance+=d-c;
      }
      if(Math.abs(balance-h.load)>1e-4)throw new Error("Solver power balance check failed");
      costs.push(imp*h.buy-exp*h.sell);
    }
    for(const b of built.batteries)if(Math.abs(states[b]-data.assets[b].capacity*data.boundaryPct/100)>1e-4)throw new Error("Terminal energy check failed");
    return {included,cost:costs.reduce((a,b)=>a+b,0),costs,ms:performance.now()-started,integers:built.integers};
  } finally {model.dispose();}
}
export async function runHindsight(highs,data,progress=()=>{}) {
  const scenarios=[],included=[],started=performance.now();
  for(let step=0;step<=data.order.length;step++) {
    progress({step,total:data.order.length+1,label:step ? data.assets[data.order[step-1]].label : "No solar/batteries"});
    scenarios.push(solveHindsightScenario(highs,data,[...included]));
    if(step<data.order.length)included.push(data.order[step]);
    await new Promise(resolve=>setTimeout(resolve,0));
  }
  return {scenarios,order:data.order,assets:data.assets,start:data.hours[0].start,end:data.hours.at(-1).start+3600000,ms:performance.now()-started,hours:data.hours.map(h=>({start:h.start,assumed:h.assumed,fallback:h.fallback}))};
}
export function summarizeHindsight(result,start,end) {
  const selected=result.hours.map((h,i)=>h.start>=start && h.start+3600000<=end ? i : -1).filter(i=>i>=0);
  const sums=result.scenarios.map(s=>selected.reduce((v,i)=>v+s.costs[i],0)),values=new Array(result.assets.length).fill(0);
  result.order.forEach((asset,step)=>values[asset]=sums[step]-sums[step+1]);
  return {values,total:sums[0]-sums.at(-1),baseline:sums[0],full:sums.at(-1),covered:selected.length,assumedHours:selected.filter(i=>result.hours[i].assumed.length).length,fallbackHours:selected.filter(i=>result.hours[i].fallback).length};
}
