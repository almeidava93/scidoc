import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { currentSchemaVersion, newManuscript } from "../shared/manuscript.ts";
import { newerProject, projectFormat } from "../shared/project.ts";

test("Save updates the linked project file after editing", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { showSaveFilePicker: async () => (await navigator.storage.getDirectory()).getFileHandle("paper.scidoc", { create: true }) });
  });
  await page.goto("/");
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Save project" }).click();
  await expect(page.getByText("Saved to paper.scidoc.")).toBeVisible();
  const title = `Saved to disk ${Date.now()}`;
  await page.getByRole("textbox", { name: "Title", exact: true }).fill(title);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved to paper.scidoc.")).toBeVisible();
  await page.reload();
  const latestTitle = `Saved after reload ${Date.now()}`;
  await page.getByRole("textbox", { name: "Title", exact: true }).fill(latestTitle);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved to paper.scidoc.")).toBeVisible();
  const bytes = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const file = await (await root.getFileHandle("paper.scidoc")).getFile();
    return Array.from(new Uint8Array(await file.arrayBuffer()));
  });
  const snapshot = JSON.parse(strFromU8(unzipSync(Uint8Array.from(bytes))["workspace/manuscript.json"]));
  expect(snapshot.metadata.title).toBe(latestTitle);
});

test("a project from a newer SciDoc offers the update", async ({ page }) => {
  const open = async () => {
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Open project/u }).click();
    await (await chooser).setFiles({ name: "newer.scidoc", mimeType: "application/zip",
      buffer: Buffer.from(zipSync({ "manifest.json": strToU8(JSON.stringify({ format: "scidoc-project", version: 99, entries: [] })) })) });
  };
  await page.addInitScript(() => { Object.assign(window, { showOpenFilePicker: undefined }); });
  await page.goto("/");
  await open();
  const notice = page.getByRole("alert").filter({ hasText: newerProject });
  await expect(notice.getByRole("link", { name: "See all releases" })).toHaveAttribute("href", "https://github.com/almeidava93/scidoc/releases");
  // Only the desktop app can update itself.
  await expect(notice.getByRole("button", { name: "Check for updates" })).toHaveCount(0);
  await page.screenshot({ path: "test-results/update-notice.png" });
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toHaveCount(0);
});

