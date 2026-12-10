import { readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { type ManuscriptSnapshot, newManuscript } from "../shared/manuscript.ts";

/**
 * A fake model behind the Anthropic API that reviews and replies. Its review quotes one passage
 * that is in the text and one that is not; its replies repeat the passage it was sent, and say
 * whether it saw a sentence added after the review.
 */
const key = "sk-ant-review-test-0001";
let fake: Server;
let base = "";
const prompts: { system: string; user: string }[] = [];

type Paragraph = { id: string; text: string };
function reviewAnswer(user: string) {
  const { paragraphs } = JSON.parse(user.slice(user.indexOf("Text to review:") + "Text to review:".length)) as { paragraphs: Paragraph[] };
  const methods = paragraphs.find(({ text }) => text.includes("consistent across sites"));
  // Asked to edit, the model proposes two changes: one in plain text, and one that moves a citation.
  if (user.includes("The author asks: Tighten the wording.")) {
    const cited = paragraphs.find(({ text }) => text.includes("showed, the effect was small."));
    const label = cited && /^As (.*) showed/u.exec(cited.text)?.[1];
    return { comments: methods && cited && label ? [
      { paragraph: methods.id, quote: "consistent across sites", comment: "Name the number of sites.",
        editOriginal: "consistent across sites", editReplacement: "consistent across all three sites" },
      { paragraph: cited.id, quote: "showed, the effect was small.", comment: "Lead with the finding.",
        editOriginal: cited.text, editReplacement: `The effect was small, as ${label} showed.` },
      { paragraph: methods.id, quote: "The results", comment: "This edit quotes text that is not there.",
        editOriginal: "text that is not there", editReplacement: "anything" },
    ] : [] };
  }
  // Asked to retitle, the model quotes the heading as it read it: with its marker, or with its number only.
  const heading = paragraphs.find(({ text }) => text.startsWith("# 2 "));
  if (heading && user.includes("The author asks: Retitle with the marker.")) {
    return { comments: [{ paragraph: heading.id, quote: heading.text, comment: "A fuller title.",
      editOriginal: heading.text, editReplacement: "# 2 Materials and methods" }] };
  }
  if (heading && user.includes("The author asks: Retitle with the number.")) {
    return { comments: [{ paragraph: heading.id, quote: heading.text.slice(2), comment: "Lead with the methods.",
      editOriginal: heading.text.slice(2), editReplacement: "3. Methods and materials" }] };
  }
  return { comments: methods ? [
    { paragraph: methods.id, quote: "consistent across sites", comment: "Say how consistency across sites was measured." },
    { paragraph: methods.id, quote: "a sentence that is not there", comment: "Describe how the sites were chosen." },
  ] : [] };
}
function replyAnswer(user: string) {
  const passage = /The passage now reads: “(.*)”\./u.exec(user)?.[1] ?? "deleted";
  if (user.trimEnd().endsWith("Rewrite it, please.")) {
    return { reply: "Here is a tighter version.", editOriginal: passage, editReplacement: `${passage} (all three)` };
  }
  return { reply: `Passage: ${passage}. Saw the protocol sentence: ${user.includes("one protocol") ? "yes" : "no"}.` };
}

test.beforeAll(async () => {
  fake = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    const json = (status: number, value: unknown) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (new URL(request.url ?? "/", "http://fake").pathname !== "/anthropic/v1/messages") return json(404, { error: "No route" });
    if (request.headers["x-api-key"] !== key && request.headers.authorization !== `Bearer ${key}`) return json(401, { type: "error", error: { type: "authentication_error", message: "bad key" } });
    const user = body.messages[0].content as string;
    const system = body.system as string;
    // A reply asked for with "SLOW please" answers late, so a test can stop it.
    if (user.trimEnd().endsWith("SLOW please")) await new Promise((done) => setTimeout(done, 4000));
    prompts.push({ system, user });
    const answer = system.includes("comment thread") ? replyAnswer(user) : reviewAnswer(user);
    return json(200, { id: "msg_1", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "text", text: JSON.stringify(answer) }], usage: { input_tokens: 100, output_tokens: 20 } });
  });
  await new Promise<void>((done) => fake.listen(0, "127.0.0.1", done));
  const address = fake.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});
