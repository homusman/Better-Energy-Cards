// Energy at each measured connection. No source-to-destination attribution.
export function historyMode(start, end, override = "auto") {
  const days = (end - start) / 86400000;
  const mode = override === "auto" ? (days <= 2.05 ? "power" : "energy") : override;
  return { mode, period: days <= 2.05 ? "hour" : days <= 62 ? "day" : "month" };
}

export function zonedDate(year, month, day, timeZone) {
  const target = Date.UTC(year, month - 1, day);
  let guess = target;
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year:"numeric", month:"numeric", day:"numeric", hour:"numeric", minute:"numeric", second:"numeric", hourCycle:"h23" });
  for (let i = 0; i < 5; i++) {
    const p = Object.fromEntries(format.formatToParts(guess).map(x => [x.type, x.value]));
    const offset = Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute,+p.second) - guess;
    const next = target - offset;
    if (next === guess) break;
    guess = next;
  }
  return guess;
}

export function energyBuckets(start, end, period, timeZone) {
  const out = [];
  if (period === "hour") {
    for (let t = Math.floor(start / 3600000) * 3600000; t < end; t += 3600000) out.push({ start:Math.max(t,start), end:Math.min(t+3600000,end) });
    return out;
  }
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year:"numeric", month:"numeric", day:"numeric" }).formatToParts(start).map(x => [x.type,x.value]));
  let date = new Date(Date.UTC(+p.year,+p.month-1,period === "month" ? 1 : +p.day));
  if (period === "week") date.setUTCDate(date.getUTCDate()-((date.getUTCDay()+6)%7));
  while (true) {
    const t = zonedDate(date.getUTCFullYear(), date.getUTCMonth()+1, date.getUTCDate(), timeZone);
    const next = new Date(date);
    if (period === "month") next.setUTCMonth(next.getUTCMonth()+1); else next.setUTCDate(next.getUTCDate()+(period === "week" ? 7 : 1));
    const finish = zonedDate(next.getUTCFullYear(), next.getUTCMonth()+1, next.getUTCDate(), timeZone);
    if (t >= end) break;
    out.push({start:Math.max(t,start),end:Math.min(finish,end)});
    date=next;
  }
  return out;
}

export function energyConnections(prefs) {
  const series=[];
  const ids = (...values) => values.flat().filter(x => typeof x === "string" && x);
  const add=(source,index,direction,terms,sign) => {
    if (!terms.length) return;
    series.push({kind:source.type, sourceIndex:index, label:source.name || ({solar:"Solar",grid:"Grid",battery:"Battery",home:"Home"}[source.type]), direction, energyIds:terms, sign});
  };
  (prefs.energy_sources || []).forEach((source,index) => {
    if (source.type === "solar") add(source,index,"production",ids(source.stat_energy_from),1);
    if (source.type === "grid") {
      add(source,index,"import",ids(source.stat_energy_from,(source.flow_from || []).map(x=>x.stat_energy_from)),1);
      add(source,index,"export",ids(source.stat_energy_to,(source.flow_to || []).map(x=>x.stat_energy_to)),-1);
    }
    if (source.type === "battery") {
      add(source,index,"discharge",ids(source.stat_energy_from,source.stat_energy_to_home,source.stat_energy_to_grid),1);
      add(source,index,"charge",ids(source.stat_energy_to,source.stat_energy_from_grid,source.stat_energy_from_solar),-1);
    }
    if (source.type === "home") add(source,index,"consumption",ids(source.stat_energy_from),-1);
  });
  for (const node of series) node.energyIds=[...new Set(node.energyIds)];
  return series;
}

export function bucketValues(rows, buckets) {
  const values = new Float64Array(buckets.length).fill(NaN);
  for (const row of rows || []) {
    const t=typeof row.start === "number" ? (row.start < 1e11 ? row.start*1000 : row.start) : Date.parse(row.start);
    if (!Number.isFinite(row.change) || row.change < 0) continue;
    const index=buckets.findIndex(b=>t>=b.start && t<b.end);
    if (index>=0) values[index] = (Number.isFinite(values[index]) ? values[index] : 0)+row.change;
  }
  return values;
}


const statTime = value => typeof value === "number" ? (Math.abs(value)<1e11 ? value*1000 : value) : Date.parse(value);
const recordedRows = rows => (rows || []).filter(row=>Number.isFinite(row.sum) && Number.isFinite(statTime(row.start))).sort((a,b)=>statTime(a.start)-statTime(b.start));

