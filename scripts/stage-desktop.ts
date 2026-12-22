import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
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
// A developer cache may include packages from other manuscripts. Only ship the
// reviewed bundle files, never arbitrary cache contents or stale lock files.
const bundle = "6ffe055852f8faf66c0acbe1a7fb27f87b869a90bad1204f3bf4d9683f597c7c";
const relay = "https,58,,47,,47,relay.fullyjustified.net,47,default_bundle_v33";
const seed = "build/tectonic-cache";
await rm(seed, { recursive: true, force: true });
const data = join("bundles", "data", bundle);
await mkdir(join(seed, data), { recursive: true });
const reviewed = (await readFile("resources/tex-files.txt", "utf8")).trim().split(/\r?\n/u);
for (const line of reviewed) {
  const [digest, , name] = line.split(" ");
  const bytes = await readFile(join(tectonicCacheDirectory, data, name));
  if (createHash("sha256").update(bytes).digest("hex") !== digest) throw new Error(`Unverified TeX file ${name}`);
  await writeFile(join(seed, data, name), bytes);
}
for (const file of [".scidoc-warm", `${data}.index`, join("bundles", "hashes", `${relay}.tar`),
  join("formats", `${bundle}-latex-33.fmt`)]) {
  await mkdir(dirname(join(seed, file)), { recursive: true });
  await copyFile(join(tectonicCacheDirectory, file), join(seed, file));
}
await mkdir("build", { recursive: true });
await writeFile("build/icon.png", new Resvg(await readFile("resources/icon.svg")).render().asPng());

const citeproc = "build/citeproc-source";
await mkdir(citeproc, { recursive: true });
for (const file of ["citeproc_commonjs.js", "LICENSE", "package.json"]) {
  await copyFile(join("node_modules/citeproc", file), join(citeproc, file));
}
await copyFile("resources/CPAL-1.0.txt", join(citeproc, "CPAL-1.0.txt"));

let notices = await readFile("resources/third-party.txt", "utf8");
for (const name of ["pandoc-COPYRIGHT.txt", "GPL-2.0-only.txt", "tectonic-LICENSE.txt", "litellm-LICENSE.txt",
  "CPAL-1.0.txt", "GUST-FONT-LICENSE.txt", "LPPL-1.3c.txt", "npm-notices.txt"]) {
  notices += `\n\n${await readFile(join("resources", name), "utf8")}`;
}
const supplemental = await readFile("resources/npm-notices.txt", "utf8");
const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
// Development packages that Vite bundles into the page ship with SciDoc too: dictation's speech worker runs
// transformers.js and the ONNX runtime, and the editor is set in IBM Plex Sans and STIX Two Text.
const bundled = new Set(["node_modules/@fontsource-variable/ibm-plex-sans", "node_modules/@fontsource-variable/stix-two-text",
  "node_modules/@huggingface/transformers", "node_modules/@huggingface/jinja", "node_modules/@huggingface/tokenizers",
  "node_modules/onnxruntime-web", "node_modules/onnxruntime-web/node_modules/onnxruntime-common"]);
for (const [path, info] of Object.entries(lock.packages) as [string, { dev?: boolean; version: string; license?: string }][]) {
  if (!path || (info.dev && !bundled.has(path))) continue;
  const files = await readdir(path).catch(() => []);
  if (!files.length) continue;
  // citeproc 2.5.0 has a stale SPDX field. Preserve its actual distribution notice below.
  const license = path === "node_modules/citeproc" && info.version === "2.5.0" ? "see bundled LICENSE below" : info.license;
  notices += `\n\n${path} ${info.version} (${license ?? "see package"})\n`;
  const texts = files.filter(name => /^(licen[cs]e|notice|copying)([._-].*)?$/iu.test(name));
  if (!texts.length && !supplemental.includes(`${path.slice("node_modules/".length)} ${info.version}`)) {
    throw new Error(`Missing third-party notice for ${path}`);
  }
  for (const file of texts) {
    notices += `\n${await readFile(join(path, file), "utf8")}`;
  }
}
await writeFile("build/third-party.txt", notices);
