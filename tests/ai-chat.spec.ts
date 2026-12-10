import { readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { type ManuscriptSnapshot, newManuscript } from "../shared/manuscript.ts";

/**
 * A fake model behind the Anthropic API for the AI chat. Asked to tighten the methods, it proposes three
 * edits: one in plain text, one that moves a citation, and one quoting text that is not there.
 */
const key = "sk-ant-chat-test-0001";
let fake: Server;
let base = "";
type Request = { system: string; cached: boolean; messages: { role: string; content: string }[] };
/** The author's words in a message, after the manuscript or changes. */
const words = (content: string) => content.replace(/^<(manuscript|changes)>[\s\S]*?<\/\1>\n\n/u, "");
const requests: Request[] = [];

function answer({ messages }: Request) {
  const latest = words(messages[messages.length - 1].content);
  if (latest.startsWith("Tighten the methods.")) {
    const label = /As (\(.*?\)) showed, the effect was small\./u.exec(messages[0].content)?.[1] ?? "(missing)";
    return { reply: "Two changes make the methods tighter.", edits: [
      { original: "The results were consistent across sites.", replacement: "Results were consistent across all three sites.", reason: "Names the sites." },
      { original: `As ${label} showed, the effect was small.`, replacement: `The effect was small, as ${label} showed.`, reason: "Leads with the finding." },
      { original: "text that is not in the manuscript", replacement: "anything", reason: "Invented." },
    ] };
  }
  if (latest.startsWith("Retitle the methods.")) {
    return { reply: "A fuller title.", edits: [{ original: "# 2 Methods", replacement: "# 2 Materials and methods", reason: "Fuller." }] };
  }
  return { reply: `You said: ${latest.split("\n")[0]}`, edits: [] };
}

test.beforeAll(async () => {
  fake = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    const json = (status: number, value: unknown) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (new URL(request.url ?? "/", "http://fake").pathname !== "/anthropic/v1/messages") return json(404, { error: "No route" });
    if (request.headers["x-api-key"] !== key && request.headers.authorization !== `Bearer ${key}`) return json(401, { type: "error", error: { type: "authentication_error", message: "bad key" } });
    type Block = { text: string; cache_control?: unknown };
    const blocks: Block[] = Array.isArray(body.system) ? body.system : [{ text: body.system }];
    const messages = (body.messages as { role: string; content: string | Block[] }[]).map(({ role, content }) => ({ role,
      content: typeof content === "string" ? content : content.map(({ text }) => text).join(""), cached: typeof content !== "string" && content.some(({ cache_control }) => cache_control) }));
    const seen: Request = { system: blocks.map(({ text }) => text).join(""), cached: blocks.some(({ cache_control }) => cache_control) && Boolean(messages.at(-1)?.cached),
      messages: messages.map(({ role, content }) => ({ role, content })) };
    // A message asking to be slow answers late, so a test can stop it.
    if (words(seen.messages.at(-1)?.content ?? "").startsWith("SLOW")) await new Promise((done) => setTimeout(done, 4000));
    requests.push(seen);
    return json(200, { id: "msg_1", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "text", text: JSON.stringify(answer(seen)) }], usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 800 } });
  });
  await new Promise<void>((done) => fake.listen(0, "127.0.0.1", done));
  const address = fake.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});
test.afterAll(() => new Promise<void>((done) => fake.close(() => done())));

const text = (value: string, threadId?: string) => ({ type: "text", text: value, ...(threadId && { marks: [{ type: "comment", attrs: { threadId } }] }) });
const workspace = resolve(".scidoc/test-workspace");

