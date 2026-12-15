import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { load } from "js-yaml";
import pkg from "../package.json" with { type: "json" };

const files = await readdir("release");
const extensions = { darwin: ["dmg", "zip"], win32: ["exe"], linux: ["AppImage", "deb"] };
for (const ext of extensions[process.platform]) {
  assert(files.some(file => file.startsWith(`SciDoc-${pkg.version}-`) && file.endsWith(`.${ext}`)), `Missing ${ext}`);
}
const metadata = files.filter(name => name.startsWith("latest") && name.endsWith(".yml"));
assert.equal(metadata.length, 1);
const manifest = load(await readFile(join("release", metadata[0]), "utf8"));
assert.equal(manifest.version, pkg.version);
assert(manifest.files.length);
for (const { url, sha512 } of manifest.files) {
  assert(files.includes(url), `Missing ${url}`);
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(join("release", url))) hash.update(chunk);
  assert.equal(hash.digest("base64"), sha512);
  console.log("Verified", url);
}
