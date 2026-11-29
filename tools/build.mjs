import { createRequire } from "node:module";
const { build } = createRequire(import.meta.url)("esbuild");
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const { version } = JSON.parse(await readFile("package.json", "utf8"));
await mkdir("dist", { recursive: true });
await build({ entryPoints: ["src/better-energy-cards.js"], outfile: "dist/better-energy-cards.js", bundle: true,
  minify: true, format: "iife", target: "es2022", legalComments: "none",
  define: { __CARD_VERSION__: JSON.stringify(version) }, banner: { js: `/*! Better Energy Cards v${version} | MIT | homusman */` } });
const bytes = await readFile("dist/better-energy-cards.js");
await writeFile("dist/better-energy-cards.js.sha256", `${createHash("sha256").update(bytes).digest("hex")}  better-energy-cards.js\n`);
console.log(`Built v${version}: ${bytes.length} bytes`);
