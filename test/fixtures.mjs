export const preferences = () => ({ energy_sources: [
  { type: "solar", name: "Solar", stat_energy_from: "sensor.solar_energy", power_config: { stat_rate: "sensor.solar_power" } },
  { type: "grid", name: "Grid", stat_energy_from: "sensor.grid_import_energy", stat_energy_to: "sensor.grid_export_energy", power_config: { stat_rate: "sensor.grid_power" } },
  { type: "battery", name: "GoodWe 42 kWh", stat_energy_from: "sensor.battery_discharge_energy", stat_energy_to: "sensor.battery_charge_energy", stat_soc: "sensor.battery_soc", power_config: { stat_rate: "sensor.battery_power" } },
] });

export function mockHass(prefs = preferences(), hooks = {}) {
  const requests = [];
  const state = (value, unit, name, device_class = "power") => ({ state: String(value), attributes: { unit_of_measurement: unit, friendly_name: name, device_class } });
  const states = {
    "sensor.solar_power": state(1.5, "kW", "Solar power"),
    "sensor.grid_power": state(500, "W", "Grid power"),
    "sensor.battery_power": state(-200, "W", "Battery power"),
    "sensor.battery_soc": state(64, "%", "Battery SoC", "battery"),
    "sensor.solar_energy": state(20, "kWh", "Solar energy", "energy"),
    "sensor.grid_import_energy": state(8, "kWh", "Imported", "energy"),
    "sensor.grid_export_energy": state(5, "kWh", "Exported", "energy"),
    "sensor.battery_discharge_energy": state(9, "kWh", "Discharged", "energy"),
    "sensor.battery_charge_energy": state(12, "kWh", "Charged", "energy"),
  };
  return {
    states, entities: {}, config: { time_zone: "Australia/Sydney", currency: "AUD" }, requests,
    async callWS(message) {
      requests.push(message);
      if (hooks[message.type]) return hooks[message.type](message);
      if (message.type === "energy/get_prefs") return prefs;
      if (message.type === "energy/info") return {cost_sensors:{}};
      if (message.type === "recorder/statistics_during_period") {
        const start = Date.parse(message.start_time);
        if (message.types?.includes("sum")) {
          const first=Date.parse("2026-01-01T00:00:00Z");
          if(message.period==="month" || start===first)return Object.fromEntries(message.statistic_ids.map(id=>[id,start<=first ? [{start:first,end:first+31*86400000,sum:0}] : []]));
          const step=message.period==="day" ? 86400000 : 3600000,end=Math.min(Date.now(),Date.parse(message.end_time));
          const rows=[];for(let t=Math.max(start,first);t<end;t+=step)rows.push({start:t,end:t+step,sum:0});
          return Object.fromEntries(message.statistic_ids.map(id=>[id,rows]));
        }
        const step = ({month:30*86400000,day:86400000,hour:3600000})[message.period] || 300000;
        const count = Math.max(1, Math.ceil((Math.min(Date.now(),Date.parse(message.end_time) || Date.now()) - start) / step));
        return Object.fromEntries(message.statistic_ids.map(id => [id, Array.from({ length: count }, (_, i) => ({
          start: start + i * step, mean: Number(states[id]?.state ?? 0), change: 0.25,
        }))]));
      }
      if (message.type === "history/history_during_period") {
        const start=Date.parse(message.start_time),end=Date.parse(message.end_time),rows=[];
        for(let at=start;at<=end;at+=3600000)rows.push({lu:at/1000,s:"64"});
        return Object.fromEntries(message.entity_ids.filter(id=>id==="sensor.battery_soc").map(id=>[id,rows]));
      }
      throw new Error(`Unexpected API call: ${message.type}`);
    },
  };
}