test("saves and reopens a verified project without overwriting the old workspace", async ({ playwright }) => {
  test.setTimeout(60_000);
  const root = await mkdtemp(join(tmpdir(), "scidoc-project-test-"));
  const port = await new Promise<number>((resolve) => {
    const socket = createServer();
    socket.listen(0, "127.0.0.1", () => {
      const address = socket.address();
      socket.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
  const server = spawn(process.execPath, ["--import", "tsx", "server/dev.ts"], {
    cwd: process.cwd(), env: { ...process.env, SCIDOC_WORKSPACE: join(root, "workspace"), SCIDOC_PORT: String(port) },
    stdio: "ignore", windowsHide: true,
  });
  const api = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${port}` });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      try { ready = (await api.get("/api/manuscript", { timeout: 1000 })).ok(); } catch { /* still starting */ }
      if (ready) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    expect(ready).toBe(true);
    const current = await api.get("/api/manuscript");
    const snapshot = newManuscript();
    snapshot.metadata.title = "Portable paper";
    expect((await api.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot })).ok()).toBe(true);
    const uploaded = await api.post("/api/profiles/file?field=cslFile&name=numeric.csl", { data: await readFile("fixtures/export/numeric.csl") });
    expect(uploaded.ok()).toBe(true);
    const profile = await api.get("/api/profiles");
    const set = await profile.json();
    set.profiles[0].settings.cslFile = (await uploaded.json()).path;
    expect((await api.put("/api/profiles", { headers: { "If-Match": profile.headers().etag }, data: set })).ok()).toBe(true);
    const saved = await api.get("/api/manuscript");
    expect((await api.post("/api/versions?name=First", { headers: { "If-Match": saved.headers().etag } })).ok()).toBe(true);
    const archive = await api.post("/api/project?save=1");
    expect(archive.ok(), await archive.text()).toBe(true);
    const bytes = await archive.body();
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
    const bad = await api.post("/api/project?open=1", { data: Buffer.from("invalid") });
    expect(bad.status()).toBe(422);
    const members = unzipSync(bytes);
    const corrupt = zipSync({ ...members, "workspace/manuscript.json": strToU8("broken") });
    expect((await api.post("/api/project?open=1", { data: Buffer.from(corrupt) })).status()).toBe(422);
    const manifest = JSON.parse(strFromU8(members["manifest.json"]));
    const future = zipSync({ ...members, "manifest.json": strToU8(JSON.stringify({ ...manifest, version: projectFormat + 1 })) });
    const refused = await api.post("/api/project?open=1", { data: Buffer.from(future) });
    expect(refused.status()).toBe(422);
    expect((await refused.json()).error).toBe(newerProject);
    // Without reference notes, a project still opens in builds from before them.
    expect(manifest.version).toBe(1);
    const newerText = strToU8(JSON.stringify({ ...snapshot, schemaVersion: currentSchemaVersion + 1 }));
    const newerManifest = { ...manifest, entries: manifest.entries.map((entry: { path: string }) => entry.path !== "workspace/manuscript.json" ? entry
      : { ...entry, size: newerText.length, sha256: createHash("sha256").update(newerText).digest("hex") }) };
    const newer = await api.post("/api/project?open=1", { data: Buffer.from(zipSync({ ...members, "workspace/manuscript.json": newerText,
      "manifest.json": strToU8(JSON.stringify(newerManifest)) })) });
    expect((await newer.json()).error).toBe(newerProject);
    expect((await (await api.get("/api/manuscript")).json()).metadata.title).toBe("Portable paper");

    const changed = await api.get("/api/manuscript");
    snapshot.metadata.title = "Working copy";
    expect((await api.put("/api/manuscript", { headers: { "If-Match": changed.headers().etag }, data: snapshot })).ok()).toBe(true);
    const opened = await api.post("/api/project?open=1", { data: bytes });
    expect(opened.ok(), await opened.text()).toBe(true);
    expect((await (await api.get("/api/manuscript")).json()).metadata.title).toBe("Portable paper");
    expect((await (await api.get("/api/versions")).json()).versions).toHaveLength(1);
    const reopenedProfiles = await (await api.get("/api/profiles")).json();
    expect(reopenedProfiles.profiles[0].settings.cslFile).toBe(set.profiles[0].settings.cslFile);
    expect(JSON.parse(await readFile(join(root, "workspace", "manuscript.json"), "utf8")).metadata.title).toBe("Working copy");
    const repeat = await api.post("/api/project?save=1");
    expect(repeat.ok()).toBe(true);

    // A project saved before schema version 2 opens and is upgraded on load.
    const v1Members = unzipSync(bytes);
    const saved2 = JSON.parse(strFromU8(v1Members["workspace/manuscript.json"]));
    const { language: _language, ...v1Metadata } = saved2.metadata;
    const v1Manuscript = strToU8(`${JSON.stringify({ ...saved2, schemaVersion: 1, metadata: v1Metadata }, null, 2)}
`);
    const v1Manifest = JSON.parse(strFromU8(v1Members["manifest.json"]));
    for (const entry of v1Manifest.entries) {
      if (entry.path !== "workspace/manuscript.json") continue;
      entry.size = v1Manuscript.length;
      entry.sha256 = createHash("sha256").update(v1Manuscript).digest("hex");
    }
    const v1Project = zipSync({ ...v1Members, "workspace/manuscript.json": v1Manuscript, "manifest.json": strToU8(JSON.stringify(v1Manifest)) });
    const openedV1 = await api.post("/api/project?open=1", { data: Buffer.from(v1Project) });
    expect(openedV1.ok(), await openedV1.text()).toBe(true);
    const upgraded = await (await api.get("/api/manuscript")).json();
    expect(upgraded.schemaVersion).toBe(currentSchemaVersion);
    expect(upgraded.metadata).toMatchObject({ title: "Portable paper", language: "en-US" });
  } finally {
    await api.dispose();
    server.kill();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  }
});
