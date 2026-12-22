import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { compareManuscripts } from "../server/compare.ts";
import { manuscriptRoute } from "../server/manuscript.ts";
import { versionsRoute } from "../server/versions.ts";
import { createWriteQueue } from "../server/write-queue.ts";
import { type ManuscriptSnapshot, newManuscript } from "../shared/manuscript.ts";
import { openMenu } from "./shell.ts";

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
    const compared = await comparison.json();
    expect(compared).toMatchObject({
      base: { id: version, name: "First checkpoint" },
      head: { id: "current", name: "Current manuscript" },
      metadata: { fields: [{ field: "Title", before: [], after: [{ text: "Calibration study", change: "added" }] }] },
      citationStyle: { before: "apa", after: "ieee" },
    });
    expect(compared.sections.map(({ key, status, before, after }: { key: string; status: string; before: { number: string } | null; after: { number: string } | null }) =>
      [key, status, before?.number ?? null, after?.number ?? null])).toEqual([
      ["id:results", "moved", "2", "1"],
      ["id:methods", "moved and edited", "1", "2"],
      ["id:appendix", "added", null, "3"],
    ]);
    expect(compared.sections[1].rows[1]).toEqual({
      kind: "changed",
      before: [{ text: "Initial", change: "removed" }, { text: " calibration" }],
      after: [{ text: "Updated", change: "added" }, { text: " calibration" }],
    });
    const between = await api.get("/api/versions", { params: { base: history[1].id, head: history[0].id } });
    expect(await between.json()).toMatchObject({ sections: [{ status: "unchanged" }, { status: "unchanged" }], citationStyle: null });
    const swapped = await (await api.get("/api/versions", { params: { base: "current", head: version } })).json();
    expect(swapped.sections.map(({ status }: { status: string }) => status)).toEqual(["moved and edited", "removed", "moved"]);
    expect((await api.get("/api/versions", { params: { base: "nonsense", head: "current" } })).status()).toBe(400);
    expect((await api.get("/api/versions", { params: { base: "b".repeat(40), head: "current" } })).status()).toBe(404);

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

test("compares paragraphs word by word, marks moved paragraphs, and details metadata and references", () => {
  const heading = (id: string, title: string) => ({ type: "heading", attrs: { id, level: 1 }, content: [{ type: "text", text: title }] });
  const paragraph = (text: string, bold = false) => ({ type: "paragraph", content: [{ type: "text", text, ...(bold ? { marks: [{ type: "bold" }] } : {}) }] });
  const snapshot = (content: unknown[], change: (value: ManuscriptSnapshot) => void = () => {}) => {
    const value = newManuscript();
    value.document.content = content as ManuscriptSnapshot["document"]["content"];
    change(value);
    return value;
  };
  const before = snapshot([
    heading("intro", "Introduction"), paragraph("Keep this."), paragraph("Move me elsewhere."), paragraph("Plain words."),
    heading("discussion", "Discussion"), paragraph("The old ending."),
  ], (value) => {
    value.metadata.authors = [{ name: "Ana Lima", affiliations: ["Unit A"] }, { name: "Bo Chen", affiliations: [] }];
    value.references = [
      { id: "smith", type: "article-journal", title: "Old title", author: [{ family: "Smith" }], issued: { "date-parts": [[2020]] } },
      { id: "gone", type: "book", title: "Removed book" },
    ];
  });
  const after = snapshot([
    heading("intro", "Introduction"), paragraph("Keep this."), paragraph("Plain words.", true),
    heading("discussion", "Discussion and outlook"), paragraph("The new ending."), paragraph("Move me elsewhere."),
  ], (value) => {
    value.metadata.authors = [{ name: "Ana Lima", affiliations: ["Unit B"] }, { name: "Bo Chen", affiliations: [] }, { name: "Cy Diaz", affiliations: [] }];
    value.references = [
      { id: "smith", type: "article-journal", title: "New title", author: [{ family: "Smith" }], issued: { "date-parts": [[2020]] } },
      { id: "new", type: "book", title: "Added book" },
    ];
  });
  const result = compareManuscripts(before, after);
  const [intro, discussion] = result.sections;
  expect(intro.status).toBe("edited");
  expect(intro.rows).toEqual([
    { kind: "same", text: "Introduction", heading: true },
    { kind: "same", text: "Keep this." },
    { kind: "removed", text: "Move me elsewhere.", moved: true },
    { kind: "changed", before: [{ text: "Plain words." }], after: [{ text: "Plain words." }], note: "Formatting or other details changed" },
  ]);
  expect(discussion.rows).toEqual([
    { kind: "changed", heading: true, before: [{ text: "Discussion" }], after: [{ text: "Discussion" }, { text: " and outlook", change: "added" }] },
    { kind: "changed", before: [{ text: "The " }, { text: "old", change: "removed" }, { text: " ending." }],
      after: [{ text: "The " }, { text: "new", change: "added" }, { text: " ending." }] },
    { kind: "added", text: "Move me elsewhere.", moved: true },
  ]);
  expect(result.metadata.authors).toEqual({
    added: ["Cy Diaz"],
    removed: [],
    edited: [{ label: "Ana Lima", fields: [{ field: "Details",
      before: [{ text: "Ana Lima · (Unit " }, { text: "A", change: "removed" }, { text: ")" }],
      after: [{ text: "Ana Lima · (Unit " }, { text: "B", change: "added" }, { text: ")" }] }] }],
  });
  expect(result.references).toEqual({
    added: ["Added book"],
    removed: ["Removed book"],
    edited: [{ label: "Smith 2020: New title", fields: [{ field: "title",
      before: [{ text: "Old", change: "removed" }, { text: " title" }], after: [{ text: "New", change: "added" }, { text: " title" }] }] }],
  });
});