function manuscript(): ManuscriptSnapshot {
  const snapshot = newManuscript();
  snapshot.metadata.title = "Drift across sites";
  snapshot.metadata.abstract = "We measured drift at three sites.";
  snapshot.references = [{ id: "zylberfeld2021", type: "article-journal", title: "A secret reference title",
    author: [{ given: "Ilse", family: "Zylberfeld" }], issued: { "date-parts": [[2021]] } }];
  snapshot.document = { type: "doc", content: [
    { type: "heading", attrs: { id: "sec-intro", level: 1 }, content: [text("Introduction")] },
    { type: "paragraph", content: [text("An introduction that "), text("sets out the question", "thread-resolved"), text(".")] },
    { type: "heading", attrs: { id: "sec-methods", level: 1 }, content: [text("Methods")] },
    { type: "paragraph", content: [text("The results were "), text("consistent across sites", "thread-open01"), text(".")] },
    { type: "paragraph", content: [text("As "), { type: "citation", attrs: { items: [{ referenceId: "zylberfeld2021" }] } }, text(" showed, the effect was small.")] },
    { type: "heading", attrs: { id: "sec-discussion", level: 1 }, content: [text("Discussion")] },
    { type: "paragraph", content: [text(`${"Drift was measured with the same instruments at every site, so differences between sites reflect the sites. ".repeat(6)}`.trim())] },
  ] };
  return snapshot;
}

async function removeConnections(request: APIRequestContext) {
  const { connections } = await (await request.get("/api/ai/connections")).json() as { connections: { id: string }[] };
  for (const { id } of connections) await request.delete(`/api/ai/connections/${id}`);
}

async function open(page: Page, request: APIRequestContext) {
  expect((await request.post("/api/ai/connections", { data: {
    name: "Claude", provider: "anthropic", baseUrl: `${base}/anthropic`, model: "claude-opus-5-5", apiKey: key } })).ok()).toBe(true);
  const current = await request.get("/api/manuscript");
  expect((await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: manuscript() })).ok()).toBe(true);
  for (const [threadId, quote, body] of [["thread-open01", "consistent across sites", "How many sites?"], ["thread-resolved", "sets out the question", "Settled point."]]) {
    expect((await request.post("/api/comments", { data: { action: "create", threadId, commentId: `${threadId}-c`, quote, author: "Mira Chen", body } })).ok()).toBe(true);
  }
  expect((await request.post("/api/comments", { data: { action: "resolve", threadId: "thread-resolved" } })).ok()).toBe(true);
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.addInitScript(() => localStorage.setItem("scidoc-view", JSON.stringify({ proofing: false })));
  await page.goto("/");
  await page.getByRole("textbox", { name: "Manuscript" }).getByText("showed, the effect").click();
  await page.keyboard.press("ControlOrMeta+Alt+j");
  const panel = page.getByRole("dialog", { name: "Chat with AI" });
  await expect(panel).toBeVisible();
  return panel;
}

async function say(panel: ReturnType<Page["getByRole"]>, message: string) {
  await panel.getByRole("textbox", { name: "Message" }).fill(message);
  await panel.getByRole("textbox", { name: "Message" }).press("Enter");
}

const suggestionCount = (page: Page) => page.locator(".ProseMirror [data-ai-suggestion]")
  .evaluateAll((pieces) => new Set(pieces.map((piece) => piece.getAttribute("data-ai-suggestion"))).size);

test.beforeEach(async ({ request }) => {
  await removeConnections(request);
  await rm(`${workspace}/comments.json`, { force: true });
  await rm(`${workspace}/ai-usage.json`, { force: true });
  requests.length = 0;
});
test.afterEach(async ({ request }) => {
  await removeConnections(request);
  await rm(`${workspace}/comments.json`, { force: true });
  await rm(`${workspace}/ai-usage.json`, { force: true });
  const response = await request.get("/api/manuscript");
  await request.put("/api/manuscript", { headers: { "If-Match": response.headers().etag }, data: newManuscript() });
});

