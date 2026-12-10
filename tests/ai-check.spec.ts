import { rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { type ManuscriptSnapshot, newManuscript } from "../shared/manuscript.ts";

/**
 * A fake model behind the Anthropic and Ollama APIs. It suggests what a real model might, including
 * suggestions SciDoc must drop: one that loses a citation and one quoting text that is not there.
 */
const key = "sk-ant-check-test-0001";
let fake: Server;
let base = "";
const prompts: { path: string; system: string; user: string; headers: Record<string, unknown> }[] = [];

type Paragraph = { id: string; text: string };
function suggest(paragraphs: Paragraph[]) {
  const suggestions = [];
  for (const { id, text } of paragraphs) {
    if (text === "Methods of the trial") {
      suggestions.push({ paragraph: id, original: "Methods of the trial", replacement: "Trial methods", category: "clarity", explanation: "A shorter heading." });
    }
    if (text.includes("results was")) {
      suggestions.push({ paragraph: id, original: "results was", replacement: "results were", category: "grammar", explanation: "The verb agrees with “results”." });
    }
    if (text.includes("the the effect")) {
      suggestions.push({ paragraph: id, original: "[[1]] showed the the effect", replacement: "[[1]] showed the effect", category: "grammar", explanation: "Repeated word." });
      suggestions.push({ paragraph: id, original: "As [[1]] showed", replacement: "As shown", category: "clarity", explanation: "Drops the citation." });
      suggestions.push({ paragraph: id, original: "not in the paragraph", replacement: "x", category: "grammar", explanation: "Invented." });
    }
  }
  return { suggestions };
}

test.beforeAll(async () => {
  fake = createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://fake").pathname;
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    const json = (status: number, value: unknown) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    const answer = (user: string) => JSON.stringify(suggest((JSON.parse(user.slice(user.indexOf("{"))) as { paragraphs: Paragraph[] }).paragraphs));
    if (path === "/anthropic/v1/messages") {
      // A part containing "SLOW" answers late, so a test can stop the check meanwhile.
      if (JSON.stringify(body).includes("SLOW")) await new Promise((done) => setTimeout(done, 4000));
      if (request.headers.authorization !== `Bearer ${key}` && request.headers["x-api-key"] !== key) return json(401, { type: "error", error: { type: "authentication_error", message: "bad key" } });
      const user = body.messages[0].content as string;
      prompts.push({ path, system: body.system, user, headers: request.headers });
      return json(200, { id: "msg_1", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn", stop_sequence: null,
        content: [{ type: "text", text: answer(user) }], usage: { input_tokens: 10, output_tokens: 10 } });
    }
    if (path === "/ollama/api/chat") {
      const user = body.messages[1].content as string;
      prompts.push({ path, system: body.messages[0].content, user, headers: request.headers });
      return json(200, { model: body.model, done: true, message: { role: "assistant", content: answer(user) }, prompt_eval_count: 30, eval_count: 5 });
    }
    return json(404, { error: `No route ${path}` });
  });
  await new Promise<void>((done) => fake.listen(0, "127.0.0.1", done));
  const address = fake.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});
test.afterAll(() => new Promise<void>((done) => fake.close(() => done())));

const text = (value: string) => ({ type: "text", text: value });

/**
 * Twelve long paragraphs with nothing to correct, so a manuscript check needs two parts: the second
 * holds the last two paragraphs, which can be made slow.
 */
const filler = (slow = false) => Array.from({ length: 12 }, (_, index) => ({ type: "paragraph", content: [text(
  `${slow && index >= 10 ? "SLOW " : ""}Paragraph ${index + 1} describes the cohort in plain and correct prose. `.repeat(14))] }));

function manuscript(extra: object[] = []): ManuscriptSnapshot {
  const snapshot = newManuscript();
  snapshot.references = [{ id: "zylberfeld2021", type: "article-journal", title: "A secret reference title",
    author: [{ given: "Ilse", family: "Zylberfeld" }], issued: { "date-parts": [[2021]] } }];
  snapshot.document = { type: "doc", content: [
    { type: "heading", attrs: { id: "sec-intro", level: 1 }, content: [text("Introduction")] },
    { type: "paragraph", content: [text("An introduction where the results was never checked.")] },
    { type: "heading", attrs: { id: "sec-methods", level: 1 }, content: [text("Methods")] },
    { type: "paragraph", content: [text("The results was consistent across sites.")] },
    { type: "paragraph", content: [text("As "), { type: "citation", attrs: { items: [{ referenceId: "zylberfeld2021" }] } }, text(" showed the the effect was small.")] },
    ...(extra.length ? [{ type: "heading", attrs: { id: "sec-discussion", level: 1 }, content: [text("Discussion")] }, ...extra] : []),
  ] };
  return snapshot;
}

