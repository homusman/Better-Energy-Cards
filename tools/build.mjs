import { createRequire } from "node:module";
const { build } = createRequire(import.meta.url)("esbuild");
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
const { version } = JSON.parse(await readFile("package.json", "utf8"));
await mkdir("dist", { recursive: true });
await mkdir(".build",{recursive:true});
const wasm=await readFile("node_modules/highs/build/highs.wasm");
const loader=await readFile("node_modules/highs/build/highs.js","utf8");
const license=await readFile("node_modules/highs/LICENSE","utf8");
const workerBundle=await build({entryPoints:["src/hindsight-worker.js"],bundle:true,write:false,minify:true,format:"iife",platform:"browser",target:"es2022",define:{__HIGHS_GZIP__:JSON.stringify(gzipSync(wasm,{level:9}).toString("base64"))}});
const workerSource=loader+"\n"+workerBundle.outputFiles[0].text;
await writeFile(".build/hindsight-worker.js",workerSource);
const workerBase64=Buffer.from(workerSource).toString("base64");
const workerPlugin={name:"embedded-worker",setup(build){build.onResolve({filter:/^hindsight-worker-base64$/},()=>({path:"worker",namespace:"embedded"}));build.onLoad({filter:/.*/,namespace:"embedded"},()=>({contents:workerBase64,loader:"text"}));}};
await build({ entryPoints: ["src/better-energy-cards.js"], outfile: "dist/better-energy-cards.js", bundle: true, plugins:[workerPlugin],
  minify: true, format: "iife", target: "es2022", legalComments: "none",
  define: { __CARD_VERSION__: JSON.stringify(version) }, banner: { js: `/*! Better Energy Cards v${version} | MIT | homusman */\n/*! Bundled HiGHS/highs-js license:\n${license.replaceAll("*/","* /")}\n*/` } });
const bytes = await readFile("dist/better-energy-cards.js");
await writeFile("dist/better-energy-cards.js.sha256", `${createHash("sha256").update(bytes).digest("hex")}  better-energy-cards.js\n`);
console.log(`Built v${version}: ${bytes.length} bytes`);
