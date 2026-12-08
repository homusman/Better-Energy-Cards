import loadHighs from "highs";
import {runHindsight} from "../src/hindsight-model.js";
const highs=await loadHighs();
for(const days of [30,90,365]) {
 const input={assets:[{key:'PV',label:'PV',kind:'solar'},{key:'Leaf',label:'Leaf',kind:'battery',capacity:25,charge:5,discharge:5,efficiency:1},{key:'Tesla',label:'Tesla',kind:'battery',capacity:50,charge:6,discharge:6,efficiency:1}],order:[0,1,2],boundaryPct:50,seconds:30,curtail:true,hours:Array.from({length:days*24},(_,t)=>{const h=t%24;return {start:t*3600000,load:h>=17 && h<22 ? 2 : 0.7,solar:[h>=8 && h<17 ? 5*Math.sin((h-8)/9*Math.PI) : 0,0,0],buy:h>=17 && h<22 ? 0.45 : h<6 ? 0.15 : 0.25,sell:h>=17 && h<22 ? 0.18 : 0.04,assumed:[]};})};
 const started=performance.now();
 try {const result=await runHindsight(highs,input);console.log(JSON.stringify({days,hours:days*24,scenarios:result.scenarios.length,ms:Math.round(performance.now()-started),scenarioMs:result.scenarios.map(s=>Math.round(s.ms))}));}
 catch(error){console.log(JSON.stringify({days,error:error.message,ms:Math.round(performance.now()-started)}));}
}
