import { readFile, writeFile } from "node:fs/promises";
import { priceListUrl, trimPriceList } from "../server/ai/price-list.ts";

/**
 * Refreshes the price list SciDoc ships (server/ai/prices.json) from LiteLLM's list.
 *
 *   npm run prices                  downloads the latest list
 *   npm run prices -- <file.json>   uses a copy already downloaded
 */
const source = process.argv[2];
const raw = source
  ? JSON.parse(await readFile(source, "utf8"))
  : await fetch(priceListUrl, { signal: AbortSignal.timeout(60_000) }).then((response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  });
const list = trimPriceList(raw);
// One model per line keeps diffs readable when prices change.
const lines = Object.entries(list.models).sort(([a], [b]) => a.localeCompare(b))
  .map(([name, prices]) => `    ${JSON.stringify(name)}: ${JSON.stringify(prices)}`);
const speech = Object.entries(list.speech ?? {}).sort(([a], [b]) => a.localeCompare(b))
  .map(([name, prices]) => `    ${JSON.stringify(name)}: ${JSON.stringify(prices)}`);
await writeFile(new URL("../server/ai/prices.json", import.meta.url),
  `{\n  "version": 1,\n  "updated": ${JSON.stringify(list.updated)},\n  "models": {\n${lines.join(",\n")}\n  },\n  "speech": {\n${speech.join(",\n")}\n  }\n}\n`);
console.log(`Saved prices for ${lines.length} text models and ${speech.length} speech models.`);
