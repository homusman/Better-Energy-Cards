import {runHindsight} from "./hindsight-model.js";
self.onmessage=async event=>{
  try {
    self.postMessage({type:"progress",step:0,total:event.data.order.length+1,label:"Loading bundled solver"});
    if(typeof DecompressionStream!=="function")throw new Error("This browser lacks gzip decompression support for the local solver");
    const bytes=Uint8Array.from(atob(__HIGHS_GZIP__),char=>char.charCodeAt(0));
    const wasmBinary=new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
    const compiled=await WebAssembly.compile(wasmBinary);
    const highs=await Module({wasmBinary,instantiateWasm(imports,receive){const instance=new WebAssembly.Instance(compiled,imports);receive(instance,compiled);return instance.exports;},print:()=>{},printErr:()=>{}});
    const result=await runHindsight(highs,event.data,progress=>self.postMessage({type:"progress",...progress}));
    self.postMessage({type:"result",result});
  }catch(error){self.postMessage({type:"error",message:error?.message || String(error)});}
};