test.afterAll(() => new Promise<void>((done) => fake.close(() => done())));

const text = (value: string) => ({ type: "text", text: value });
const workspace = resolve(".scidoc/test-workspace");

function manuscript(): ManuscriptSnapshot {
  const snapshot = newManuscript();
  snapshot.metadata.abstract = "We measured drift at three sites.";
  snapshot.references = [{ id: "zylberfeld2021", type: "article-journal", title: "A secret reference title",
    author: [{ given: "Ilse", family: "Zylberfeld" }], issued: { "date-parts": [[2021]] } }];
  snapshot.document = { type: "doc", content: [
    { type: "heading", attrs: { id: "sec-intro", level: 1 }, content: [text("Introduction")] },
    { type: "paragraph", content: [text("An introduction that sets out the question.")] },
    { type: "heading", attrs: { id: "sec-methods", level: 1 }, content: [text("Methods")] },
    { type: "paragraph", content: [text("The results were consistent across sites.")] },
    { type: "paragraph", content: [text("As "), { type: "citation", attrs: { items: [{ referenceId: "zylberfeld2021" }] } }, text(" showed, the effect was small.")] },
  ] };
  return snapshot;
}

async function removeConnections(request: APIRequestContext) {
  const { connections } = await (await request.get("/api/ai/connections")).json() as { connections: { id: string }[] };
  for (const { id } of connections) await request.delete(`/api/ai/connections/${id}`);
}

async function open(page: Page, request: APIRequestContext, snapshot = manuscript()) {
  expect((await request.post("/api/ai/connections", { data: {
    name: "Claude", provider: "anthropic", baseUrl: `${base}/anthropic`, model: "claude-opus-5-5", apiKey: key } })).ok()).toBe(true);
  const current = await request.get("/api/manuscript");
  const saved = await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot });
  expect(saved.ok(), await saved.text()).toBe(true);
  // A narrow window shows comments in the panel, where every thread can be replied to.
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem("scidoc-view", JSON.stringify({ proofing: false }));
    localStorage.setItem("scidoc-comment-author", "Rafael Silva");
  });
  await page.goto("/");
  await page.getByRole("textbox", { name: "Manuscript" }).getByText("consistent across sites").click();
}

async function reviewSection(page: Page, instruction: string) {
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "Review with AI…" }).click();
  const dialog = page.getByRole("dialog", { name: "Review with AI" });
  await dialog.getByRole("textbox", { name: "What should the review look at?" }).fill(instruction);
  await dialog.getByRole("button", { name: "Review", exact: true }).click();
  await expect(dialog).toBeHidden();
  return page.getByRole("dialog", { name: "Comments" });
}

/** AI suggestions in the text: one can show as several pieces, split where a comment highlight starts. */
const suggestionCount = (page: Page) => page.locator(".ProseMirror [data-ai-suggestion]")
  .evaluateAll((pieces) => new Set(pieces.map((piece) => piece.getAttribute("data-ai-suggestion"))).size);
const threadOn = (panel: ReturnType<Page["getByRole"]>, quote: string) => panel.getByRole("region", { name: `Comment thread on "${quote}"` });

test.beforeEach(async ({ request }) => {
  await removeConnections(request);
  await rm(`${workspace}/comments.json`, { force: true });
  await rm(`${workspace}/ai-usage.json`, { force: true });
  prompts.length = 0;
});
test.afterEach(async ({ request }) => {
  await removeConnections(request);
  await rm(`${workspace}/comments.json`, { force: true });
  await rm(`${workspace}/ai-usage.json`, { force: true });
  const response = await request.get("/api/manuscript");
  await request.put("/api/manuscript", { headers: { "If-Match": response.headers().etag }, data: newManuscript() });
});