test("opens a full-screen comparison of any two versions with highlights, folding and change navigation", async ({ page }) => {
  const versions = [
    { id: "b".repeat(40), name: "Revision", date: "2026-12-09T00:00:00Z" },
    { id: "a".repeat(40), name: "Submission draft", date: "2026-12-08T00:00:00Z" },
  ];
  const requests: string[] = [];
  await page.route("**/api/versions**", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (!query.get("base")) return route.fulfill({ json: { versions } });
    requests.push(`${query.get("base")?.slice(0, 7)}..${query.get("head")?.slice(0, 7)}`);
    const entry = (id: string | null) => versions.find((version) => version.id === id) ?? { id: "current", name: "Current manuscript", date: null };
    return route.fulfill({ json: {
      base: entry(query.get("base")), head: entry(query.get("head")),
      metadata: { fields: [{ field: "Title", before: [{ text: "Old", change: "removed" }, { text: " study" }], after: [{ text: "New", change: "added" }, { text: " study" }] }],
        authors: { added: [], removed: [], edited: [] } },
      references: { added: ["Smith 2020: A new study"], removed: [], edited: [] },
      citationStyle: null,
      sections: [
        { key: "id:intro", status: "unchanged", level: 1, before: { title: "Introduction", number: "1" }, after: { title: "Introduction", number: "1" },
          rows: [{ kind: "same", text: "Introduction", heading: true }, { kind: "same", text: "Background paragraph." }] },
        { key: "id:results", status: "edited", level: 1, before: { title: "Results", number: "2" }, after: { title: "Results", number: "2" },
          rows: [{ kind: "same", text: "Results", heading: true }, { kind: "same", text: "First steady paragraph." }, { kind: "same", text: "Second steady paragraph." },
            { kind: "changed", before: [{ text: "Old", change: "removed" }, { text: " reading" }], after: [{ text: "Revised", change: "added" }, { text: " reading" }] }] },
        { key: "id:limits", status: "removed", level: 1, before: { title: "Limits", number: "3" }, after: null,
          rows: [{ kind: "removed", text: "Limits", heading: true }, { kind: "removed", text: "A caveat." }] },
      ],
    } });
  });
  await page.route("**/api/manuscript", (route) => route.fulfill({ json: newManuscript(), headers: { ETag: '"empty"', "X-SciDoc-Workspace-Id": "test-workspace" } }));
  await page.goto("/");
  await openMenu(page, "File");
  await page.getByRole("menuitem", { name: "Version history" }).click();
  const panel = page.getByRole("dialog", { name: "Version history" });
  await panel.getByRole("button", { name: "Compare Submission draft" }).click();

  const view = page.getByRole("dialog", { name: "Compare versions" });
  await expect(view).toBeVisible();
  expect(requests.at(-1)).toBe("aaaaaaa..current");
  const body = view.getByRole("region", { name: "Version comparison" });
  await expect(body.locator("del", { hasText: "Old" }).last()).toBeVisible();
  await expect(body.locator("ins", { hasText: "Revised" })).toBeVisible();
  await expect(body.getByRole("region", { name: "Limits, removed" })).toContainText("A caveat.");
  await expect(body.getByRole("region", { name: "Reference library" })).toContainText("Smith 2020: A new study");
  // The heading is in the title bar, and both unchanged paragraphs fold into one line until opened.
  await expect(body.getByText("First steady paragraph.")).toHaveCount(0);
  await body.getByRole("button", { name: "Show 2 unchanged paragraphs" }).click();
  await expect(body.getByText("First steady paragraph.")).toHaveCount(2);
  await expect(body.getByText("Background paragraph.")).toHaveCount(0);
  await body.getByRole("button", { name: /1 unchanged section: 1 Introduction/u }).click();
  await expect(body.getByText("Background paragraph.")).toHaveCount(2);

  // Highlights are not colour alone: each side carries a marker and screen-reader text.
  await expect(body.locator(".diff-removed .diff-marker").first()).toHaveText("−");
  await expect(body.locator(".diff-added .diff-marker").first()).toHaveText("+");

  await expect(view.getByText("6 changes")).toBeVisible();
  await view.getByRole("button", { name: "Next change" }).click();
  await expect(view.getByText("Change 1 of 6")).toBeVisible();
  await body.press("n");
  await expect(view.getByText("Change 2 of 6")).toBeVisible();
  await body.press("p");
  await expect(view.getByText("Change 1 of 6")).toBeVisible();

  await view.getByRole("button", { name: "One column" }).click();
  await expect(body).toHaveClass(/compare-unified/u);
  await view.getByRole("button", { name: "Swap the two versions" }).click();
  await expect.poll(() => requests.at(-1)).toBe("current..aaaaaaa");
  await expect(view.getByLabel("From")).toHaveValue("current");
  await view.getByLabel("To").selectOption(versions[0].id);
  await expect.poll(() => requests.at(-1)).toBe("current..bbbbbbb");
  await view.getByRole("button", { name: "Close comparison" }).click();
  await expect(view).toHaveCount(0);
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Compare two versions…" }).click();
  await expect.poll(() => requests.at(-1)).toBe("aaaaaaa..bbbbbbb");
});

