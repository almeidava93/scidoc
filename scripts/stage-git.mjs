import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import archives from "./portable-git.json" with { type: "json" };

// Release URLs and digests from desktop/dugite 3.3.4 script/embedded-git.json.
const archive = archives[`${process.platform}-${process.arch}`];
if (!archive) throw new Error("No portable Git for this target.");
await mkdir(".tools", { recursive: true });
const file = join(".tools", archive.name);
let bytes = await readFile(file).catch(() => null);
if (!bytes) {
  const response = await fetch(archive.url);
  if (!response.ok) throw new Error(`Git download failed (${response.status})`);
  bytes = Buffer.from(await response.arrayBuffer());
}
if (createHash("sha256").update(bytes).digest("hex") !== archive.checksum) throw new Error("Git checksum mismatch.");
await writeFile(file, bytes);
const directory = ".tools/desktop-git";
await rm(directory, { recursive: true, force: true });
await mkdir(directory);
// SciDoc uses Git's built-in commands for local history and bundle import.
// Exclude shells, network transports, credential managers, Git LFS and sample hooks.
const windows = process.platform === "win32";
const members = windows ? [
  "./LICENSE.txt", "./ucrt64/bin/git.exe", "./ucrt64/bin/libintl-8.dll", "./ucrt64/bin/libiconv-2.dll",
  "./ucrt64/bin/libpcre2-8-0.dll", "./ucrt64/bin/zlib1.dll",
  ...["gettext-runtime", "libiconv", "pcre2", "zlib"].map(name => `./ucrt64/share/licenses/${name}`),
] : ["./bin/git"];
execFileSync("tar", ["-xzf", file, "-C", directory, ...members]);
const program = join(directory, windows ? "ucrt64/bin/git.exe" : "bin/git");
const version = execFileSync(program, ["--version"], { encoding: "utf8" }).trim();
// dugite-native patches STRIP in Git's Makefile when cross-compiling for arm64.
const expected = windows ? "2.56.1.windows.1"
  : process.platform === "linux" && process.arch === "arm64" ? "2.56.1.dirty" : "2.56.1";
if (version !== `git version ${expected}`) {
  throw new Error(`Check portable Git sources for ${version}`);
}
console.log(version);