test("chats about the manuscript with its open comments, and applies the edits an answer proposes", async ({ page, request }) => {
  const panel = await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await expect(panel.getByText(/^About [\d,]+ tokens to send, about \$/u)).toBeVisible();
  await say(panel, "Tighten the methods.");

  // The first message carried the whole manuscript as read, with paragraph ids, the title and abstract, and only
  // the open thread; the instructions hold no text, and the conversation is marked for caching.
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toContainText("Two changes make the methods tighter.");
  const [first] = requests;
  expect(first.cached).toBe(true);
  expect(first.system).not.toContain("Drift across sites");
  expect(first.messages).toHaveLength(1);
  const opening = first.messages[0].content;
  expect(opening).toMatch(/^<manuscript>\nTitle: Drift across sites\nAbstract: We measured drift at three sites\./u);
  expect(opening).toContain("[p1] # 1 Introduction");
  expect(opening).toContain("[p5] As (Zylberfeld, 2021) showed, the effect was small.");
  expect(opening).toContain("How many sites?");
  expect(opening).not.toContain("Settled point.");
  expect(opening).not.toContain("secret reference title");
  expect(opening).toMatch(/<\/manuscript>\n\nTighten the methods\.$/u);

  // Two edits become suggestions; the one quoting missing text is left out and counted.
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  const edits = answer.getByRole("listitem", { name: /^Suggested edit/u });
  await expect(edits).toHaveCount(2);
  await expect(answer).toContainText("1 more suggested edit was left out");
  await expect.poll(() => suggestionCount(page)).toBe(2);
  await expect(answer).toContainText("Claude, claude-opus-5-5");
  // Anthropic counts cached tokens apart; SciDoc adds them to the input.
  await expect(answer).toContainText("Used 1,900 tokens");

  // Accepting in the chat edits the text and keeps the citation linked.
  await edits.nth(1).getByRole("button", { name: "Accept" }).click();
  await expect(editor).toContainText("The effect was small, as (Zylberfeld, 2021) showed.");
  await expect(editor.locator("[data-citation]")).toHaveCount(1);
  await expect(edits.nth(1)).toContainText("Accepted");
  // Ignoring in the text updates the chat too.
  await editor.locator(".ai-suggestion").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ignore" }).click();
  await expect(edits.nth(0)).toContainText("Ignored");
  await expect.poll(() => suggestionCount(page)).toBe(0);

  // The next message carries the conversation, with what became of each edit, and the selection.
  await editor.getByText("An introduction that").click({ clickCount: 3 });
  await say(panel, "What changed?");
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: What changed?");
  // It repeats the earlier turns exactly, for the cache, and sends only the changed paragraph and what became of
  // each edit.
  const second = requests[1];
  expect(second.system).toBe(first.system);
  expect(second.messages.map(({ role }) => role)).toEqual(["user", "assistant", "user"]);
  expect(second.messages[0]).toEqual(first.messages[0]);
  expect(second.messages[1].content).toContain("Two changes make the methods tighter.");
  expect(second.messages[1].content).toContain("1 more could not be placed");
  const changes = second.messages[2].content;
  expect(changes).toMatch(/^<changes>\nSince your last reply:\n- \[p5\] now reads: The effect was small, as \(Zylberfeld, 2021\) showed\.\n/u);
  expect(changes).toContain("- Your answer 1, edit 1: ignored.");
  expect(changes).toContain("- Your answer 1, edit 2: accepted.");
  expect(changes).not.toContain("Drift was measured");
  expect(changes).toContain("What changed?\n\n(The author has selected this text: “An introduction that sets out the question.”.)");

  // A third message with nothing new says so.
  await say(panel, "Anything else?");
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: Anything else?");
  expect(requests[2].messages.slice(0, 3)).toEqual(second.messages);
  expect(requests[2].messages[4].content).toMatch(/^<changes>\nNothing in the text changed since your last reply\.\n<\/changes>/u);

  // Usage is recorded as chat.
  const log = JSON.parse(await readFile(`${workspace}/ai-usage.json`, "utf8")) as { entries: { kind: string }[] };
  expect(log.entries.map(({ kind }) => kind)).toEqual(["chat", "chat", "chat"]);

  // An answer can become a comment on the selected text.
  await panel.getByRole("listitem", { name: "AI answer" }).last().getByRole("button", { name: "Add as comment" }).click();
  await expect.poll(async () => {
    const saved = JSON.parse(await readFile(`${workspace}/comments.json`, "utf8")) as { threads: { comments: { body: string }[] }[] };
    return saved.threads.some(({ comments }) => comments[0].body === "You said: Anything else?");
  }).toBe(true);

  // Clear chat starts over.
  await panel.getByRole("button", { name: "Clear chat" }).click();
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toHaveCount(0);
});