test("reviews a section with AI comments anchored to the passages they quote", async ({ page, request }) => {
  await open(page, request);
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "Review with AI…" }).click();
  const dialog = page.getByRole("dialog", { name: "Review with AI" });
  await expect(dialog.getByRole("radio", { name: /This section: .*Methods/u })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: "The selection" })).toBeDisabled();
  await expect(dialog).toContainText("Claude, claude-opus-5-5 on this computer");
  await expect(dialog).toContainText("16 words in 3 paragraphs");
  await dialog.getByRole("button", { name: "Does the discussion follow from the results?" }).click();
  await expect(dialog.getByRole("textbox", { name: "What should the review look at?" })).toHaveValue("Does the discussion follow from the results?");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  // Ctrl+Alt+V works wherever the focus is, such as on the menu bar after using a menu.
  await expect(page.locator(".ai-review-dialog")).toHaveCount(0);
  await page.getByRole("menuitem", { name: "AI", exact: true }).focus();
  await page.keyboard.press("ControlOrMeta+Alt+KeyV");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  const panel = await reviewSection(page, "Critique the methods.");
  await expect(page.getByText("Claude (claude-opus-5-5) on this computer left 2 comments on")).toBeVisible();

  // What was sent: the request, the section with the citation as it reads, the outline and the abstract.
  const { user } = prompts[0];
  expect(user).toContain("The author asks: Critique the methods.");
  expect(user).toContain("Zylberfeld, 2021");
  expect(user).toContain("Abstract, for context:\nWe measured drift at three sites.");
  expect(user).toMatch(/Outline of the manuscript, for context:\n- .*Introduction\n- .*Methods/u);
  expect(user).not.toContain("A secret reference title");
  expect(user).not.toContain("sets out the question");

  const found = threadOn(panel, "consistent across sites");
  await expect(found).toContainText("Claude (claude-opus-5-5)AI");
  await expect(found).toContainText("Say how consistency across sites was measured.");
  // A quote the model invented is attached to the start of its paragraph, with the quote in the comment.
  await expect(page.locator(".ProseMirror .comment-anchor")).toHaveText(["The", "consistent across sites"]);
  await expect(threadOn(panel, "a sentence that is not there")).toContainText("About “a sentence that is not there”:");

  const saved = JSON.parse(await readFile(`${workspace}/comments.json`, "utf8")) as { threads: { quote: string; ai: unknown; comments: { ai: unknown }[] }[] };
  const thread = saved.threads.find(({ quote }) => quote === "consistent across sites");
  expect(thread?.ai).toMatchObject({ model: "claude-opus-5-5", autoReply: true, context: "section" });
  expect(thread?.comments[0].ai).toMatchObject({ model: "claude-opus-5-5" });
  const usage = JSON.parse(await readFile(`${workspace}/ai-usage.json`, "utf8")) as { entries: { kind: string }[] };
  expect(usage.entries.map(({ kind }) => kind)).toEqual(["review"]);
});

