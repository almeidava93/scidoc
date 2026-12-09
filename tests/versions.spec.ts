import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { manuscriptRoute } from "../server/manuscript.ts";
import { versionsRoute } from "../server/versions.ts";
import { createWriteQueue } from "../server/write-queue.ts";
import { newManuscript } from "../shared/manuscript.ts";

test("captures complete Git versions, serializes writes, and compares saved sections", async ({ playwright }) => {
  const workspace = await mkdtemp(join(tmpdir(), "scidoc-versions-test-"));
  const enqueue = createWriteQueue();
  const manuscripts = manuscriptRoute(workspace, enqueue);
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const versions = versionsRoute(workspace, origin, enqueue);
  server.on("request", (request, response) => {
    const url = new URL(request.url ?? "/", origin);
    if (url.pathname === "/api/versions") void versions(request, response, url);
    else void manuscripts(request, response);
  });
  const api = await playwright.request.newContext({ baseURL: origin });
  try {
    await mkdir(join(workspace, "figures"));
    const figure = join(workspace, "figures", "calibration image.png");
    await copyFile("fixtures/export/figures/calibration.png", figure);
    await copyFile("fixtures/export/numeric.csl", join(workspace, "citation style.csl"));
    await writeFile(join(workspace, "export-profile.json"), JSON.stringify({ cslFile: "citation style.csl" }));
    const heading = (id: string, title: string) => ({
      type: "heading", attrs: { id, level: 1 }, content: [{ type: "text", text: title }],
    });
    const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
    const methods = [heading("methods", "Methods"), paragraph("Initial calibration")];
    const results = [heading("results", "Results"), {
      type: "figure",
      attrs: { id: "fig-calibration", data: { asset: "figures/calibration image.png", alt: "Graph", caption: "Calibration results" } },
    }];
    const snapshot = newManuscript();
    snapshot.references = [{ id: "calibration", type: "book", title: "Calibration reference" }];
    snapshot.document.content = [...methods, ...results];

    const original = await api.get("/api/manuscript");
    const saved = await api.put("/api/manuscript", { headers: { "If-Match": original.headers().etag }, data: snapshot });
    expect(saved.ok()).toBe(true);
    const expected = saved.headers().etag;
    const empty = await api.get("/api/versions");
    expect(await empty.json()).toEqual({ versions: [] });
    const create = (name: string, etag = expected) => api.post("/api/versions", {
      params: { name }, headers: { "If-Match": etag },
    });
    const concurrent = await Promise.all([create("First checkpoint"), create("Coauthor checkpoint")]);
    for (const response of concurrent) expect(response.status(), await response.text()).toBe(201);
    const { versions: history } = await (await api.get("/api/versions")).json();
    expect(history.map(({ name }: { name: string }) => name).sort()).toEqual(["Coauthor checkpoint", "First checkpoint"]);

    const git = (args: string[]) => execFileSync("git", ["--git-dir", join(workspace, "versions.git"), ...args]);
    expect(git(["rev-parse", `${history[0].id}^1`]).toString().trim()).toBe(history[1].id);
    expect(git(["rev-parse", `${history[0].id}^{tree}`]).toString()).toBe(git(["rev-parse", `${history[1].id}^{tree}`]).toString());
    const version = history[1].id;
    expect(git(["ls-tree", "-r", "--name-only", version]).toString()).toContain("assets/figures/calibration image.png");
    expect(git(["show", `${version}:profile/cslFile.csl`]).toString()).toContain("<style");
    expect(JSON.parse(git(["show", `${version}:export-profile.json`]).toString())).toEqual({ cslFile: "profile/cslFile.csl" });
    expect(JSON.parse(git(["show", `${version}:manuscript.json`]).toString()).references).toEqual(snapshot.references);

    snapshot.metadata.title = "Calibration study";
    snapshot.citationStyle = "ieee";
    snapshot.document.content = [...results, methods[0], paragraph("Updated calibration"), heading("appendix", "Appendix")];
    const updated = await api.put("/api/manuscript", { headers: { "If-Match": expected }, data: snapshot });
    expect(updated.ok()).toBe(true);
    expect((await create("Stale checkpoint")).status()).toBe(412);
    const comparison = await api.get("/api/versions", { params: { compare: version } });
    expect(comparison.ok()).toBe(true);
    expect(await comparison.json()).toMatchObject({
      metadataChanged: true,
      citationStyleChanged: true,
      changes: [
        { change: "Moved", before: { title: "Results", number: "2" }, after: { number: "1" } },
        { change: "Moved and edited", before: { text: "Initial calibration" }, after: { text: "Updated calibration" } },
        { change: "Added", before: null, after: { title: "Appendix" } },
      ],
    });

    await rm(figure);
    const interrupted = await create("Missing figure checkpoint", updated.headers().etag);
    expect(interrupted.status()).toBe(422);
    expect(await interrupted.json()).toMatchObject({ error: expect.stringContaining("calibration image.png") });
    expect((await (await api.get("/api/versions")).json()).versions).toHaveLength(2);
    const restore = await api.post("/api/versions", {
      params: { restore: version }, headers: { "If-Match": updated.headers().etag },
    });
    expect(restore.ok(), await restore.text()).toBe(true);
    const restored = await (await api.get("/api/manuscript")).json();
    expect(restored.document.content).toEqual([...methods, ...results]);
    expect(restored.references).toEqual(snapshot.references);
    expect((await (await api.get("/api/versions")).json()).versions).toHaveLength(3);
    expect((await readFile(figure)).length).toBeGreaterThan(0);
    expect(JSON.parse((await readFile(join(workspace, "export-profile.json"))).toString()).cslFile).toBe("profile/cslFile.csl");
    expect((await readFile(join(workspace, "profile/cslFile.csl"))).toString()).toContain("<style");
    const staleRestore = await api.post("/api/versions", {
      params: { restore: version }, headers: { "If-Match": updated.headers().etag },
    });
    expect(staleRestore.status()).toBe(412);
  } finally {
    await api.dispose();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(workspace, { recursive: true, force: true });
  }
});

