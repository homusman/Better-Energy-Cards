import workerBase64 from "hindsight-worker-base64";
const cache=new Map();
export function hindsightCache(key,result) {
  if(result){cache.delete(key);cache.set(key,result);while(cache.size>3)cache.delete(cache.keys().next().value);}
  return cache.get(key);
}
export function startHindsight(data,progress) {
  if(typeof Worker!=="function")throw new Error("This browser does not support background workers");
  const source=Uint8Array.from(atob(workerBase64),char=>char.charCodeAt(0));
  const url=URL.createObjectURL(new Blob([source],{type:"text/javascript"}));
  let worker;
  try {worker=new Worker(url);}catch(error){URL.revokeObjectURL(url);throw error;}
  let rejectJob,timer,finished=false;
  const cleanup=()=>{finished=true;clearTimeout(timer);worker.terminate();URL.revokeObjectURL(url);};
  const promise=new Promise((resolve,reject)=>{
    rejectJob=reject;
    worker.onmessage=event=>{
      if(event.data.type==="progress")progress(event.data);
      else if(event.data.type==="result"){cleanup();resolve(event.data.result);}
      else {cleanup();reject(new Error(event.data.message || "Solver failed"));}
    };
    worker.onerror=event=>{cleanup();reject(new Error(event.message || "Background solver could not start"));};
    timer=setTimeout(()=>{cleanup();reject(new Error("Overall analysis time limit reached; shorten the range"));},Math.min(600000,(data.order.length+1)*(data.seconds*1000+10000)+30000));
    worker.postMessage(data);
  });
  return {promise,cancel(){if(!finished){cleanup();rejectJob(new Error("Analysis cancelled"));}}};
}