test("proposes edits as AI suggestions linked to their comments", async ({ page, request }) => {
  await open(page, request);
  const panel = await reviewSection(page, "Tighten the wording.");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  expect(prompts[0].system).toContain("editOriginal");

  // Each edit shows in its comment and as an AI suggestion in the text; one quoting missing text is dropped.
  const sites = threadOn(panel, "consistent across sites");
  const effect = threadOn(panel, "showed, the effect was small.");
  await expect(sites.getByRole("group", { name: "Suggested edit" })).toContainText("consistent across sitesconsistent across all three sites");
  await expect(effect.getByRole("group", { name: "Suggested edit" })).toContainText("The effect was small, as");
  await expect(threadOn(panel, "The results").getByRole("group", { name: "Suggested edit" })).toHaveCount(0);
  await expect.poll(() => suggestionCount(page)).toBe(2);

  // The suggestions panel lists them as from a comment, and opens the comment.
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "AI suggestions" }).click();
  const suggestions = page.getByRole("dialog", { name: "AI suggestions" });
  const listed = suggestions.getByRole("listitem", { name: /^From a comment: Name the number of sites/u });
  await expect(listed).toBeVisible();
  await listed.getByRole("button", { name: "Open comment" }).click();
  await expect(panel).toBeVisible();
  await expect(sites).toHaveClass(/active/u);

  // Accepting in the comment rewrites the sentence and keeps its citation; the comment records it and
  // the thread is resolved.
  await effect.getByRole("button", { name: "Accept edit" }).click();
  await expect(editor).toContainText("The effect was small, as (Zylberfeld, 2021) showed.");
  await expect(editor.locator("[data-citation]")).toHaveCount(1);
  await expect(effect).toHaveCount(0);
  await panel.getByRole("button", { name: /^Resolved \(1\)$/u }).click();
  await expect(effect.getByRole("group", { name: "Suggested edit" })).toContainText("Accepted");
  await expect(effect.getByRole("button", { name: "Accept edit" })).toHaveCount(0);
  await panel.getByRole("button", { name: /^Open \(2\)$/u }).click();

  // Ignoring the in-text suggestion from its menu is recorded in its comment too.
  await editor.locator(".ai-suggestion").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ignore" }).click();
  await expect(sites.getByRole("group", { name: "Suggested edit" })).toContainText("Ignored");
  await expect.poll(() => suggestionCount(page)).toBe(0);

  // A reply can propose an edit too; it stays proposed across a reload.
  await sites.getByRole("textbox", { name: "Reply" }).fill("Rewrite it, please.");
  await sites.getByRole("textbox", { name: "Reply" }).press("ControlOrMeta+Enter");
  await expect(sites.getByRole("group", { name: "Suggested edit" }).last()).toContainText("consistent across sites (all three)");
  await expect.poll(() => suggestionCount(page)).toBe(1);
  await expect.poll(async () => {
    const saved = JSON.parse(await readFile(`${workspace}/comments.json`, "utf8")) as { threads: { comments: { edit?: { status: string } }[] }[] };
    return saved.threads.flatMap(({ comments }) => comments.flatMap(({ edit }) => edit ? [edit.status] : [])).sort();
  }).toEqual(["accepted", "ignored", "proposed"]);
  await page.reload();
  await expect.poll(() => suggestionCount(page)).toBe(1);
  await expect(editor.locator(".ai-suggestion")).toHaveText(["consistent across sites"]);
});

test("applies edits to section headings that quote the heading's marker or number", async ({ page, request }) => {
  await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  let panel = await reviewSection(page, "Retitle with the marker.");
  await threadOn(panel, "# 2 Methods").getByRole("button", { name: "Accept edit" }).click();
  await expect(editor.getByRole("heading", { level: 1 })).toHaveText(["1 Introduction", "2 Materials and methods"]);
  await expect(page.getByText("The text this edit changes is no longer there.")).toHaveCount(0);

  // A new number in the replacement is not text in the heading, so it is left out.
  await editor.getByText("consistent across sites").click();
  panel = await reviewSection(page, "Retitle with the number.");
  await threadOn(panel, "2 Materials and methods").getByRole("button", { name: "Accept edit" }).click();
  await expect(editor.getByRole("heading", { level: 1 })).toHaveText(["1 Introduction", "2 Methods and materials"]);
});

test("accepting or ignoring an edit leaves the page where it is", async ({ page, request }) => {
  const snapshot = manuscript();
  const filler = Array.from({ length: 30 }, (_, index) => ({ type: "paragraph", content: [text(`Filler paragraph ${index + 1}.`)] }));
  snapshot.document.content?.splice(2, 0, ...filler);
  await open(page, request, snapshot);
  const panel = await reviewSection(page, "Tighten the wording.");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  // The cursor is far from the edits, at the start of the manuscript; the edits are in view.
  await editor.press("ControlOrMeta+Home");
  await editor.getByText("showed, the effect was small.").scrollIntoViewIfNeeded();
  const scrolled = () => page.evaluate(() => {
    const positions: number[] = [];
    for (let element: Element | null = document.querySelector(".ProseMirror"); element; element = element.parentElement) positions.push(element.scrollTop);
    return positions;
  });
  const before = await scrolled();
  expect(Math.max(...before)).toBeGreaterThan(0);

  await threadOn(panel, "showed, the effect was small.").getByRole("button", { name: "Accept edit" }).click();
  await expect(editor).toContainText("The effect was small, as (Zylberfeld, 2021) showed.");
  await page.waitForTimeout(300);
  expect(await scrolled()).toEqual(before);
  await threadOn(panel, "consistent across sites").getByRole("button", { name: "Ignore" }).click();
  await expect(threadOn(panel, "consistent across sites").getByRole("group", { name: "Suggested edit" })).toContainText("Ignored");
  await page.waitForTimeout(300);
  expect(await scrolled()).toEqual(before);
});

