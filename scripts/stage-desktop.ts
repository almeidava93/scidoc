import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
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

const citeproc = "build/citeproc-source";
await mkdir(citeproc, { recursive: true });
for (const file of ["citeproc_commonjs.js", "LICENSE", "package.json"]) {
  await copyFile(join("node_modules/citeproc", file), join(citeproc, file));
}
await copyFile("resources/CPAL-1.0.txt", join(citeproc, "CPAL-1.0.txt"));

let notices = await readFile("resources/third-party.txt", "utf8");
for (const name of ["pandoc-COPYRIGHT.txt", "GPL-2.0-only.txt", "tectonic-LICENSE.txt", "litellm-LICENSE.txt", "CPAL-1.0.txt"]) {
  notices += await readFile(join("resources", name), "utf8");
}
const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
for (const [path, info] of Object.entries(lock.packages) as [string, { dev?: boolean; version: string; license?: string }][]) {
  if (!path || info.dev) continue;
  const files = await readdir(path).catch(() => []);
  if (!files.length) continue;
  // citeproc 2.5.0 has a stale SPDX field. Preserve its actual distribution notice below.
  const license = path === "node_modules/citeproc" && info.version === "2.5.0" ? "see bundled LICENSE below" : info.license;
  notices += `\n\n${path} ${info.version} (${license ?? "see package"})\n`;
  for (const file of files.filter(name => /^(license|notice|copying)(\..*)?$/iu.test(name))) {
    notices += await readFile(join(path, file), "utf8").catch(() => "");
  }
}
await writeFile("build/third-party.txt", notices);
