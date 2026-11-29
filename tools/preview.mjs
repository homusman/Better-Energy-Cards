import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { mockHass } from "../test/fixtures.mjs";
const { JSDOM } = createRequire(import.meta.url)("jsdom");
const dom=new JSDOM("<!doctype html><body></body>",{runScripts:"outside-only",pretendToBeVisual:true});
const w=dom.window;w.console.info=()=>{};
w.Element.prototype.getBoundingClientRect=()=>({width:640,height:300,left:0,top:0});
w.eval(await readFile("dist/better-energy-cards.js","utf8"));
const nodes=[];
for(const kind of ["flow","graph"]){
 const el=w.document.createElement(`energy-power-${kind}-card`);
 el.setConfig({type:`custom:energy-power-${kind}-card`,hours:6});el.hass=mockHass();w.document.body.append(el);nodes.push(el);
}
for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve));
const svg=(el,x,y,width,height)=>{
 const node=el.shadowRoot.querySelector("svg").cloneNode(true);
 node.setAttribute("x",x);node.setAttribute("y",y);node.setAttribute("width",width);node.setAttribute("height",height);node.setAttribute("style",`width:${width}px;height:${height}px`);
 return new w.XMLSerializer().serializeToString(node);
};
const styles=nodes.map(el=>el._style().replace(/^<style>|<\/style>$/g,"")).join("\n");
const output=`<svg xmlns="http://www.w3.org/2000/svg" width="1360" height="780" viewBox="0 0 1360 780" style="--primary-text-color:#18222b;--secondary-text-color:#5d6874;--divider-color:#d1d7df;--card-background-color:#fff;font-family:Arial,sans-serif">
<style>${styles}</style><rect width="1360" height="780" rx="20" fill="#f2f4f7"/>
<text x="28" y="40" font-size="25" fill="#18222b">Better Energy Cards</text>
<text x="28" y="65" font-size="14" fill="#5d6874">Synthetic example generated from the cards' SVG · GoodWe 42 kWh · Energy dashboard sources</text>
<rect x="20" y="90" width="650" height="660" rx="16" fill="white" stroke="#d1d7df"/>
<rect x="690" y="90" width="650" height="660" rx="16" fill="white" stroke="#d1d7df"/>
<text x="44" y="128" font-size="22" fill="#18222b">Live power flow</text>
<text x="714" y="128" font-size="22" fill="#18222b">Power history</text>
${svg(nodes[0],30,155,630,560)}${svg(nodes[1],700,170,630,330)}
<text x="714" y="550" font-size="16" fill="#5d6874">Solar · Grid import/export · Battery charge/discharge</text>
<text x="714" y="580" font-size="16" fill="#5d6874">Hover for power values; drag to estimate selected kWh.</text>
<text x="714" y="625" font-size="16" fill="#5d6874">Multiple sources · Battery SoC · W/kW · Light/dark themes</text>
</svg>`;
await writeFile("docs/preview.svg",output);
w.document.body.replaceChildren();w.close();
console.log("Generated synthetic SVG preview from the built cards.");
