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
const firstRecorded = rows => (rows || []).filter(row=>Number.isFinite(row.sum) && Number.isFinite(statTime(row.start))).sort((a,b)=>statTime(a.start)-statTime(b.start))[0];

// Discover globally, rather than using the first point in the selected window.
// A month scan locates the oldest retained month; only that month is read hourly.
export async function discoverEnergyStarts(hass, ids, cache, now=Date.now()) {
  const pending=ids.filter(id=>!cache.has(id) || cache.get(id).expires<=now);
  if (pending.length) {
    const request=(selected,start,end,period)=>hass.callWS({type:"recorder/statistics_during_period", statistic_ids:selected, start_time:new Date(start).toISOString(), end_time:new Date(end).toISOString(), period, types:["sum"], units:{energy:"kWh"}});
    try {
      const months=await request(pending,0,now,"month");
      const batches=new Map();
      for (const id of pending) {
        const first=firstRecorded(months?.[id]);
        if (!first) {
          cache.set(id,{first:undefined,expires:now+300000});
          continue;
        }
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
            const row=firstRecorded(hours?.[id]);
            cache.set(id,{first:row ? statTime(row.start) : undefined,expires:now+(row ? 3600000 : 300000)});
          }
        } catch {
          for (const id of batch.ids) cache.set(id,{first:cache.get(id)?.first,expires:now+300000});
        }
      }));
    } catch {
      // No proven boundary means no assumed zeros. Keep chart loading independent.
      for (const id of pending) cache.set(id,{first:cache.get(id)?.first,expires:now+300000});
    }
  }
  return Object.fromEntries(ids.map(id=>[id,cache.get(id)?.first]));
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
