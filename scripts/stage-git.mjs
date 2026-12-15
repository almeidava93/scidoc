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
execFileSync("tar", ["-xzf", file, "-C", directory]);
execFileSync(join(directory, process.platform === "win32" ? "cmd/git.exe" : "bin/git"), ["--version"], { stdio: "inherit" });