test("accepts all of an answer's edits at once, marks edits whose text changed, and clears the rest", async ({ page, request }) => {
  const panel = await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await say(panel, "Tighten the methods.");
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  await expect(answer.getByRole("button", { name: "Accept all 2" })).toBeVisible();
  await answer.getByRole("button", { name: "Accept all 2" }).click();
  await expect(editor).toContainText("Results were consistent across all three sites.");
  await expect(editor).toContainText("The effect was small, as (Zylberfeld, 2021) showed.");
  // One undo reverts both.
  await editor.press("ControlOrMeta+z");
  await expect(editor).toContainText("The results were consistent across sites.");
  await expect(editor).toContainText("As (Zylberfeld, 2021) showed, the effect was small.");

  // Asked again, then the text changes under one edit: its card says so.
  await say(panel, "Tighten the methods.");
  const latest = panel.getByRole("listitem", { name: "AI answer" }).last();
  await expect.poll(() => suggestionCount(page)).toBe(2);
  await editor.getByText("The results were").dblclick({ position: { x: 40, y: 8 } });
  await expect.poll(() => page.evaluate(() => getSelection()?.toString().trim())).toBe("results");
  await page.keyboard.type("findings");
  await expect(latest.getByRole("listitem", { name: /^Suggested edit/u }).first()).toContainText("No longer fits the text");
  await panel.getByRole("button", { name: "Clear chat" }).click();
  await expect.poll(() => suggestionCount(page)).toBe(0);
});

test("chats about one section, edits a heading, and stops on request", async ({ page, request }) => {
  const panel = await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await panel.getByRole("button", { name: "This section" }).click();
  await say(panel, "Retitle the methods.");
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toContainText("A fuller title.");
  const opening = requests[0].messages[0].content;
  expect(opening).toContain("The text of the section “Methods”");
  expect(opening).not.toContain("An introduction that");
  expect(opening).toContain("Outline of the manuscript:\n- 1 Introduction\n- 2 Methods\n- 3 Discussion");
  await panel.getByRole("listitem", { name: /^Suggested edit/u }).getByRole("button", { name: "Accept" }).click();
  await expect(editor.getByRole("heading", { level: 1 })).toHaveText(["1 Introduction", "2 Materials and methods", "3 Discussion"]);
  // A new title is a change in the same section; switching to the whole manuscript sends everything.
  await say(panel, "And now?");
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: And now?");
  expect(requests[1].messages[2].content).toContain("- [p1] now reads: # 2 Materials and methods");
  await panel.getByRole("button", { name: "Whole manuscript" }).click();
  await say(panel, "And the rest?");
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: And the rest?");
  expect(requests[2].messages[4].content).toMatch(/^<manuscript>/u);
  expect(requests[2].messages[4].content).toContain("An introduction that");

  // Stopping keeps the question in the box, to send again.
  await say(panel, "SLOW please");
  await expect(panel.getByRole("status")).toContainText("Claude is answering…");
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(panel.getByRole("status")).toHaveCount(0);
  await expect(panel.getByRole("textbox", { name: "Message" })).toHaveValue("SLOW please");
  await expect(panel.getByRole("listitem", { name: "Your message" })).toHaveCount(3);
});

test("asks for a connection when there is none", async ({ page, request }) => {
  const current = await request.get("/api/manuscript");
  expect((await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: manuscript() })).ok()).toBe(true);
  await page.goto("/");
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Chat with AI" }).click();
  const panel = page.getByRole("dialog", { name: "Chat with AI" });
  await expect(panel.getByRole("button", { name: "Add an AI connection" })).toBeVisible();
  await say(panel, "Hello?");
  await expect(panel.getByRole("alert")).toContainText("Add an AI connection first.");
  await expect(page.getByRole("dialog", { name: "AI connections" })).toBeVisible();
});
