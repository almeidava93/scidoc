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
  const version = await get("/api/manuscript");
  const saved = await get("/api/versions?name=Portable", {
    method: "POST", headers: { ...headers, "If-Match": version.headers.get("etag") },
  });
  assert.equal(saved.status, 201, await saved.text());
  const git = process.env.SCIDOC_GIT_DIR;
  process.env.SCIDOC_GIT_DIR = join(root, "no-such-git");
  const failed = await get("/api/project?save=1", { method: "POST", headers });
  assert.equal(failed.status, 422);
  assert.match(await failed.text(), /Git version history/);
  if (git) process.env.SCIDOC_GIT_DIR = git;
  else delete process.env.SCIDOC_GIT_DIR;
  const project = await get("/api/project?save=1", { method: "POST", headers });
  assert.equal(project.status, 200);
  const opened = await get("/api/project?open=1", { method: "POST", headers, body: await project.arrayBuffer() });
  assert.equal(opened.status, 200, await opened.text());
  assert.match(await (await get("/api/versions")).text(), /Portable/);
  const html = await (await get("/")).text();
  assert.match(html, /<title>SciDoc/);
  for (const [, path] of html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/gu)) {
    assert.equal((await get(path)).status, 200);
  }
} finally {
  await backend.close();
  await rm(root, { recursive: true, force: true });
}
