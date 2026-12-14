import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { startProduction } from "../runtime/server/production.js";

const root = await mkdtemp(join(tmpdir(), "scidoc-runtime-"));
process.env.SCIDOC_WORKSPACE = join(root, "workspace");
const secret = randomUUID();
const backend = await startProduction(secret);
try {
  const headers = { "x-scidoc-session": secret };
  const get = (path, options = { headers }) => fetch(backend.origin + path, options);
  assert.equal((await get("/api/manuscript", {})).status, 403);
  assert.equal((await get("/", { headers: { ...headers, origin: "https://example.org" } })).status, 403);
  assert.equal((await get("/server/app.js")).status, 404);
  assert.equal((await get("/api/manuscript")).status, 200);
  const html = await (await get("/")).text();
  assert.match(html, /<title>SciDoc/);
  for (const [, path] of html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/gu)) {
    assert.equal((await get(path)).status, 200);
  }
} finally {
  await backend.close();
  await rm(root, { recursive: true, force: true });
}
