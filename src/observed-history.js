// Read-only inputs for rollback analysis. Never substitute live states for history.
const H=3600000;
const stamp=value=>typeof value==="number" ? (Math.abs(value)<1e11 ? value*1000 : value) : Date.parse(value);
const factor=unit=>({W:0.001,kW:1,MW:1000})[unit];
export async function loadObservedHistory(hass,data) {
  const sources=data.powerSources || [],ids=[...new Set(sources.flatMap(s=>s.terms.map(t=>t.id)))];
  const first=Math.ceil(data.start/H)*H,last=Math.floor(data.end/H)*H;
  const batteries=data.assets.filter(a=>a.kind==="battery");
  const socIds=[...new Set(batteries.map(a=>sources.find(s=>s.key===a.key)?.socId).filter(Boolean))];
  const [stats,history]=await Promise.all([
    ids.length ? hass.callWS({type:"recorder/statistics_during_period",statistic_ids:ids,start_time:new Date(first).toISOString(),end_time:new Date(last).toISOString(),period:"hour",types:["mean"]}) : {},
    socIds.length ? hass.callWS({type:"history/history_during_period",entity_ids:socIds,start_time:new Date(first-H).toISOString(),end_time:new Date(last+1).toISOString(),include_start_time_state:true,significant_changes_only:false,minimal_response:true,no_attributes:true}) : {}
  ]);
  const indexed=Object.fromEntries(Object.entries(stats).map(([id,rows])=>[id,new Map(rows.map(r=>[stamp(r.start),r.mean]))]));
  const soc=Object.fromEntries(socIds.map(id=>[id,(history[id] || []).map(r=>({at:stamp(r.lu ?? r.last_updated ?? r.lc ?? r.last_changed),value:/^\s*$/.test(String(r.s ?? r.state ?? "")) ? NaN : Number(r.s ?? r.state)})).sort((a,b)=>a.at-b.at)]));
  function endpoint(id,at) {
    const row=soc[id]?.findLast(r=>r.at<=at);
    return row && at-row.at<=H && row.value>=0 && row.value<=100 ? row.value/100 : undefined;
  }
  const result={};
  for(const hour of data.hours) {
    try {
      const assumed=new Set(hour.assumed || []);
      const power=source=>{
        const asset=data.assets.find(a=>a.key===source?.key);
        const inactive=asset?.terms?.length && asset.terms.every(t=>t.energyIds.every(id=>assumed.has(id)));
        if(!source?.terms.length){if(inactive)return 0;throw new Error(`No configured measured power for ${asset?.label || source?.kind || "grid"}`);}
        const missing=source.terms.filter(term=>!Number.isFinite(indexed[term.id]?.get(hour.start)) || factor(hass.states?.[term.id]?.attributes?.unit_of_measurement)===undefined);
        if(inactive && missing.length===source.terms.length)return 0;
        let sum=0;
        for(const term of source.terms) {
          const value=indexed[term.id]?.get(hour.start),unit=factor(hass.states?.[term.id]?.attributes?.unit_of_measurement);
          if(!Number.isFinite(value) || unit===undefined){throw new Error(`Missing hourly power or W/kW/MW unit: ${term.id}`);}
          sum+=value*unit*term.sign;
        }
        return sum;
      };
      const grid=sources.find(s=>s.kind==="grid");
      if(!grid)throw new Error("No configured measured grid power");
      const net=power(grid),values=data.assets.map(a=>power(sources.find(s=>s.key===a.key) || {key:a.key,terms:[]}));
      const starts=[],ends=[];let charge=0,discharge=0;
      data.assets.forEach((a,i)=>{
        if(a.kind!=="battery")return;
        const source=sources.find(s=>s.key===a.key),id=source?.socId;
        starts[i]=endpoint(id,hour.start);ends[i]=endpoint(id,hour.start+H);
        if(!Number.isFinite(starts[i]) || !Number.isFinite(ends[i]))throw new Error(`Missing measured boundary SoC (as-of within 1 hour): ${id || a.label}`);
        charge+=Math.max(0,-values[i]);discharge+=Math.max(0,values[i]);
      });
      result[hour.start]={net,assets:values,charge,discharge,socStart:starts,socEnd:ends};
    } catch(error) {result[hour.start]={error:error.message};}
  }
  return result;
}
