import { readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { type ManuscriptSnapshot, newManuscript } from "../shared/manuscript.ts";

/**
 * Replies in AI comment threads, such as one the AI chat started. A fake model behind the Anthropic API
 * repeats the passage it was sent, and says whether it saw a sentence added after the thread began.
 */
const key = "sk-ant-review-test-0001";
let fake: Server;
let base = "";
const prompts: { system: string; user: string }[] = [];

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
    const answer = replyAnswer(user);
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
    { type: "paragraph", content: [text("The results were "),
      { type: "text", text: "consistent across sites", marks: [{ type: "comment", attrs: { threadId: "thread-ai-0001" } }] }, text(".")] },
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

/** An AI thread on "consistent across sites", as the chat's add_comment or Add as comment leaves one; then the Comments panel. */
async function aiThread(page: Page, request: APIRequestContext) {
  const { connections } = await (await request.get("/api/ai/connections")).json() as { connections: { id: string }[] };
  expect((await request.post("/api/comments", { data: { action: "create", threadId: "thread-ai-0001", commentId: "comment-ai-0001",
    quote: "consistent across sites", author: "Claude (claude-opus-5-5)", body: "Say how consistency across sites was measured.",
    ai: { connectionId: connections[0].id, model: "claude-opus-5-5", autoReply: true, context: "section" } } })).ok()).toBe(true);
  await page.reload();
  await page.getByRole("menuitem", { name: "View", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Comments" }).click();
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

test("answers replies in AI threads with the passage as it is now, and stops on request", async ({ page, request }) => {
  await open(page, request);
  const panel = await aiThread(page, request);
  const thread = threadOn(panel, "consistent across sites");

  // Edit the section after the thread began: the reply sees the new sentence.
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

  // @ai asks anyway, here seeing the whole manuscript. Threads have no Ask AI button: mentioning it is the way.
  await expect(thread.getByRole("button", { name: "Ask AI" })).toHaveCount(0);
  await thread.getByRole("combobox", { name: "What the AI sees when it replies" }).selectOption("manuscript");
  await thread.getByRole("textbox", { name: "Reply" }).fill("@ai and now?");
  await thread.getByRole("textbox", { name: "Reply" }).press("ControlOrMeta+Enter");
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
  expect(usage.entries.map(({ kind }) => kind)).toEqual(["reply", "reply", "reply"]);
});

test("a reply can propose an edit, which shows in the thread and in the text", async ({ page, request }) => {
  await open(page, request);
  const panel = await aiThread(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  const thread = threadOn(panel, "consistent across sites");
  await thread.getByRole("textbox", { name: "Reply" }).fill("Rewrite it, please.");
  await thread.getByRole("textbox", { name: "Reply" }).press("ControlOrMeta+Enter");
  await expect(thread.getByRole("group", { name: "Suggested edit" })).toContainText("consistent across sites (all three)");
  await expect.poll(() => suggestionCount(page)).toBe(1);
  await thread.getByRole("button", { name: "Accept edit" }).click();
  await expect(editor).toContainText("The results were consistent across sites (all three).");
  await expect.poll(() => suggestionCount(page)).toBe(0);
});

/** Selects `phrase` in the manuscript. */
async function selectText(page: Page, phrase: string) {
  await page.evaluate((wanted) => {
    const editor = (document.querySelector(".ProseMirror") as HTMLElement & { editor: { state: { doc: { descendants: (visit: (node: { isText: boolean; text?: string }, pos: number) => void) => void } }; commands: { setTextSelection: (range: { from: number; to: number }) => void; focus: () => void } } }).editor;
    let from = -1;
    editor.state.doc.descendants((node, pos) => {
      if (from < 0 && node.isText && node.text?.includes(wanted)) from = pos + node.text.indexOf(wanted);
    });
    editor.commands.focus();
    editor.commands.setTextSelection({ from, to: from + wanted.length });
  }, phrase);
}

test("@ai in a comment asks the AI to answer in the thread, with an edit to accept", async ({ page, request }) => {
  await open(page, request);
  await selectText(page, "the effect was small");
  await page.keyboard.press("ControlOrMeta+Alt+m");
  const card = page.getByRole("region", { name: "New comment" });
  const box = card.getByRole("textbox", { name: "Comment" });
  await expect(box).toHaveAttribute("placeholder", /Type @ai to ask the AI/u);

  // Typing "@" offers the AI; Tab completes it, and the box says what will happen.
  await box.pressSequentially("@");
  const offer = card.getByRole("button", { name: /Ask the AI about this passage/u });
  await expect(offer).toBeVisible();
  await box.press("Tab");
  await expect(box).toHaveValue("@ai ");
  await expect(offer).toBeHidden();
  await box.pressSequentially("suggest a clearer version. Rewrite it, please.");
  await expect(card.getByRole("status")).toContainText("The AI will answer in this thread");
  await card.getByRole("button", { name: "Comment and ask AI" }).click();

  const thread = page.getByRole("region", { name: 'Comment thread on "the effect was small"' });
  await expect(thread).toContainText("Here is a tighter version.");
  // The mention shows as one, and the AI read the request as the latest message, about this passage.
  await expect(thread.locator(".comment-mention-chip")).toHaveText("@AI");
  await expect(thread.locator(".comment-entry").first().locator("p")).toHaveText("@AI suggest a clearer version. Rewrite it, please.");
  const asked = prompts[prompts.length - 1];
  expect(asked.user).toContain("The thread is about this passage: “the effect was small”.");
  expect(asked.user).toContain("Rafael Silva: @ai suggest a clearer version. Rewrite it, please.");
  expect(asked.system).toContain("@ai");

  // A comment without the mention gets no answer; a reply with it does.
  const before = prompts.length;
  await thread.click();
  const reply = thread.getByRole("textbox", { name: "Reply" });
  await reply.fill("Looks good.");
  await reply.press("ControlOrMeta+Enter");
  await expect(thread).toContainText("Looks good.");
  await page.waitForTimeout(500);
  expect(prompts.length).toBe(before);
  await reply.fill("@ai is it clearer now?");
  await expect(thread.getByRole("button", { name: "Reply and ask AI" })).toBeVisible();
  await reply.press("ControlOrMeta+Enter");
  await expect.poll(() => prompts.length).toBe(before + 1);
  await expect(thread.locator(".comment-entry")).toHaveCount(5);

  // Accepting the AI's edit changes the text, and resolves the thread.
  await thread.getByRole("button", { name: "Accept edit" }).click();
  await expect(page.getByRole("textbox", { name: "Manuscript" })).toContainText("the effect was small (all three)");
});