test("scrolls a thread's passage into view when its card is clicked", async ({ page, request }) => {
  const snapshot = manuscript();
  const filler = Array.from({ length: 40 }, (_, index) => ({ type: "paragraph", content: [text(`Filler paragraph ${index + 1}.`)] }));
  snapshot.document.content?.push(...filler);
  await open(page, request, snapshot);
  const panel = await reviewSection(page, "Critique the methods.");
  const anchor = page.locator(".ProseMirror [data-comment-thread]", { hasText: "consistent across sites" });
  await page.getByRole("textbox", { name: "Manuscript" }).getByText("Filler paragraph 40.").scrollIntoViewIfNeeded();
  await expect(anchor).not.toBeInViewport();
  await threadOn(panel, "consistent across sites").getByText("Say how consistency across sites was measured.").click();
  await expect(anchor).toBeInViewport();
});

test("answers replies in AI threads with the passage as it is now, and stops on request", async ({ page, request }) => {
  await open(page, request);
  const panel = await reviewSection(page, "Critique the methods.");
  const thread = threadOn(panel, "consistent across sites");

  // Edit the section after the review: the reply sees the new sentence.
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.getByText("showed, the effect was small.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" All sites used one protocol.");

  await thread.getByRole("textbox", { name: "Reply" }).fill("Is it clearer now?");
  await thread.getByRole("textbox", { name: "Reply" }).press("ControlOrMeta+Enter");
  await expect(thread).toContainText("Passage: consistent across sites. Saw the protocol sentence: yes.");
  const sent = prompts[prompts.length - 1].user;
  expect(sent).toContain("You: Say how consistency across sites was measured.");
  expect(sent).toContain("Rafael Silva: Is it clearer now?");
  expect(sent).toContain("Its section now reads:");
  expect(sent).not.toContain("sets out the question");

  // With automatic answers off, a reply gets none until the user asks.
  const automatic = thread.getByRole("checkbox", { name: "AI answers replies" });
  await automatic.click();
  await expect(automatic).not.toBeChecked();
  const before = prompts.length;
  await thread.getByRole("textbox", { name: "Reply" }).fill("Thanks.");
  await thread.getByRole("textbox", { name: "Reply" }).press("ControlOrMeta+Enter");
  await expect(thread).toContainText("Thanks.");
  await page.waitForTimeout(500);
  expect(prompts.length).toBe(before);

  // Ask AI, seeing the whole manuscript.
  await thread.getByRole("combobox", { name: "What the AI sees when it replies" }).selectOption("manuscript");
  await thread.getByRole("button", { name: "Ask AI" }).click();
  await expect(thread.getByText("Saw the protocol sentence: yes.")).toHaveCount(2);
  expect(prompts[prompts.length - 1].user).toContain("The whole manuscript now reads:");
  expect(prompts[prompts.length - 1].user).toContain("sets out the question");

  // A slow reply can be stopped; nothing is added.
  await automatic.click();
  await expect(automatic).toBeChecked();
  await thread.getByRole("textbox", { name: "Reply" }).fill("SLOW please");
  await thread.getByRole("textbox", { name: "Reply" }).press("ControlOrMeta+Enter");
  const status = thread.getByRole("status");
  await expect(status).toHaveText(/Claude is replying…/u);
  await status.getByRole("button", { name: "Stop" }).click();
  await expect(status).toBeHidden();
  await expect(page.getByText("AI reply stopped.")).toBeVisible();
  await page.waitForTimeout(4500);
  await expect(thread.getByText("Saw the protocol sentence")).toHaveCount(2);

  const usage = JSON.parse(await readFile(`${workspace}/ai-usage.json`, "utf8")) as { entries: { kind: string }[] };
  // The stopped reply was still answered, and its tokens are logged.
  expect(usage.entries.map(({ kind }) => kind)).toEqual(["review", "reply", "reply", "reply"]);
});