test("the version history drawer lines up its form and its actions, however long a name is", async ({ page }) => {
  const names = ["Revision after the second round of reviewer comments", "Revision"];
  await page.route("**/api/versions**", (route) => route.fulfill({ json: {
    versions: names.map((name, index) => ({ id: String(index).repeat(40), name, date: "2026-12-09T00:00:00Z" })) } }));
  await page.goto("/");
  const menu = await openMenu(page, "File");
  await menu.getByRole("menuitem", { name: /^Version history/u }).click();
  const drawer = page.getByRole("dialog", { name: "Version history" });
  const box = async (locator: Locator) => {
    const found = await locator.boundingBox();
    if (!found) throw new Error("Not shown.");
    return { ...found, right: found.x + found.width, middle: found.y + found.height / 2 };
  };
  const [field, create] = [await box(drawer.getByLabel("Version name")), await box(drawer.getByRole("button", { name: "Create version" }))];
  expect(Math.abs(field.middle - create.middle)).toBeLessThan(1);
  const rows = await Promise.all(names.map(async (name) => ({
    compare: await box(drawer.getByRole("button", { name: `Compare ${name}`, exact: true })),
    restore: await box(drawer.getByRole("button", { name: `Restore ${name}`, exact: true })),
  })));
  for (const { compare, restore } of rows) {
    expect(Math.abs(compare.y - restore.y)).toBeLessThan(1);
    expect(Math.abs(compare.x - rows[0].compare.x)).toBeLessThan(1);
  }
});