// Locate the first energy record without confusing it with power availability.
export async function discoverEnergyStarts(hass, ids, cache, now=Date.now()) {
  const pending=ids.filter(id=>!cache.has(id) || cache.get(id).expires<=now);
  if (pending.length) {
    const request=(selected,start,end,period)=>hass.callWS({type:"recorder/statistics_during_period", statistic_ids:selected, start_time:new Date(start).toISOString(), end_time:new Date(end).toISOString(), period, types:["sum"], units:{energy:"kWh"}});
    try {
      const months=await request(pending,0,now,"month");
      const batches=new Map();
      for (const id of pending) {
        const first=recordedRows(months?.[id])[0];
        if (!first) {cache.set(id,{first:undefined,reason:"No recorded energy statistics",expires:now+300000});continue;}
        const start=statTime(first.start);
        const end=Number.isFinite(statTime(first.end)) ? statTime(first.end) : energyBuckets(start,start+40*86400000,"month",hass.config?.time_zone)[0].end;
        const key=`${start}:${end}`;
        if (!batches.has(key)) batches.set(key,{start,end,ids:[]});
        batches.get(key).ids.push(id);
      }
      await Promise.all([...batches.values()].map(async batch=>{
        try {
          const hours=await request(batch.ids,batch.start,Math.min(batch.end,now),"hour");
          for (const id of batch.ids) {
            const row=recordedRows(hours?.[id])[0];
            cache.set(id,{first:row ? statTime(row.start) : undefined,reason:row ? "First recorded energy data" : "No hourly energy records",expires:now+(row ? 3600000 : 300000)});
          }
        } catch(error) {
          for (const id of batch.ids) cache.set(id,{...cache.get(id),reason:`Hourly lookup failed: ${error?.message || error?.code || "request failed"}`,expires:now+300000});
        }
      }));
    } catch(error) {
      for (const id of pending) cache.set(id,{...cache.get(id),reason:`First-data lookup failed: ${error?.message || error?.code || "request failed"}`,expires:now+300000});
    }
  }
  return Object.fromEntries(ids.map(id=>[id,cache.get(id)?.first]));
}

export function longEnergyGaps(rows,start,end,firstKnown,thresholdHours,period="hour") {
  if (!(thresholdHours>0) || end<=start) return [];
  const threshold=thresholdHours*3600000,gaps=[];
  let cursor=start,known=Number.isFinite(firstKnown) && firstKnown<=start;
  for (const row of recordedRows(rows)) {
    const a=statTime(row.start),b=Number.isFinite(statTime(row.end)) ? statTime(row.end) : a+(period==="day" ? 86400000 : 3600000);
    if (b<=start || a>=end || b<=a) continue;
    const left=Math.max(start,a),right=Math.min(end,b);
    if (known && left-cursor>=threshold) gaps.push({start:cursor,end:left});
    cursor=Math.max(cursor,right);known=true;
  }
  if (known && end-cursor>=threshold) gaps.push({start:cursor,end});
  return gaps;
}

export function fillLongEnergyGaps(values,buckets,gaps,now=Date.now()) {
  const assumed=new Uint8Array(values.length);
  for (let i=0;i<values.length;i++) {
    const a=buckets[i].start,b=Math.min(buckets[i].end,now);
    if (b<=a) continue;
    if (!Number.isFinite(values[i])) {
      if (gaps.some(g=>a>=g.start && b<=g.end)) {values[i]=0;assumed[i]=1;}
    } else if (gaps.some(g=>Math.max(a,g.start)<Math.min(b,g.end))) assumed[i]=1;
  }
  return assumed;
}

export async function discoverEnergyGaps(hass,ids,range,starts,thresholdHours,now=Date.now()) {
  if (!(thresholdHours>0)) return {gaps:{},error:undefined};
  // Context either side identifies long outages even in a short selected window.
  const context=Math.max(48,thresholdHours*2)*3600000;
  const start=Math.max(0,range.start-context),end=Math.min(now,range.end+context);
  if (end<=start) return {gaps:{},error:undefined};
  const period=end-start>62*86400000 ? "day" : "hour";
  try {
    const stats=await hass.callWS({type:"recorder/statistics_during_period",statistic_ids:ids,start_time:new Date(start).toISOString(),end_time:new Date(end).toISOString(),period,types:["sum"],units:{energy:"kWh"}});
    return {gaps:Object.fromEntries(ids.map(id=>[id,longEnergyGaps(stats?.[id],start,end,starts[id],thresholdHours,period)])),error:undefined};
  } catch(error) {
    return {gaps:{},error:error?.message || error?.code || "Availability lookup failed"};
  }
}

export function fillBeforeFirstData(values,buckets,first) {
  const assumed=new Uint8Array(values.length);
  if (!Number.isFinite(first)) return assumed;
  for (let i=0;i<values.length;i++) {
    if (!Number.isFinite(values[i]) && buckets[i].end<=first) {
      values[i]=0;
      assumed[i]=1;
    } else if (Number.isFinite(values[i]) && buckets[i].start<first && buckets[i].end>first) {
      // A week/month spanning the first record also assumes zero for its earlier part.
      assumed[i]=1;
    }
  }
  return assumed;
}
