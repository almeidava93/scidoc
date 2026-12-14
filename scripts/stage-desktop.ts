import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { bundledToolPath, toolArchives, platformKey, tectonicCacheDirectory } from "../server/tools.ts";

process.env.SCIDOC_SKIP_LANGUAGETOOL = "1";
process.env.SCIDOC_REFRESH_BINARIES = "1";
delete process.env.SCIDOC_SKIP_TOOLS;
delete process.env.SCIDOC_TOOLS_DIR;
execFileSync(process.execPath, ["--import", "tsx", "scripts/install-tools.ts"], { stdio: "inherit" });
for (const name of ["pandoc", "tectonic"] as const) {
  const path = bundledToolPath(name);
  const checksum = await readFile(`${path}.sha256`, "utf8");
  if (checksum.trim() !== toolArchives[platformKey][name].sha256) throw new Error(`Unverified ${name}`);
  execFileSync(path, ["--version"], { stdio: "inherit" });
}
await readFile(join(tectonicCacheDirectory, ".scidoc-warm"));
await mkdir("build", { recursive: true });
await writeFile("build/icon.png", new Resvg(await readFile("resources/icon.svg")).render().asPng());

let notices = await readFile("resources/third-party.txt", "utf8");
for (const name of ["pandoc-COPYRIGHT.txt", "tectonic-LICENSE.txt"]) {
  notices += await readFile(join("resources", name), "utf8");
}
const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
for (const [path, info] of Object.entries(lock.packages) as [string, { dev?: boolean; version: string; license?: string }][]) {
  if (!path || info.dev) continue;
  const files = await readdir(path).catch(() => []);
  if (!files.length) continue;
  notices += `\n\n${path} ${info.version} (${info.license ?? "see package"})\n`;
  for (const file of files.filter(name => /^(license|notice|copying)(\..*)?$/iu.test(name))) {
    notices += await readFile(join(path, file), "utf8").catch(() => "");
  }
}
await writeFile("build/third-party.txt", notices);