async function connections(request: APIRequestContext) {
  const { connections: saved } = await (await request.get("/api/ai/connections")).json() as { connections: { id: string }[] };
  for (const { id } of saved) await request.delete(`/api/ai/connections/${id}`);
}

async function open(page: Page, request: APIRequestContext, snapshot = manuscript()) {
  const current = await request.get("/api/manuscript");
  const saved = await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot });
  expect(saved.ok(), await saved.text()).toBe(true);
  // Spelling and grammar underlines would split the purple ones; tests/proofing.spec.ts covers them.
  await page.addInitScript(() => localStorage.setItem("scidoc-view", JSON.stringify({ proofing: false })));
  await page.goto("/");
  // Put the cursor in the Methods section.
  await page.getByRole("textbox", { name: "Manuscript" }).getByText("consistent across sites").click();
}

async function checkWithAI(page: Page) {
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "Check with AI", exact: true }).click();
}

/** The test workspace's AI request log (see playwright.config.ts). */
const usageLog = resolve(".scidoc/test-workspace/ai-usage.json");

test.beforeEach(async ({ request }) => {
  await connections(request);
  await rm(usageLog, { force: true });
  prompts.length = 0;
});
test.afterEach(async ({ request }) => {
  await connections(request);
  await rm(usageLog, { force: true });
  const response = await request.get("/api/manuscript");
  await request.put("/api/manuscript", { headers: { "If-Match": response.headers().etag }, data: newManuscript() });
});

const suggestions = (page: Page) => page.locator(".ProseMirror .ai-suggestion");
/** The suggestions' texts; one around a citation is drawn in pieces, joined here with "…". */
const suggestionTexts = (page: Page) => suggestions(page).evaluateAll((spans) => {
  const texts = new Map<string, string[]>();
  for (const span of spans) {
    const id = span.getAttribute("data-ai-suggestion") ?? "";
    texts.set(id, [...(texts.get(id) ?? []), span.textContent ?? ""]);
  }
  return [...texts.values()].map((pieces) => pieces.join("…"));
});

