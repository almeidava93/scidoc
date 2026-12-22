import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { expect, type Page, test } from "@playwright/test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { applyCommentAction, byLatestResolved, emptyComments } from "../shared/comments.ts";
import { currentSchemaVersion, newManuscript } from "../shared/manuscript.ts";
import { stackCards } from "../client/src/shell/margin.ts";
import { toolCommand } from "../server/tools.ts";

const workspace = ".scidoc/test-workspace";
const pandocAvailable = spawnSync(toolCommand("pandoc"), ["--version"]).status === 0;
const sentence = "Calibration drift is a persistent source of systematic error.";

function manuscriptWith(text: string) {
  const snapshot = newManuscript();
  snapshot.metadata.title = "Commented paper";
  snapshot.document = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
  return snapshot;
}

/** Selects the first paragraph's text with a triple click. */
async function selectSentence(page: Page) {
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.locator("p").first().click({ clickCount: 3 });
  await expect.poll(() => page.evaluate(() => getSelection()?.toString().trim())).toBe(sentence);
}

function commentMarks(snapshot: { document: unknown }) {
  return [...JSON.stringify(snapshot.document).matchAll(/"type":"comment","attrs":\{"threadId":"([^"]+)"\}/gu)].map((match) => match[1]);
}

test.describe("on the shared test workspace", () => {
  test.beforeEach(async ({ request }) => {
    await rm(`${workspace}/comments.json`, { force: true });
    const response = await request.get("/api/manuscript");
    const reset = await request.put("/api/manuscript", { headers: { "If-Match": response.headers().etag }, data: manuscriptWith(sentence) });
    expect(reset.ok()).toBe(true);
  });
  test.afterAll(async () => { await rm(`${workspace}/comments.json`, { force: true }); });

  test("shows the most recently resolved thread first in the panel", async ({ page, request }) => {
    for (const id of ["thread-alpha", "thread-bravo", "thread-charlie"]) {
      const created = await request.post("/api/comments", { data: { action: "create", threadId: id, commentId: `${id}-c`, quote: id,
        author: "Mira Chen", body: `About ${id}.` } });
      expect(created.ok(), await created.text()).toBe(true);
    }
    for (const id of ["thread-bravo", "thread-alpha", "thread-charlie"]) {
      expect((await request.post("/api/comments", { data: { action: "resolve", threadId: id } })).ok()).toBe(true);
      await new Promise((done) => setTimeout(done, 20));
    }
    await page.goto("/");
    await page.getByRole("button", { name: "Comments (0 open)" }).click();
    const panel = page.getByRole("dialog", { name: "Comments" });
    await panel.getByRole("button", { name: "Resolved (3)" }).click();
    const order = () => panel.getByRole("region", { name: /^Comment thread on/u }).evaluateAll((cards) => cards.map((card) => card.getAttribute("aria-label")));
    await expect.poll(order).toEqual(["thread-charlie", "thread-alpha", "thread-bravo"].map((id) => `Comment thread on "${id}"`));
  });

  test("comments on text, replies, resolves, reopens, and deletes a thread", async ({ page, request }) => {
    await page.setViewportSize({ width: 1100, height: 720 });
    await page.goto("/");
    await selectSentence(page);
    await page.keyboard.press("ControlOrMeta+Alt+m");
    // Without room beside the page, the thread opens in the comments panel and asks for a name once.
    const panel = page.getByRole("dialog", { name: "Comments" });
    await expect(panel.getByRole("region", { name: "New comment" })).toContainText(sentence);
    await expect(panel.getByLabel("Your name")).toBeFocused();
    await page.keyboard.type("Mira Chen");
    await panel.getByRole("textbox", { name: "Comment", exact: true }).fill("Cite the 2019 drift study here.");
    await panel.getByRole("button", { name: "Comment", exact: true }).click();

    const thread = panel.getByRole("region", { name: `Comment thread on "${sentence}"` });
    await expect(thread).toContainText("Mira Chen");
    await expect(thread).toContainText("Cite the 2019 drift study here.");
    await expect(page.locator(".ProseMirror .comment-anchor")).toHaveText(sentence);
    await expect(page.getByRole("button", { name: "Comments (1 open)" })).toBeVisible();

    await thread.getByRole("textbox", { name: "Reply" }).fill("Added it to the references.");
    await thread.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(thread).toContainText("Added it to the references.");
    // The name is remembered for later comments.
    await expect(thread.getByLabel("Your name")).toHaveCount(0);

    // Posted comments are kept as written: only the whole thread can be deleted.
    await expect(thread.getByRole("button", { name: "Edit" })).toHaveCount(0);
    await expect(thread.getByRole("button", { name: /^Delete comment/u })).toHaveCount(0);
    const firstComment = JSON.parse(await readFile(`${workspace}/comments.json`, "utf8")).threads[0];
    for (const action of [
      { action: "edit", threadId: firstComment.id, commentId: firstComment.comments[0].id, body: "Changed." },
      { action: "deleteComment", threadId: firstComment.id, commentId: firstComment.comments[0].id },
    ]) {
      const refused = await request.post("/api/comments", { data: action });
      expect(refused.ok()).toBe(false);
    }

    await thread.getByRole("button", { name: "Resolve" }).click();
    await expect(panel.getByRole("button", { name: "Open (0)" })).toBeVisible();
    await expect(page.locator(".ProseMirror .comment-anchor")).toHaveCount(0);
    await panel.getByRole("button", { name: "Resolved (1)" }).click();
    await thread.getByRole("button", { name: "Reopen" }).click();
    await panel.getByRole("button", { name: "Open (1)" }).click();
    await expect(thread).toBeVisible();
    await expect(page.locator(".ProseMirror .comment-anchor")).toHaveText(sentence);

    await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
    const file = JSON.parse(await readFile(`${workspace}/comments.json`, "utf8"));
    expect(file.threads).toHaveLength(1);
    expect(file.threads[0]).toMatchObject({ quote: sentence, resolved: false });
    expect(file.threads[0].comments.map((entry: { author: string; body: string }) => [entry.author, entry.body])).toEqual([
      ["Mira Chen", "Cite the 2019 drift study here."], ["Mira Chen", "Added it to the references."],
    ]);
    const saved = await (await request.get("/api/manuscript")).json();
    expect(saved.schemaVersion).toBe(currentSchemaVersion);
    expect(commentMarks(saved)).toEqual([file.threads[0].id]);

    if (pandocAvailable) {
      const word = await request.post("/api/export?format=docx");
      expect(word.ok()).toBe(true);
      const document = strFromU8(unzipSync(await word.body())["word/document.xml"]);
      expect(document).toContain("Calibration drift");
      expect(document).not.toContain("drift studies");
      const latex = await request.post("/api/export?format=latex");
      const tex = strFromU8(unzipSync(await latex.body())["main.tex"]);
      expect(tex).toContain("Calibration drift");
      expect(tex).not.toContain("drift studies");
    }

    page.once("dialog", (dialog) => void dialog.accept());
    await thread.getByRole("button", { name: "Delete thread" }).click();
    await expect(thread).toHaveCount(0);
    await expect(page.locator(".ProseMirror [data-comment-thread]")).toHaveCount(0);
    await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
    expect(commentMarks(await (await request.get("/api/manuscript")).json())).toEqual([]);
    expect(JSON.parse(await readFile(`${workspace}/comments.json`, "utf8")).threads).toEqual([]);
  });

  test("shows threads beside their text in the margin and cancels an unfinished comment", async ({ page }) => {
    await page.setViewportSize({ width: 1700, height: 900 });
    await page.addInitScript(() => localStorage.setItem("scidoc-comment-author", "Rafael Silva"));
    await page.goto("/");
    await selectSentence(page);
    await page.keyboard.press("ControlOrMeta+Alt+m");
    const rail = page.getByRole("complementary", { name: "Margin" });
    await expect(rail.getByRole("region", { name: "New comment" })).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Comments" })).toHaveCount(0);
    // Typing right away goes into the comment, not the manuscript.
    await page.keyboard.type("Report the drift rate.");
    await page.keyboard.press("ControlOrMeta+Enter");
    const card = rail.getByRole("region", { name: `Comment thread on "${sentence}"` });
    await expect(card).toContainText("Report the drift rate.");
    await expect(page.getByRole("textbox", { name: "Manuscript" })).toHaveText(sentence);
    const anchor = page.locator(".ProseMirror .comment-anchor");
    const [anchorBox, cardBox] = [await anchor.boundingBox(), await card.boundingBox()];
    expect(Math.abs((anchorBox?.y ?? 0) - (cardBox?.y ?? 0))).toBeLessThan(24);
    expect(cardBox?.x ?? 0).toBeGreaterThan((anchorBox?.x ?? 0) + (anchorBox?.width ?? 0));

    // Moving the cursor out of commented text clears the highlighted thread; moving back selects it.
    await page.getByRole("textbox", { name: "Manuscript" }).focus();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("A second paragraph.");
    await page.getByText("A second paragraph.").click();
    await expect(card).not.toHaveClass(/active/u);
    await anchor.click();
    await expect(card).toHaveClass(/active/u);

    await selectSentence(page);
    await page.keyboard.press("ControlOrMeta+Alt+m");
    await expect(rail.getByRole("region", { name: "New comment" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(rail.getByRole("region", { name: "New comment" })).toHaveCount(0);
    await expect(page.locator(".ProseMirror [data-comment-thread]")).toHaveCount(1);
  });
});

test("lists resolved threads with the most recently resolved first", () => {
  let file = emptyComments();
  for (const [index, id] of ["thread-first", "thread-second", "thread-third"].entries()) {
    file = applyCommentAction(file, { action: "create", threadId: id, commentId: `${id}-c`, quote: id, author: "Mira Chen", body: "Check this." },
      `2026-12-0${index + 1}T10:00:00.000Z`);
  }
  file = applyCommentAction(file, { action: "resolve", threadId: "thread-second" }, "2026-12-05T10:00:00.000Z");
  file = applyCommentAction(file, { action: "resolve", threadId: "thread-first" }, "2026-12-06T10:00:00.000Z");
  file = applyCommentAction(file, { action: "resolve", threadId: "thread-third" }, "2026-12-07T10:00:00.000Z");
  // Reopening forgets the time; resolving again makes the thread the latest.
  file = applyCommentAction(file, { action: "reopen", threadId: "thread-first" }, "2026-12-08T10:00:00.000Z");
  expect(file.threads[0].resolvedAt).toBeUndefined();
  file = applyCommentAction(file, { action: "resolve", threadId: "thread-first" }, "2026-12-09T10:00:00.000Z");
  // A thread resolved before the time was recorded comes after the rest.
  const legacy = { ...file.threads[0], id: "thread-legacy", resolvedAt: undefined };
  const order = [...file.threads, legacy].filter(({ resolved }) => resolved).sort(byLatestResolved).map(({ id }) => id);
  expect(order).toEqual(["thread-first", "thread-third", "thread-second", "thread-legacy"]);
});

test("syncs comments between live drafts and keeps them through versions and projects", async ({ browser, playwright }) => {
  test.setTimeout(90_000);
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address() as AddressInfo;
  reservation.close();
  await once(reservation, "close");
  const address = `http://127.0.0.1:${port}`;
  const root = await mkdtemp(join(tmpdir(), "scidoc-comments-test-"));
  let server: ChildProcess | undefined;
  const api = await playwright.request.newContext({ baseURL: address });
  const first = await browser.newContext();
  const second = await browser.newContext();
  try {
    server = spawn(process.execPath, ["--import", "tsx", "server/dev.ts"], {
      env: { ...process.env, SCIDOC_PORT: String(port), SCIDOC_WORKSPACE: join(root, "workspace") },
      stdio: "ignore", windowsHide: true,
    });
    await expect.poll(async () => {
      try { return (await api.get("/api/workspace", { timeout: 1000 })).status(); } catch { return 0; }
    }, { timeout: 15_000 }).toBe(200);
    const current = await api.get("/api/manuscript");
    expect((await api.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: manuscriptWith(sentence) })).ok()).toBe(true);

    // Two people comment on the same sentence at once in a live draft.
    const pages: Page[] = [];
    for (const [context, name] of [[first, "Mira Chen"], [second, "Rafael Silva"]] as const) {
      await context.addInitScript((author) => localStorage.setItem("scidoc-comment-author", author), name);
      const page = await context.newPage();
      // Too narrow for the margin, so the threads open in the panel.
      await page.setViewportSize({ width: 1100, height: 720 });
      await page.goto(`${address}/?live=1`);
      await expect(page.getByRole("textbox", { name: "Manuscript" })).toHaveText(sentence);
      pages.push(page);
    }
    const [left, right] = pages;
    for (const [page, body] of [[left, "First reviewer note."], [right, "Second reviewer note."]] as const) {
      await selectSentence(page);
      await page.keyboard.press("ControlOrMeta+Alt+m");
      await page.keyboard.type(body);
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(page.getByRole("dialog", { name: "Comments" })).toContainText(body);
    }
    for (const page of pages) {
      const panel = page.getByRole("dialog", { name: "Comments" });
      await expect(panel).toContainText("First reviewer note.");
      await expect(panel).toContainText("Second reviewer note.");
      await expect(panel.getByRole("button", { name: "Open (2)" })).toBeVisible();
    }
    await left.getByRole("dialog", { name: "Comments" }).getByRole("button", { name: "Close" }).click();
    await left.getByRole("button", { name: "Save manuscript", exact: true }).click();
    await expect(left.getByText("All changes saved", { exact: true })).toBeVisible();
    const saved = await api.get("/api/manuscript");
    const comments = await (await api.get("/api/comments")).json();
    expect(comments.threads).toHaveLength(2);
    expect(commentMarks(await saved.json()).sort()).toEqual(comments.threads.map(({ id }: { id: string }) => id).sort());
    await first.close();
    await second.close();

    // A version keeps the discussion as it was.
    const version = await api.post("/api/versions?name=Reviewed", { headers: { "If-Match": saved.headers().etag } });
    expect(version.ok(), await version.text()).toBe(true);
    const { id } = await version.json();
    for (const thread of comments.threads) {
      expect((await api.post("/api/comments", { data: { action: "deleteThread", threadId: thread.id } })).ok()).toBe(true);
    }
    expect((await (await api.get("/api/comments")).json()).threads).toEqual([]);
    const restore = await api.post("/api/versions", { params: { restore: id }, headers: { "If-Match": saved.headers().etag } });
    expect(restore.ok(), await restore.text()).toBe(true);
    expect((await (await api.get("/api/comments")).json()).threads).toEqual(comments.threads);

    // A project file carries the comments, checked like every other member.
    const archive = await api.post("/api/project?save=1");
    expect(archive.ok(), await archive.text()).toBe(true);
    const members = unzipSync(await archive.body());
    expect(JSON.parse(strFromU8(members["workspace/comments.json"])).threads).toEqual(comments.threads);
    const broken = strToU8(JSON.stringify({ version: 1, threads: [{ id: "not valid" }] }));
    const manifest = JSON.parse(strFromU8(members["manifest.json"]));
    for (const entry of manifest.entries) {
      if (entry.path !== "workspace/comments.json") continue;
      entry.size = broken.length;
      entry.sha256 = createHash("sha256").update(broken).digest("hex");
    }
    const tampered = zipSync({ ...members, "workspace/comments.json": broken, "manifest.json": strToU8(JSON.stringify(manifest)) });
    expect((await api.post("/api/project?open=1", { data: Buffer.from(tampered) })).status()).toBe(422);
    expect((await api.post("/api/comments", { data: { action: "deleteThread", threadId: comments.threads[0].id } })).ok()).toBe(true);
    const opened = await api.post("/api/project?open=1", { data: await archive.body() });
    expect(opened.ok(), await opened.text()).toBe(true);
    expect((await (await api.get("/api/comments")).json()).threads).toEqual(comments.threads);
  } finally {
    await first.close().catch(() => {});
    await second.close().catch(() => {});
    await api.dispose();
    if (server && server.exitCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  }
});

test("the margin's cards keep level with their text, and the one being read comes first", () => {
  const cards = [{ id: "a", top: 100, height: 80 }, { id: "b", top: 120, height: 200 }, { id: "c", top: 600, height: 50 }];
  expect([...stackCards(cards, null).values()]).toEqual([100, 198, 600]);
  // Reading the second moves the first up out of its way, when there is room above.
  expect([...stackCards(cards, "b").values()]).toEqual([22, 120, 600]);
  expect([...stackCards(cards, "b", 60).values()]).toEqual([100, 198, 600]);
});