test("shows saved versions and their differences in the editor", async ({ page }) => {
  const version = { id: "a".repeat(40), name: "Submission draft", date: "2026-12-08T00:00:00Z" };
  let created = false;
  await page.route("**/api/versions**", async (route) => {
    const request = route.request();
    const query = new URL(request.url()).searchParams;
    if (request.method() === "POST") {
      expect(query.get("name")).toBe(version.name);
      expect(request.headers()["if-match"]).toBeTruthy();
      created = true;
      return route.fulfill({ status: 201, json: { id: version.id } });
    }
    if (query.get("compare")) return route.fulfill({ json: {
      version, metadataChanged: false, referencesChanged: false, citationStyleChanged: false,
      changes: [{ id: "results", change: "Edited", before: { title: "Results", number: "1", text: "Old reading" },
        after: { title: "Results", number: "1", text: "Revised reading" } }],
    } });
    return route.fulfill({ json: { versions: created ? [version] : [] } });
  });
  await page.route("**/api/manuscript", (route) => route.fulfill({ json: newManuscript(), headers: { ETag: '"empty"', "X-SciDoc-Workspace-Id": "test-workspace" } }));
  await page.goto("/");
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Version history" }).click();
  const dialog = page.getByRole("dialog", { name: "Version history" });
  await expect(dialog.getByText("No versions yet.")).toBeVisible();
  await dialog.getByLabel("Version name").fill(version.name);
  await dialog.getByRole("button", { name: "Create version" }).click();
  await dialog.getByRole("button", { name: "Compare Submission draft" }).click();
  const comparison = dialog.getByRole("region", { name: "Version comparison" });
  await expect(comparison).toContainText("Old reading");
  await expect(comparison).toContainText("Revised reading");
});