test("checks the current section with the default connection, and accepts or ignores each suggestion", async ({ page, request }) => {
  expect((await request.post("/api/ai/connections", { data: { name: "Claude", provider: "anthropic", baseUrl: `${base}/anthropic`,
    model: "claude-opus-5-5", apiKey: key } })).ok()).toBe(true);
  await open(page, request);
  await checkWithAI(page);

  await expect(page.getByRole("status").filter({ hasText: /^Claude, claude-opus-5-5 on this computer suggested 2 changes in “Methods”\./u })).toBeVisible();
  // 10 tokens in and 10 out at Anthropic's list price for the model: $4 and $20 per million.
  await expect(page.getByRole("status").filter({ hasText: /^(Claude|Local Llama), /u })).toContainText("Used 20 tokens, about $0.0002.");
  // Only the Methods section was sent, with the citation as a numbered placeholder and no reference details.
  expect(prompts).toHaveLength(1);
  expect(prompts[0].user).toContain("The results was consistent across sites.");
  expect(prompts[0].user).toContain("As [[1]] showed the the effect was small.");
  expect(prompts[0].user).not.toContain("never checked");
  expect(prompts[0].user).not.toContain("secret reference title");
  expect(prompts[0].system).toContain("English (United States)");
  // Server-side fallbacks are only requested from Anthropic's own API.
  expect(prompts[0].headers["anthropic-beta"] ?? "").not.toContain("server-side-fallback");

  // The suggestion that dropped the citation and the invented quote were left out.
  await expect.poll(() => suggestionTexts(page)).toEqual(["results was", "(Zylberfeld, 2021)… showed the the effect"]);

  await suggestions(page).first().click({ button: "right" });
  const menu = page.getByRole("menu", { name: "AI suggestion: The verb agrees with “results”." });
  await expect(menu).toContainText("Suggested by Claude, claude-opus-5-5");
  // A fixed width, so a long explanation or replacement wraps instead of stretching the menu.
  expect((await menu.boundingBox())?.width).toBe(416);
  await menu.getByRole("menuitem", { name: "Change to “results were”" }).click();
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await expect(editor).toContainText("The results were consistent across sites.");
  await expect.poll(() => suggestionTexts(page)).toEqual(["(Zylberfeld, 2021)… showed the the effect"]);

  // Accepting around a citation keeps the citation.
  await suggestions(page).last().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Change to “… showed the effect”" }).click();
  await expect(editor).toContainText("As (Zylberfeld, 2021) showed the effect was small.");
  await expect(suggestions(page)).toHaveCount(0);

  // Editing a suggestion's text removes it; Ignore removes it without a change.
  await editor.getByText("never checked").click();
  await checkWithAI(page);
  await expect(page.getByRole("status").filter({ hasText: "suggested 1 change in “Introduction”" })).toBeVisible();
  await expect.poll(() => suggestionTexts(page)).toEqual(["results was"]);
  await suggestions(page).click();
  await page.keyboard.type("x");
  await expect(suggestions(page)).toHaveCount(0);
  await page.keyboard.press("Backspace");
  // Ctrl+Alt+K checks the section from the keyboard.
  await page.keyboard.press("ControlOrMeta+Alt+KeyK");
  await expect.poll(() => suggestionTexts(page)).toEqual(["results was"]);
  await suggestions(page).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ignore" }).click();
  await expect(suggestions(page)).toHaveCount(0);
  await expect(editor).toContainText("the results was never checked");

  // Each check is logged with the document: three checks, priced when they were made.
  const usage = await (await request.get("/api/ai/usage")).json();
  expect(usage.total).toEqual({ requests: 3, inputTokens: 30, outputTokens: 30, cost: expect.closeTo(0.00072, 10), unpriced: 0 });
  expect(usage.models).toEqual([expect.objectContaining({ provider: "anthropic", model: "claude-opus-5-5", requests: 3 })]);
  expect(usage.entries[0]).toEqual(expect.objectContaining({ kind: "check", connection: "Claude", priceSource: "list", ok: true }));
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "AI usage in this document…" }).click();
  const dialog = page.getByRole("dialog", { name: "AI usage in this document" });
  await expect(dialog.getByRole("definition").first()).toHaveText("$0.0007");
  await expect(dialog.getByRole("row", { name: /^Anthropic 3 30 30 \$0\.0007$/u })).toBeVisible();
  await expect(dialog.getByRole("row", { name: /^claude-opus-5-5 3 30 30 \$0\.0007$/u })).toBeVisible();
  await expect(dialog.getByRole("list", { name: "Recent requests" }).getByRole("listitem")).toHaveCount(3);

  // The log travels in the project file.
  const archive = await request.post("/api/project?save=1");
  expect(archive.ok(), await archive.text()).toBe(true);
  expect(JSON.parse(strFromU8(unzipSync(await archive.body())["workspace/ai-usage.json"])).entries).toHaveLength(3);
});

test("applies a suggestion that changes a section heading", async ({ page, request }) => {
  expect((await request.post("/api/ai/connections", { data: { name: "Claude", provider: "anthropic", baseUrl: `${base}/anthropic`,
    model: "claude-opus-5-5", apiKey: key } })).ok()).toBe(true);
  const snapshot = manuscript();
  const content = snapshot.document.content as { attrs?: { id?: string }; content?: object[] }[];
  const methods = content.find(({ attrs }) => attrs?.id === "sec-methods");
  if (methods) methods.content = [text("Methods of the trial")];
  await open(page, request, snapshot);
  await checkWithAI(page);
  await expect.poll(() => suggestionTexts(page)).toContain("Methods of the trial");
  await suggestions(page).filter({ hasText: "Methods of the trial" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Change to “Trial methods”" }).click();
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await expect(editor.getByRole("heading", { level: 1 })).toHaveText(["1 Introduction", "2 Trial methods"]);
});

test("checks a selection with a local Ollama model, and asks for a connection when there is none", async ({ page, request }) => {
  await open(page, request);
  await checkWithAI(page);
  await expect(page.getByRole("status").filter({ hasText: "Add an AI connection first." })).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "AI connections" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();

  expect((await request.post("/api/ai/connections", { data: { name: "Local Llama", provider: "ollama", baseUrl: `${base}/ollama`,
    model: "llama-test" } })).ok()).toBe(true);
  // Select part of the first Methods paragraph and check it from the right-click menu.
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.getByText("consistent across sites").dblclick();
  await editor.getByText("consistent across sites").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Check with AI" }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Local Llama, llama-test on this computer suggested 1 change in the selection\./u })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /^(Claude|Local Llama), /u })).toContainText("Used 35 tokens, free on this computer.");
  expect(prompts.map(({ path }) => path)).toEqual(["/ollama/api/chat"]);
  expect(prompts[0].user).not.toContain("showed the the effect");
  await expect.poll(() => suggestionTexts(page)).toEqual(["results was"]);

  // Clearing removes every AI suggestion.
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "Clear AI suggestions" }).click();
  await expect(suggestions(page)).toHaveCount(0);
});

