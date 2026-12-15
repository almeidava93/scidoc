import { cp, mkdir, copyFile } from "node:fs/promises";

await mkdir("runtime/server/ai", { recursive: true });
await copyFile("server/ai/prices.json", "runtime/server/ai/prices.json");
await cp("client/src/csl", "runtime/client/src/csl", { recursive: true });