const addClaude = async (request: APIRequestContext) => expect((await request.post("/api/ai/connections", { data: {
  name: "Claude", provider: "anthropic", baseUrl: `${base}/anthropic`, model: "claude-opus-5-5", apiKey: key } })).ok()).toBe(true);

async function checkManuscript(page: Page) {
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "Check manuscript with AI…" }).click();
  return page.getByRole("dialog", { name: "Check manuscript with AI" });
}

test("checks the whole manuscript after an estimate, and works through the suggestions in the panel", async ({ page, request }) => {
  await addClaude(request);
  await open(page, request, manuscript(filler()));
  const dialog = await checkManuscript(page);
  // Before anything is sent: where it goes, how much text, and roughly what it costs.
  await expect(dialog).toContainText("Claude, claude-opus-5-5, on this computer");
  await expect(dialog).toContainText(/[\d,]+ words in 18 paragraphs, sent in 2 parts, two at a time/u);
  await expect(dialog).toContainText(/About [\d,]+ tokens, about \$0\.\d+/u);
  await dialog.getByLabel("Also clarity: clearer wording for awkward sentences").check();
  await dialog.getByRole("button", { name: "Check 2 parts" }).click();

  const panel = page.getByRole("dialog", { name: "AI suggestions" });
  const items = panel.getByRole("list", { name: "AI suggestions" }).getByRole("listitem");
  await expect(page.getByRole("status").filter({ hasText: /^Claude, claude-opus-5-5 on this computer suggested 3 changes in the manuscript\./u })).toBeVisible();
  expect(prompts).toHaveLength(2);
  expect(prompts.every(({ system }) => system.includes("also suggest clearer wording"))).toBe(true);
  // In document order, under their sections; the suggestion that dropped a citation was left out.
  await expect(panel.getByRole("heading", { level: 3 })).toHaveText(["Introduction", "Methods"]);
  await expect(items).toHaveCount(3);
  await expect(items.nth(2)).toContainText("… showed the effect");

  // Clicking a suggestion selects its text in the manuscript.
  await items.nth(1).getByRole("button", { name: /results was/u }).click();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe("results was");

  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await items.first().getByRole("button", { name: "Accept" }).click();
  await expect(editor).toContainText("An introduction where the results were never checked.");
  await expect(items).toHaveCount(2);

  // Accept all is one step: a single undo reverts it.
  await panel.getByRole("button", { name: "Accept all" }).click();
  await expect(editor).toContainText("The results were consistent across sites.");
  await expect(editor).toContainText("showed the effect was small.");
  await expect(items).toHaveCount(0);
  await expect(panel).toContainText("No AI suggestions.");
  await editor.getByText("consistent across sites").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).toContainText("The results was consistent across sites.");
  await expect(editor).toContainText("showed the the effect was small.");
  await expect(editor).toContainText("An introduction where the results were never checked.");
});

test("stops a manuscript check from the panel and keeps the suggestions already returned", async ({ page, request }) => {
  await addClaude(request);
  await open(page, request, manuscript(filler(true)));
  const dialog = await checkManuscript(page);
  await dialog.getByRole("button", { name: "Check 2 parts" }).click();
  const panel = page.getByRole("dialog", { name: "AI suggestions" });
  // The first part answers at once; the second, with the slow paragraphs, is still out.
  await expect(panel.getByRole("status", { name: "AI check progress" })).toContainText("1 of 2 parts checked · 3 suggestions");
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("status").filter({ hasText: "AI check stopped." })).toBeVisible();
  await expect(panel.getByRole("status", { name: "AI check progress" })).toHaveCount(0);
  await expect(panel.getByRole("list", { name: "AI suggestions" }).getByRole("listitem")).toHaveCount(3);
});
