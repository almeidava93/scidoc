import { readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { agentTools } from "../shared/agent-tools.ts";
import { maxAgentSteps } from "../shared/ai-chat.ts";
import { type ManuscriptSnapshot, newManuscript } from "../shared/manuscript.ts";
import { newNote } from "../shared/reference-notes.ts";
import { openMenu } from "./shell.ts";

/**
 * A fake model behind the Anthropic API for the AI chat. With tools, asked to tighten the methods, it proposes
 * three edits (one in plain text, one that moves a citation, one quoting text that is not there), then answers.
 * Asked to comment, it reads a section, comments, replies in a thread and quotes a missing passage. A model
 * called "claude-plain-test" rejects tools, and answers in JSON with its edits, as the plain chat expects.
 */
const key = "sk-ant-chat-test-0001";
let fake: Server;
let base = "";
type Request = { system: string; cached: boolean; tools: boolean; offered: string[]; messages: { role: string; content: string }[] };
/** The author's words in a message, after its context (and, for a model without tools, the manuscript). */
const words = (content: string) => content.replace(/^(?:<(manuscript|context)>[\s\S]*?<\/\1>\n\n)+/u, "");
const requests: Request[] = [];
let rejected = 0;
/** While set, the fake model waits for it before each response, so a test can act during an answer. */
let gate: Promise<void> | null = null;

type Call = { name: string; input: Record<string, string> };
function edits(messages: Request["messages"]) {
  // The citation's label as the model would read it: from the manuscript a model without tools is sent, or as APA shows it.
  const label = /As (\(.*?\)) showed, the effect was small\./u.exec(messages.map(({ content }) => content).join("\n"))?.[1] ?? "(Zylberfeld, 2021)";
  return [
    { original: "The results were consistent across sites.", replacement: "Results were consistent across all three sites.", reason: "Names the sites." },
    { original: `As ${label} showed, the effect was small.`, replacement: `The effect was small, as ${label} showed.`, reason: "Leads with the finding." },
    { original: "text that is not in the manuscript", replacement: "anything", reason: "Invented." },
  ];
}

/** One step: tool calls, or the answer once the tools have run. */
/** New text with everything insert_text understands. */
const richDraft = [
  "## 4 Results by site",
  "",
  "Drift was **larger** at *inland* sites [@zylberfeld2021, p. 4], as [[Section 2]] describes.^[Measured in mm.]",
  "",
  "- Lisbon",
  "- Porto",
  "  1. Morning",
  "  2. Evening",
  "",
  "Table: Drift by site",
  "",
  "| Site | Drift |",
  "| --- | ---: |",
  "| Lisbon | 0.4 |",
  "| Porto | **0.6** |",
  "",
  "$$",
  "d = \\frac{a}{b}",
  "$$",
  "",
  "CO~2~ rose and x^2^ too, with $p < 0.05$ and ~~no~~ [a link](https://example.org).",
].join("\n");

function step({ messages }: Request, final: boolean): { text: string; calls: Call[] } {
  const question = [...messages].reverse().find(({ role, content }) => role === "user" && !content.startsWith("[result"));
  const latest = words(question?.content ?? "");
  const afterTools = messages.at(-1)?.content.startsWith("[result") ?? false;
  if (latest.startsWith("LOOP")) return final ? { text: "Stopped reading.", calls: [] } : { text: "", calls: [{ name: "read_section", input: {} }] };
  if (latest.startsWith("Tighten the methods.")) {
    return afterTools ? { text: "Two changes make the methods tighter.", calls: [] }
      : { text: "", calls: edits(messages).map((input) => ({ name: "propose_edit", input })) };
  }
  if (latest.startsWith("Sharpen the title and abstract.")) {
    return afterTools ? { text: "A sharper title and abstract.", calls: [] } : { text: "", calls: [
      { name: "get_metadata", input: {} },
      { name: "propose_edit", input: { field: "title", original: "Drift across sites", replacement: "Measurement drift across three sites", reason: "Says what drifted." } },
      { name: "propose_edit", input: { field: "abstract", original: "three sites", replacement: "three hospital sites", reason: "Says which sites." } },
      { name: "propose_edit", input: { field: "title", original: "Drift", replacement: "Drift [@zylberfeld2021]", reason: "Wrong." } },
      { name: "propose_edit", input: { field: "keywords", original: "drift", replacement: "bias", reason: "Wrong." } },
      { name: "insert_text", input: { field: "abstract", text: "Another abstract.", reason: "Wrong." } },
    ] };
  }
  if (latest.startsWith("Read the abstract.")) {
    return afterTools ? { text: "Read it.", calls: [] } : { text: "", calls: [{ name: "get_metadata", input: {} }] };
  }
  if (latest.startsWith("Name it.")) {
    return afterTools ? { text: "A title.", calls: [] }
      : { text: "", calls: [{ name: "insert_text", input: { field: "title", text: "Drift in multi-site studies", reason: "It had none." } }] };
  }
  if (latest.startsWith("Retitle the methods.")) {
    return afterTools ? { text: "A fuller title.", calls: [] }
      : { text: "", calls: [{ name: "propose_edit", input: { original: "# 2 Methods", replacement: "# 2 Materials and methods", reason: "Fuller." } }] };
  }
  if (latest.startsWith("Comment on the sites.")) {
    return afterTools ? { text: "Done: one comment and one reply.", calls: [] } : { text: "Let me look.", calls: [
      { name: "read_section", input: { section: "Methods" } },
      { name: "add_comment", input: { quote: "consistent across sites", comment: "Name the three sites." } },
      { name: "reply_to_comment", input: { thread: "thread-open01", reply: "Three: Lisbon, Porto and Braga." } },
      { name: "add_comment", input: { quote: "a passage that is not there", comment: "Lost." } },
    ] };
  }
  if (latest.startsWith("Format it.")) return { text: markdownAnswer, calls: [] };
  if (latest.startsWith("Link the methods.")) {
    return afterTools ? { text: "Linked.", calls: [] } : { text: "", calls: [
      { name: "propose_edit", input: { original: "The results were consistent across sites.", reason: "Link it.",
        replacement: "The results were *consistent* across sites, as [[Section 2]] and [@zylberfeld2021] show." } },
      { name: "propose_edit", input: { original: "sets out the question", replacement: "sets out the question ([[Appendix Z]])", reason: "Wrong." } },
    ] };
  }
  if (latest.startsWith("Draft the introduction.")) {
    return afterTools ? { text: "Here is a first draft.", calls: [] } : { text: "", calls: [{ name: "insert_text", input: {
      text: "# 1 Introduction\n\nDrift is a known problem\nin multi-site studies.\n\n## Aims\n\nWe ask how large it is.", reason: "A first draft." } }] };
  }
  if (latest.startsWith("Draft the results.")) {
    return afterTools ? { text: "Drafted the results.", calls: [] } : { text: "", calls: [
      { name: "insert_text", input: { text: richDraft, reason: "Results." } },
      { name: "insert_text", input: { text: "As [@nobody2020] and [[Figure 9]] show.", reason: "Wrong." } },
    ] };
  }
  if (latest.startsWith("Merge the cells.")) {
    return afterTools ? { text: "Added the table.", calls: [] } : { text: "", calls: [{ name: "insert_text", input: { reason: "Merged.", text: [
      "**Merged-cell test.**",
      "<table> <caption>Visits by initiative</caption> <thead> <tr><th rowspan=\"2\" scope=\"col\">Initiative</th><th colspan=\"2\" scope=\"colgroup\">Visits</th>",
      "</tr> <tr><th scope=\"col\">Scheduled</th><th scope=\"col\">Completed</th></tr> </thead> <tbody>",
      "<tr><th scope=\"row\">A</th><td>12</td><td><b>9</b> <script>alert(1)</script></td></tr>",
      "<tr><th scope=\"row\">B</th><td>12</td><td onclick=\"alert(1)\">9<sup>a</sup></td></tr> </tbody> </table>",
    ].join("\n") } }] };
  }
  if (latest.startsWith("Add a limitation.")) {
    return afterTools ? { text: "Added a limitation.", calls: [] } : { text: "", calls: [
      { name: "insert_text", input: { text: "Three sites may not be enough.", after: 2, reason: "Say the limit." } as unknown as Record<string, string> },
      { name: "insert_text", input: { text: "Lost text.", after: 99, reason: "Nowhere." } as unknown as Record<string, string> },
    ] };
  }
  // The newer tools: one step that reads everything, or a search, then an edit placed by paragraph number.
  const asked = question ? messages.lastIndexOf(question) : -1;
  const results = messages.slice(asked + 1).filter(({ content }) => content.startsWith("[result"));
  const numbers = (input: Record<string, unknown>) => input as Record<string, string>;
  if (latest.startsWith("Survey the paper.")) {
    return afterTools ? { text: "Surveyed.", calls: [] } : { text: "", calls: [
      { name: "get_outline", input: {} },
      { name: "get_metadata", input: {} },
      { name: "read_paragraphs", input: numbers({ from: 4, to: 5 }) },
      { name: "search_text", input: { query: "drift was larger" } },
      { name: "get_table", input: { table: "Table 1" } },
      { name: "get_references", input: {} },
      { name: "list_comments", input: numbers({ include_resolved: true }) },
      { name: "view_figure", input: { figure: "1" } },
    ] };
  }
  if (latest.startsWith("Search the library.")) {
    return afterTools ? { text: "Searched.", calls: [] } : { text: "", calls: ["sleep elderly", "memroy", "Zylberfeld, 2021", "10.1000/naps", "zebra"].map((query) => (
      { name: "get_references", input: { query } })).concat({ name: "get_references", input: numbers({ from: 101 }) as { query: string } }) };
  }
  if (latest.startsWith("Check the citation.")) {
    return afterTools ? { text: "The abstract supports it.", calls: [] } : { text: "", calls: [
      { name: "get_abstracts", input: { ids: ["zylberfeld2021", "[@stored]", "bare", "nobody"] } as unknown as Record<string, string> }] };
  }
  if (latest.startsWith("Find evidence.")) {
    if (!results.length) return { text: "", calls: [{ name: "search_pubmed", input: { query: "measurement drift cohort" } }] };
    if (results.length === 1) return { text: "", calls: [{ name: "get_abstracts", input: { ids: ["pmid:111"] } as unknown as Record<string, string> }] };
    if (results.length === 2) {
      return { text: "", calls: [{ name: "suggest_references", input: { references: [
        { id: "pmid:111", reason: "Supports the drift claim." }, { id: "pmid:222", reason: "A second cohort." }, { id: "pmid:333", reason: "Known." },
        { id: "pmid:999", reason: "Made up." }, { id: "smith2020", reason: "Made up." }, { id: "pmid:111", reason: "Again." },
      ] } as unknown as Record<string, string> }] };
    }
    return { text: "Two papers fit.", calls: [] };
  }
  if (latest.startsWith("Explore the literature.")) {
    if (!results.length) return { text: "", calls: [{ name: "search_pubmed", input: { query: "drift" } }] };
    if (results.length === 1) {
      return { text: "", calls: [
        { name: "suggest_references", input: { references: [
          { id: "pmid:111", reason: "Same design.", note: "**Why:** compares with [@zylberfeld2021].\n\n- Check [[Section 2]]" },
          { id: "pmid:222", reason: "Older.", note: "Cites [@nobody]." }] } as unknown as Record<string, string> },
        { name: "suggest_note", input: { id: "zylberfeld2021", text: "Its drift estimate could anchor the discussion." } },
        { name: "suggest_note", input: { id: "nobody", text: "Lost." } },
        { name: "suggest_note", input: { id: "zylberfeld2021", text: "public", original: "Private" } }] };
    }
    return { text: "Here is what I found.", calls: [] };
  }
  if (latest.startsWith("Correct my note.")) {
    return afterTools ? { text: "Corrected.", calls: [] } : { text: "", calls: [{ name: "suggest_note", input: { id: "zylberfeld2021", text: "Porto", original: "Lisbon" } }] };
  }
  if (latest.startsWith("Use my notes.")) {
    return afterTools ? { text: "Used your notes.", calls: [] } : { text: "", calls: [{ name: "read_reference_notes", input: {} }, { name: "read_reference_notes", input: { query: "lisbon" } }] };
  }
  if (latest.startsWith("Fix the inland drift.")) {
    if (!results.length) return { text: "", calls: [{ name: "search_text", input: { query: "drift was larger" } }] };
    if (results.length === 1) {
      const inland = /¶(\d+) \(in [^)]*\): …Inland, \[drift was larger\]/u.exec(results[0].content)?.[1];
      return { text: "", calls: [{ name: "propose_edit", input: numbers({ original: "drift was larger", replacement: "drift was much larger",
        reason: "Stronger.", paragraph: Number(inland) }) }] };
    }
    return { text: "Strengthened the inland finding.", calls: [] };
  }
  if (latest.startsWith("Fail midway.") && !results.length) {
    return { text: "", calls: [{ name: "propose_edit", input: edits(messages)[0] }] };
  }
  return { text: `You said: ${latest.split("\n")[0]}`, calls: [] };
}

const markdownAnswer = [
  "### Priorities",
  "Fix the **Methods** first, then the *abstract*.",
  "",
  "1. **Eligibility:** state the criteria.",
  "2. **Ethics:** report the approval.",
  "   - Name the committee.",
  "   - Give the `protocol number`.",
  "",
  "- See [the guidance](https://www.equator-network.org/) and [this](javascript:alert(1)).",
  "",
  "> Keep claims to what was observed.",
  "",
  "<script>alert(1)</script> stays text, as does 2 * 3 * 4.",
  "",
  "| Site | Drift | Notes |",
  "| :--- | ---: | :---: |",
  "| Lisbon | 0.4 | **coastal** |",
  "| Porto | 0.6 | a \\| b |",
].join("\n");

/**
 * OpenAI's Responses API, as its reasoning models answer with tools: an encrypted reasoning item with the call,
 * which must come back with the call's result.
 */
type OpenAIItem = { type?: string; role?: string; content?: string; call_id?: string; output?: string; encrypted_content?: string };
const openAIRequests: { instructions: string; input: OpenAIItem[]; tools: unknown[]; store: boolean; include: string[] }[] = [];
function openAIResponse(body: (typeof openAIRequests)[number]) {
  openAIRequests.push(body);
  const usage = { input_tokens: 1200, output_tokens: 80, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 20 }, total_tokens: 1280 };
  const base = { id: `resp_${openAIRequests.length}`, object: "response", created_at: 1, status: "completed", model: "gpt-6.2-sol", usage };
  const result = body.input.find(({ type }) => type === "function_call_output");
  if (!result) {
    return { ...base, output: [
      { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "sealed-thoughts" },
      { type: "function_call", id: "fc_1", call_id: "call_abc", name: "add_comment", status: "completed",
        arguments: JSON.stringify({ quote: "consistent across sites", comment: "Name the three sites." }) },
    ] };
  }
  return { ...base, output: [{ type: "message", id: "msg_1", role: "assistant", status: "completed",
    content: [{ type: "output_text", text: `Added it. (${result.output})`, annotations: [] }] }] };
}

test.beforeAll(async () => {
  fake = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    const json = (status: number, value: unknown) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    const path = new URL(request.url ?? "/", "http://fake").pathname;
    if (path === "/openai/v1/responses") return json(200, openAIResponse(body));
    // Models to choose from in the chat's model menu.
    if (path === "/anthropic/v1/models") {
      return json(200, { data: ["claude-opus-5-5", "claude-sonnet-5-5"].map((id, index) => ({ type: "model", id, display_name: id.replace("claude-", "Claude ").replace(/-5-5$/u, " 5.5"),
        created_at: `2026-0${index + 1}-01T00:00:00Z` })), has_more: false, first_id: null, last_id: null });
    }
    if (path === "/ollama/api/tags") return json(200, { models: [{ name: "llama4:latest", modified_at: "2026-06-01T00:00:00Z" }, { name: "qwen3:8b", modified_at: "2026-05-01T00:00:00Z" }] });
    if (path !== "/anthropic/v1/messages") return json(404, { error: "No route" });
    if (request.headers["x-api-key"] !== key && request.headers.authorization !== `Bearer ${key}`) return json(401, { type: "error", error: { type: "authentication_error", message: "bad key" } });
    if (body.tools && body.model === "claude-plain-test") {
      rejected++;
      return json(400, { type: "error", error: { type: "invalid_request_error", message: "tools: this model does not support tools" } });
    }
    type Block = { type?: string; text?: string; content?: string; name?: string; input?: unknown; cache_control?: unknown };
    type Part = { type?: string; text?: string; source?: { media_type?: string; data?: string } };
    const resultText = (content: unknown) => Array.isArray(content)
      ? (content as Part[]).map((part) => part.type === "image" ? `[image ${part.source?.media_type} ${part.source?.data?.slice(0, 4)}]` : part.text ?? "").join("")
      : content;
    const flat = (block: Block) => block.text ?? (block.type === "tool_result" ? `[result ${resultText(block.content)}]`
      : block.type === "tool_use" ? `[call ${block.name} ${JSON.stringify(block.input)}]` : "");
    const blocks: Block[] = Array.isArray(body.system) ? body.system : [{ text: body.system }];
    const messages = (body.messages as { role: string; content: string | Block[] }[]).map(({ role, content }) => ({ role,
      content: typeof content === "string" ? content : content.map(flat).join(""),
      cached: typeof content !== "string" && content.some(({ cache_control }) => cache_control) }));
    const seen: Request = { system: blocks.map(({ text }) => text).join(""), tools: Boolean(body.tools), offered: ((body.tools ?? []) as { name: string }[]).map(({ name }) => name),
      cached: blocks.some(({ cache_control }) => cache_control) && Boolean(messages.at(-1)?.cached),
      messages: messages.map(({ role, content }) => ({ role, content })) };
    // Record arrival before delaying the response. A cancelled request can finish during a later test.
    requests.push(seen);
    if (gate) await gate;
    if (words(seen.messages.at(-1)?.content ?? "").startsWith("SLOW")) await new Promise((done) => setTimeout(done, 4000));
    // A step that fails once a tool has run: the answer stops early and keeps what the tools did.
    if (seen.messages.at(-1)?.content.startsWith("[result") && seen.messages.some(({ content }) => words(content).startsWith("Fail midway."))
      && !seen.messages.some(({ content }) => words(content).startsWith("Thanks"))) {
      return json(400, { type: "error", error: { type: "invalid_request_error", message: "the request broke" } });
    }
    const usage = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 800 };
    if (!body.tools) {
      const latest = words(seen.messages.at(-1)?.content ?? "");
      const answer = latest.startsWith("Tighten the methods.") ? { reply: "Two changes make the methods tighter.", edits: edits(seen.messages) }
        : { reply: `You said: ${latest.split("\n")[0]}`, edits: [] };
      return json(200, { id: "msg_1", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn", stop_sequence: null,
        content: [{ type: "text", text: JSON.stringify(answer) }], usage });
    }
    const { text, calls } = step(seen, body.tool_choice?.type === "none");
    return json(200, { id: "msg_1", type: "message", role: "assistant", model: body.model, stop_reason: calls.length ? "tool_use" : "end_turn",
      stop_sequence: null, usage, content: [
        ...(text ? [{ type: "text", text }] : []),
        ...calls.map(({ name, input }, index) => ({ type: "tool_use", id: `toolu_${requests.length}_${index}`, name, input })),
      ] });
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

/** The test manuscript, with more added by a test that needs it. */
function withExtras(extend?: (snapshot: ManuscriptSnapshot) => void) {
  const snapshot = manuscript();
  extend?.(snapshot);
  return snapshot;
}

async function open(page: Page, request: APIRequestContext, model = "claude-opus-5-5", provider = "anthropic",
  extend?: (snapshot: ManuscriptSnapshot) => void) {
  expect((await request.post("/api/ai/connections", { data: provider === "openai"
    ? { name: "OpenAI", provider, baseUrl: `${base}/openai/v1`, model, apiKey: "sk-openai-chat-test-0001" }
    : { name: "Claude", provider, baseUrl: `${base}/anthropic`, model, apiKey: key } })).ok()).toBe(true);
  const current = await request.get("/api/manuscript");
  const snapshot = withExtras(extend);
  expect((await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot })).ok()).toBe(true);
  for (const [threadId, quote, body] of [["thread-open01", "consistent across sites", "How many sites?"], ["thread-resolved", "sets out the question", "Settled point."]]) {
    expect((await request.post("/api/comments", { data: { action: "create", threadId, commentId: `${threadId}-c`, quote, author: "Mira Chen", body } })).ok()).toBe(true);
  }
  expect((await request.post("/api/comments", { data: { action: "resolve", threadId: "thread-resolved" } })).ok()).toBe(true);
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.addInitScript(() => localStorage.setItem("scidoc-view", JSON.stringify({ proofing: false })));
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await (snapshot.document.content?.length === 1 ? editor : editor.getByText("showed, the effect")).click();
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
  await rm(`${workspace}/chats`, { recursive: true, force: true });
  gate = null;
  requests.length = 0;
  openAIRequests.length = 0;
  rejected = 0;
});
test.afterEach(async ({ request }) => {
  await removeConnections(request);
  await rm(`${workspace}/comments.json`, { force: true });
  await rm(`${workspace}/ai-usage.json`, { force: true });
  await rm(`${workspace}/chats`, { recursive: true, force: true });
  const response = await request.get("/api/manuscript");
  await request.put("/api/manuscript", { headers: { "If-Match": response.headers().etag }, data: newManuscript() });
});

test("chats about the manuscript with its open comments, and applies the edits an answer proposes", async ({ page, request }) => {
  const panel = await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await expect(panel.getByText(/^About [\d,]+ tokens to send, about \$/u)).toBeVisible();
  await say(panel, "Tighten the methods.");

  // The first message carried only a short context: the title and where the cursor is. The model reads the rest
  // with its tools; the instructions hold no text, and the conversation is marked for caching.
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toContainText("Two changes make the methods tighter.");
  const [first] = requests;
  expect(first.cached).toBe(true);
  expect(first.tools).toBe(true);
  expect(first.system).not.toContain("Drift across sites");
  expect(first.messages).toHaveLength(1);
  expect(first.messages[0].content).toBe("<context>\nTitle: Drift across sites\nThe author's cursor is in ¶5, in the section “Methods”.\n</context>\n\nTighten the methods.");

  // Two edits become suggestions; the one quoting missing text is left out and counted.
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  const edits = answer.getByRole("listitem", { name: /^Suggested edit/u });
  await expect(edits).toHaveCount(2);
  await expect(answer).toContainText("1 more suggested edit was left out");
  await expect.poll(() => suggestionCount(page)).toBe(2);
  await expect(answer).toContainText("Claude, claude-opus-5-5");
  // Anthropic counts cached tokens apart; SciDoc adds them to the input.
  await expect(answer).toContainText("Used 3,800 tokens");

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
  // It repeats the earlier turns exactly, for the cache, then a new context with what became of each edit.
  // The edits came as tool calls, each told whether it was placed.
  expect(requests[1].messages[2].content).toContain("[result Placed as suggested edit 1");
  expect(requests[1].messages[2].content).toContain("[result Not placed: that text is not in the manuscript");
  const second = requests[2];
  expect(second.system).toBe(first.system);
  expect(second.messages.map(({ role }) => role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
  expect(second.messages.slice(0, 3)).toEqual(requests[1].messages);
  expect(second.messages[3].content).toBe("Two changes make the methods tighter.");
  const context = second.messages[4].content;
  expect(context).toMatch(/^<context>\nTitle: Drift across sites\nThe author's cursor is in ¶2, in the section “Introduction”\.\nWhat the author did with your edits:\n/u);
  expect(context).toContain("- Your answer 1, edit 1: ignored.");
  expect(context).toContain("- Your answer 1, edit 2: accepted.");
  expect(context).not.toContain("Drift was measured");
  expect(context).toContain("What changed?\n\n(The author has selected this text: “An introduction that sets out the question.”.)");

  // A third message with nothing new says so.
  await say(panel, "Anything else?");
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: Anything else?");
  expect(requests[3].messages.slice(0, 5)).toEqual(second.messages);
  expect(requests[3].messages[6].content).toMatch(/^<context>\nTitle: Drift across sites\nThe author's cursor is in ¶2, in the section “Introduction”\.\n<\/context>/u);

  // Usage is recorded as chat.
  const log = JSON.parse(await readFile(`${workspace}/ai-usage.json`, "utf8")) as { entries: { kind: string }[] };
  expect(log.entries.map(({ kind }) => kind)).toEqual(["chat", "chat", "chat", "chat"]);

  // An answer can become a comment on the selected text.
  await panel.getByRole("listitem", { name: "AI answer" }).last().getByRole("button", { name: "Add as comment" }).click();
  await expect.poll(async () => {
    const saved = JSON.parse(await readFile(`${workspace}/comments.json`, "utf8")) as { threads: { comments: { body: string }[] }[] };
    return saved.threads.some(({ comments }) => comments[0].body === "You said: Anything else?");
  }).toBe(true);

  // New chat starts over.
  await panel.getByRole("button", { name: "New chat" }).click();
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

  // Asked again: accepting and undoing left the text as the answer left it, so nothing is reported as changed.
  // The author's latest message as the model got it: the last one opening with the context.
  const asked = () => String([...(requests.at(-1)?.messages ?? [])].reverse().find(({ role, content }) => role === "user" && String(content).startsWith("<context>"))?.content ?? "");
  await say(panel, "Tighten the methods.");
  const latest = panel.getByRole("listitem", { name: "AI answer" }).last();
  await expect(answer).toHaveCount(2);
  await expect.poll(() => suggestionCount(page)).toBe(2);
  expect(asked()).toContain("Tighten the methods.");
  expect(asked()).not.toContain("The manuscript changed");

  // Then the author edits the text under one edit: its card says why it went.
  await editor.getByText("The results were").dblclick({ position: { x: 40, y: 8 } });
  await expect.poll(() => page.evaluate(() => getSelection()?.toString().trim())).toBe("results");
  await page.keyboard.type("findings");
  await expect(latest.getByRole("listitem", { name: /^Suggested edit/u }).first()).toContainText("Dropped: the text it changes was edited");

  // The next message tells the model what changed, with the paragraph as it is now, and that its edit went.
  await say(panel, "And now?");
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: And now?");
  expect(asked()).toContain("The manuscript changed since your last answer");
  expect(asked()).toMatch(/- ¶\d+ changed\. Now: “The findings were consistent across sites\.”/u);
  expect(asked()).toMatch(/Your answer 2, edit \d: no longer in the text/u);
  // Each is told once: with nothing new, the next message says nothing about them.
  await say(panel, "Once more.");
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: Once more.");
  expect(asked()).not.toContain("The manuscript changed");
  expect(asked()).not.toContain("no longer in the text");
  await panel.getByRole("button", { name: "New chat" }).click();
  await expect.poll(() => suggestionCount(page)).toBe(0);
});

test("edits a heading, never pastes the manuscript, and stops on request", async ({ page, request }) => {
  const panel = await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  // There is no choice of what the chat sees: the model reads with its tools.
  await expect(panel.getByRole("button", { name: "This section" })).toHaveCount(0);
  await say(panel, "Retitle the methods.");
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toContainText("A fuller title.");
  const opening = requests[0].messages[0].content;
  expect(opening).not.toContain("An introduction that");
  expect(opening).not.toContain("consistent across sites");
  await panel.getByRole("listitem", { name: /^Suggested edit/u }).getByRole("button", { name: "Accept" }).click();
  await expect(editor.getByRole("heading", { level: 1 })).toHaveText(["1 Introduction", "2 Materials and methods", "3 Discussion"]);
  // The next message's context names the section by its new title, and still holds no text.
  await say(panel, "And now?");
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: And now?");
  expect(requests[2].messages[4].content).toContain("in the section “Materials and methods”");
  expect(requests[2].messages[4].content).not.toContain("As (Zylberfeld, 2021) showed");

  // Stopping keeps the question in the box, to send again.
  await say(panel, "SLOW please");
  await expect(panel.getByRole("status")).toContainText("Claude is answering…");
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(panel.getByRole("status")).toHaveCount(0);
  await expect(panel.getByRole("textbox", { name: "Message" })).toHaveValue("SLOW please");
  await expect(panel.getByRole("listitem", { name: "Your message" })).toHaveCount(2);
});

type SavedThreads = { threads: { id: string; quote: string; comments: { body: string; author: string; ai?: unknown }[] }[] };
const savedThreads = async () => JSON.parse(await readFile(`${workspace}/comments.json`, "utf8")) as SavedThreads;

test("reads the text, comments on passages and replies in threads with tools", async ({ page, request }) => {
  const panel = await open(page, request);
  await say(panel, "Comment on the sites.");
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  await expect(answer).toContainText("Done: one comment and one reply.");
  const done = answer.getByRole("list", { name: "What it did" });
  await expect(done.getByRole("listitem")).toHaveText(["Read “2 Methods”", "Commented on “consistent across sites”",
    "Replied in the thread on “consistent across sites”"]);

  // Each tool told the model what it did, the read with the text as it is now.
  const results = requests[1].messages[2].content;
  expect(results).toContain("[result The text of the section 2 Methods as it is now:\n¶3 # 2 Methods\n¶4 The results were consistent across sites.");
  expect(results).not.toContain("An introduction that");
  expect(results).toContain("[result Added the comment, in a new thread [");
  expect(results).toContain("[result Posted the reply.]");
  expect(results).toContain("quote it exactly.\n\n[Steps left: 18, then you must answer.]]");
  expect(results).toContain("[result Not added: that passage is not in the manuscript");

  // The comment and the reply are saved, by the model, with the AI badge.
  await expect.poll(async () => (await savedThreads()).threads.length).toBe(3);
  const { threads } = await savedThreads();
  const added = threads.find(({ comments }) => comments[0].body === "Name the three sites.");
  expect(added?.quote).toBe("consistent across sites");
  expect(added?.comments[0].author).toBe("Claude (claude-opus-5-5)");
  expect(added?.comments[0].ai).toBeTruthy();
  const open01 = threads.find(({ id }) => id === "thread-open01");
  expect(open01?.comments.map(({ body }) => body)).toEqual(["How many sites?", "Three: Lisbon, Porto and Braga."]);
  await expect(page.getByRole("textbox", { name: "Manuscript" }).locator(`[data-comment-thread="${added?.id}"]`)).toHaveText("consistent across sites");

  // Threads are read with list_comments, never pasted into the message.
  await say(panel, "Thanks.");
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: Thanks.");
  expect(requests[2].messages[4].content).toMatch(/^<context>/u);
  expect(requests[2].messages[4].content).not.toContain("Three: Lisbon, Porto and Braga.");
});

test("uses tools with OpenAI through the Responses API, sending its reasoning back", async ({ page, request }) => {
  const panel = await open(page, request, "gpt-6.2-sol", "openai");
  await say(panel, "Comment on the sites.");
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  await expect(answer).toContainText("Added it. (Added the comment, in a new thread [");
  await expect(answer.getByRole("list", { name: "What it did" }).getByRole("listitem")).toHaveText(["Commented on “consistent across sites”"]);
  await expect(answer).toContainText("OpenAI, gpt-6.2-sol");
  const [first, second] = openAIRequests;
  expect(first.store).toBe(false);
  expect(first.include).toEqual(["reasoning.encrypted_content"]);
  // All but the one for reading the reference notes, which the author has to allow.
  expect(first.tools).toHaveLength(agentTools.length - 1);
  expect(first.instructions).toContain("add_comment leaves a comment");
  expect(first.input).toHaveLength(1);
  expect(second.input.map(({ type, role }) => type ?? role)).toEqual(["user", "reasoning", "function_call", "function_call_output"]);
  expect(second.input[1].encrypted_content).toBe("sealed-thoughts");
  expect(second.input[3].call_id).toBe("call_abc");
  await expect.poll(async () => (await savedThreads()).threads.some(({ comments }) => comments[0].body === "Name the three sites.")).toBe(true);
});

test("answers without tools when the model cannot use them", async ({ page, request }) => {
  const panel = await open(page, request, "claude-plain-test");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await say(panel, "Tighten the methods.");
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  await expect(answer).toContainText("Two changes make the methods tighter.");
  await expect(answer.getByRole("listitem", { name: /^Suggested edit/u })).toHaveCount(2);
  await expect(answer).toContainText("1 more suggested edit was left out");
  await answer.getByRole("button", { name: "Accept all 2" }).click();
  await expect(editor).toContainText("Results were consistent across all three sites.");
  expect(rejected).toBe(1);
  expect(requests[0].tools).toBe(false);
  // Without tools, the model is sent the manuscript's text with the message.
  expect(requests[0].messages[0].content).toMatch(/^<manuscript>\nTitle: Drift across sites\nAbstract: We measured drift at three sites\.\nThe text, one paragraph per line:\n# 1 Introduction\n/u);
  expect(requests[0].messages[0].content).toContain("As (Zylberfeld, 2021) showed, the effect was small.\n");
  expect(requests[0].messages[0].content).toContain("</manuscript>\n\n<context>\nTitle: Drift across sites");

  // Later messages go straight to the plain chat, with the edits in the answer's history.
  await say(panel, "And now?");
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: And now?");
  expect(rejected).toBe(1);
  expect(requests[1].messages[1].content).toContain("[Edits proposed in this answer:");
  expect(requests[1].messages[2].content).toContain("- Your answer 1, edit 2: accepted.");
});

test("makes the model answer after the most steps a turn may take", async ({ page, request }) => {
  const panel = await open(page, request);
  await say(panel, "LOOP through the text.");
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toContainText("Stopped reading.");
  expect(requests).toHaveLength(maxAgentSteps);
  await expect(panel.getByRole("list", { name: "What it did" }).getByRole("listitem")).toHaveText(["Read the manuscript"]);
});

test("shows answers' Markdown as formatted text, never as HTML", async ({ page, request }) => {
  const panel = await open(page, request);
  await say(panel, "Format it.");
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  await expect(answer.getByRole("heading", { name: "Priorities" })).toBeVisible();
  await expect(answer.locator("strong", { hasText: "Methods" })).toBeVisible();
  await expect(answer.locator("em", { hasText: "abstract" })).toBeVisible();
  const steps = answer.locator(".markdown > ol > li");
  await expect(steps).toHaveCount(2);
  await expect(steps.nth(1).locator("ul > li")).toHaveText(["Name the committee.", "Give the protocol number."]);
  await expect(steps.nth(1).locator("code")).toHaveText("protocol number");
  await expect(answer.getByRole("link", { name: "the guidance" })).toHaveAttribute("href", "https://www.equator-network.org/");
  await expect(answer.getByRole("link")).toHaveCount(1);
  await expect(answer).toContainText("See the guidance and this.");
  await expect(answer.locator("blockquote")).toHaveText("Keep claims to what was observed.");
  await expect(answer).toContainText("<script>alert(1)</script> stays text, as does 2 * 3 * 4.");
  await expect(answer.locator("script")).toHaveCount(0);
  await expect(answer).not.toContainText("**");
  // A table becomes a table, with its header, alignment and formatting.
  const table = answer.getByRole("table");
  await expect(table.getByRole("columnheader")).toHaveText(["Site", "Drift", "Notes"]);
  await expect(table.getByRole("row")).toHaveCount(3);
  await expect(table.getByRole("row").nth(1).getByRole("cell")).toHaveText(["Lisbon", "0.4", "coastal"]);
  await expect(table.getByRole("row").nth(1).locator("strong")).toHaveText("coastal");
  await expect(table.getByRole("row").nth(2).getByRole("cell").nth(2)).toHaveText("a | b");
  await expect(table.getByRole("cell", { name: "0.4" })).toHaveCSS("text-align", "right");
  await expect(answer).not.toContainText("| :---");
});

test("asks for a connection when there is none", async ({ page, request }) => {
  const current = await request.get("/api/manuscript");
  expect((await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: manuscript() })).ok()).toBe(true);
  await page.goto("/");
  await openMenu(page, "AI");
  await page.getByRole("menuitemcheckbox", { name: "Chat with AI" }).click();
  const panel = page.getByRole("dialog", { name: "Chat with AI" });
  await expect(panel.getByRole("button", { name: "Add an AI connection" })).toBeVisible();
  await say(panel, "Hello?");
  await expect(panel.getByRole("alert")).toContainText("Add an AI connection first.");
  await expect(page.getByRole("dialog", { name: "AI connections" })).toBeVisible();
});

/** Results with two similar findings, a table and a figure, after the rest of the manuscript. */
function withResults(asset: string) {
  return (snapshot: ManuscriptSnapshot) => {
    const cell = (type: string, value: string) => ({ type, content: [{ type: "paragraph", content: [text(value)] }] });
    snapshot.document.content?.push(
      { type: "heading", attrs: { id: "sec-results", level: 1 }, content: [text("Results")] },
      { type: "paragraph", content: [text("At the coast, drift was larger.")] },
      { type: "paragraph", content: [text("Inland, drift was larger.")] },
      { type: "table", attrs: { id: "tab-sites", caption: "Drift by site" }, content: [
        { type: "tableRow", content: [cell("tableHeader", "Site"), cell("tableHeader", "Drift")] },
        { type: "tableRow", content: [cell("tableCell", "Lisbon"), cell("tableCell", "0.4")] },
        { type: "tableRow", content: [cell("tableCell", "Porto"), cell("tableCell", "0.6")] },
      ] },
      { type: "figure", attrs: { id: "fig-map", data: { asset, alt: "A map of Portugal", caption: "Map of the sites" } } },
    );
  };
}

async function uploadFigure(request: APIRequestContext) {
  const response = await request.post("/api/figures", { headers: { "Content-Type": "image/png" },
    data: await readFile("fixtures/export/figures/calibration.png") });
  expect(response.ok()).toBe(true);
  return (await response.json()).asset as string;
}

test("finds its way with the outline, metadata, paragraphs, search, tables, references, comments and figures", async ({ page, request }) => {
  const asset = await uploadFigure(request);
  try {
    const panel = await open(page, request, undefined, undefined, withResults(asset));
    await say(panel, "Survey the paper.");
    const answer = panel.getByRole("listitem", { name: "AI answer" });
    await expect(answer).toContainText("Surveyed.");
    // A long list of steps is folded into a line, and opens on a click.
    await answer.getByText(/^Read \d+ parts of the manuscript/u).click();
    const done = answer.getByRole("list", { name: "What it did" });
    for (const action of ["Read the outline", "Read the title and abstract", "Read ¶4–¶5", "Searched for “drift was larger”", "Read Table 1",
      "Read the references", "Read the comments", "Looked at Figure 1"]) await expect(done).toContainText(action);

    const results = requests[1].messages[2].content;
    // The outline: sections with their paragraphs, then the table and the figure.
    expect(results).toContain("Sections:\n- 1 Introduction (¶1–¶2)\n- 2 Methods (¶3–¶5)\n- 3 Discussion (¶6–¶7)\n- 4 Results (¶8–¶10)");
    expect(results).toContain("Figures:\n- Figure 1 (after ¶10): Map of the sites");
    expect(results).toContain("Tables:\n- Table 1 (after ¶10, 3 rows × 2 columns): Drift by site");
    // The metadata, without authors' personal details.
    expect(results).toContain("Title: Drift across sites\nAbstract: We measured drift at three sites.");
    expect(results).toContain("Citation style: apa");
    // Paragraphs by number, and every place a phrase appears.
    expect(results).toContain("¶4–¶5 of 10, as they are now:\n¶4 The results were consistent across sites.\n¶5 As (");
    expect(results).toContain("“drift was larger” appears 2 times:\n- ¶9 (in 4 Results): …At the coast, [drift was larger].…\n- ¶10 (in 4 Results): …Inland, [drift was larger].…");
    // The table as rows, with its header.
    expect(results).toContain("[Table 1: Drift by site. 3 rows × 2 columns, the first a header:\n| Site | Drift |\n| Lisbon | 0.4 |\n| Porto | 0.6 |]");
    // The library, with how each reference is cited, and resolved threads on request.
    expect(results).toMatch(/\[zylberfeld2021\] Zylberfeld \(2021\)\. A secret reference title\. Cited once, as \(.*Zylberfeld.*\)\./u);
    expect(results).toContain("Every reference is cited at least once.");
    expect(results).toContain("Thread [thread-resolved] (resolved) on “sets out the question”");
    // The figure: its details, and its image scaled to a JPEG.
    expect(results).toContain("Caption: Map of the sites\nAlt text: A map of Portugal");
    expect(results).toContain("The image follows.");
    expect(results).toContain("[image image/jpeg /9j/");

    // Later turns send the figure's details again, but not its image.
    await say(panel, "Thanks.");
    await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: Thanks.");
    const later = requests[2].messages.map(({ content }) => content).join("\n");
    expect(later).toContain("Caption: Map of the sites");
    expect(later).toContain("You saw the image in this step");
    expect(later).not.toContain("[image ");
  } finally {
    await rm(`${workspace}/${asset}`, { force: true });
  }
});

test("searches the library by words, best match first", async ({ page, request }) => {
  const panel = await open(page, request, undefined, undefined, (snapshot) => {
    snapshot.references.push(
      { id: "naps", type: "article-journal", title: "Napping in the elderly", DOI: "10.1000/naps", author: [{ family: "Lee" }] },
      { id: "both", type: "article-journal", title: "Sleep of elderly people", abstract: "Memory was tested.", author: [{ family: "Costa" }] },
      ...Array.from({ length: 100 }, (_, index) => ({ id: `other${index}`, type: "book", title: `Unrelated volume ${index}` })));
  });
  await say(panel, "Search the library.");
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toContainText("Searched.");
  const results = requests[1].messages[2].content;
  // The words needn't be side by side, and the reference with both comes first.
  expect(results).toMatch(/2 of the 103 references match “sleep elderly”, best match first:\n- \[both\].*\n- \[naps\]/u);
  // A typing mistake finds the word, here in an abstract the library has.
  expect(results).toMatch(/1 of the 103 references match “memroy”, best match first:\n- \[both\]/u);
  expect(results).toMatch(/match “Zylberfeld, 2021”, best match first:\n- \[zylberfeld2021\]/u);
  expect(results).toMatch(/1 of the 103 references match “10\.1000\/naps”, best match first:\n- \[naps\]/u);
  expect(results).toContain("0 of the 103 references match “zebra”");
  // A library longer than a list is read in parts.
  expect(results).toMatch(/The library has 103 references; numbers 101 to 103:\n- \[other97\]/u);
});

test("reads the abstracts of references, from the library or looked up", async ({ page, request }) => {
  const asked: string[] = [];
  await page.route("**/api/references/abstract?**", (route) => {
    asked.push(new URL(route.request().url()).search);
    return route.fulfill({ json: { abstract: "AIM: Drift was small.", source: "PubMed" } });
  });
  const panel = await open(page, request, undefined, undefined, (snapshot) => {
    Object.assign(snapshot.references[0], { PMID: "123456", DOI: "10.1000/drift" });
    snapshot.references.push({ id: "stored", type: "book", title: "Kept", abstract: "<p>Its own abstract.</p>" }, { id: "bare", type: "book", title: "Bare" });
  });
  await say(panel, "Check the citation.");
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  await expect(answer).toContainText("The abstract supports it.");
  await expect(answer.getByRole("list", { name: "What it did" })).toContainText("Read 4 abstracts");
  const results = requests[1].messages[2].content;
  expect(results).toContain("[zylberfeld2021] Zylberfeld (2021). A secret reference title\nAbstract, from PubMed: AIM: Drift was small.");
  expect(results).toContain("[stored] no authors (n.d.). Kept\nAbstract, from the library: Its own abstract.");
  expect(results).toContain("No abstract: the library has none, and no PMID or DOI to look it up by.");
  expect(results).toContain("[nobody] There is no reference with this id.");
  // Only what the library doesn't have is looked up.
  expect(asked).toEqual(["?pmid=123456&doi=10.1000%2Fdrift"]);
});

test("finds papers in PubMed and suggests them for the library, which only the author adds to", async ({ page, request }) => {
  const paper = (pmid: string, title: string) => ({ id: `pmid:${pmid}`, type: "article-journal", PMID: pmid, title, URL: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    author: [{ family: "Okafor", given: "N." }], issued: { "date-parts": [[2022]] }, "container-title": "J Drift" });
  const searches: string[] = [];
  await page.route("**/api/references/pubmed?**", (route) => {
    const query = new URL(route.request().url()).searchParams.get("q") ?? "";
    searches.push(query);
    return route.fulfill({ json: { references: query.startsWith("pmid:") ? [] : [paper("111", "Drift in cohorts"), paper("222", "More drift"), paper("333", "A secret reference title")] } });
  });
  await page.route("**/api/references/abstract?**", (route) => route.fulfill({ json: { abstract: "Drift is common.", source: "PubMed" } }));
  const panel = await open(page, request, undefined, undefined, (snapshot) => { Object.assign(snapshot.references[0], { PMID: "333" }); });
  await say(panel, "Find evidence.");
  const answer = panel.getByRole("listitem", { name: "AI answer" }).first();
  await expect(answer).toContainText("Two papers fit.");
  await expect(answer.getByRole("list", { name: "What it did" })).toContainText("Searched PubMed for “measurement drift cohort”");
  const results = requests.map(({ messages }) => messages.at(-1)?.content ?? "");
  expect(results[1]).toContain("- [pmid:111] Okafor (2022). Drift in cohorts In: J Drift.");
  expect(results[1]).toContain("Already in the library as [zylberfeld2021].");
  expect(results[2]).toContain("[pmid:111] Okafor (2022). Drift in cohorts\nAbstract, from PubMed: Drift is common.");
  // Only papers PubMed has, once, and not one already in the library.
  expect(results[3]).toContain("- [pmid:333] Not suggested: it is already in the library. Cite it as [@zylberfeld2021].");
  expect(results[3]).toContain("- [pmid:999] Not suggested: PubMed has no such paper.");
  expect(results[3]).toContain("- [smith2020] Not suggested: give an id from search_pubmed");
  expect(results[3]).toContain("- [pmid:111] Already suggested in this answer.");
  expect(searches).toEqual(["measurement drift cohort", "pmid:999"]);

  const cards = answer.getByRole("list", { name: "Suggested references" }).getByRole("listitem");
  await expect(cards).toHaveCount(2);
  const library = async () => ((await (await request.get("/api/manuscript")).json()).references as { id: string }[]).map(({ id }) => id);
  expect(await library()).toEqual(["zylberfeld2021"]);
  await expect(cards.first()).toContainText("Supports the drift claim.");
  await expect(cards.first().getByRole("link", { name: "PubMed" })).toHaveAttribute("href", "https://pubmed.ncbi.nlm.nih.gov/111/");
  await cards.first().getByRole("button", { name: "Add to library" }).click();
  await expect(cards.first()).toContainText("In your library");
  await cards.last().getByRole("button", { name: "Ignore" }).click();
  await expect(cards.last()).toContainText("Ignored");
  await expect.poll(library).toEqual(["zylberfeld2021", "pmid:111"]);

  // The next message says what became of them, once.
  await say(panel, "Thanks.");
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: Thanks.");
  const told = requests.at(-1)?.messages.at(-1)?.content ?? "";
  expect(told).toContain("- [pmid:111] “Drift in cohorts”: in the library now. Cite it as [@pmid:111].");
  expect(told).toContain("- [pmid:222] “More drift”: ignored.");
  await say(panel, "Thanks again.");
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: Thanks again.");
  expect(requests.at(-1)?.messages.at(-1)?.content).not.toContain("references you suggested");

  // Reopened from the history, the cards still say what became of them.
  await page.waitForTimeout(600);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Manuscript" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+j");
  await panel.getByRole("button", { name: "History" }).click();
  await panel.getByRole("button", { name: /^Find evidence/u }).click();
  await expect(cards.first()).toContainText("In your library");
  await expect(cards.last()).toContainText("Ignored");
});

test("suggests reference notes, with new papers and on the library's own, which only the author adds", async ({ page, request }) => {
  await page.route("**/api/references/pubmed?**", (route) => route.fulfill({ json: { references: ["111", "222"].map((pmid) => (
    { id: `pmid:${pmid}`, type: "article-journal", PMID: pmid, title: `Paper ${pmid}`, author: [{ family: "Okafor" }] })) } }));
  const mine = { ...newNote("note-private", manuscript().references[0]), document: { type: "doc", content: [{ type: "paragraph", content: [text("Private thought on Lisbon.")] }] } };
  await writeFile(`${workspace}/reference-notes.json`, JSON.stringify({ version: 1, notes: [mine] }));
  const saved = async () => (await (await request.get("/api/reference-notes")).json()).notes as { referenceId: string; document: object }[];
  try {
    const panel = await open(page, request);
    await say(panel, "Explore the literature.");
    const answer = panel.getByRole("listitem", { name: "AI answer" }).first();
    await expect(answer).toContainText("Here is what I found.");
    const told = requests[2].messages.at(-1)?.content ?? "";
    expect(told).toContain("- [pmid:111] Suggested with its note, for the author to add or ignore.");
    expect(told).toMatch(/\[pmid:222\] Suggested, for the author.*Its note was left out: .*nobody/u);
    // Without permission the model learns that there is a note, not what it says, and can't change it.
    expect(told).toContain("They already have a note on this reference; yours would go at its end.");
    expect(told).toContain("Not suggested: there is no reference with this id in the library.");
    expect(told).toContain("Not suggested: The author does not share their reference notes.");
    expect(JSON.stringify(requests)).not.toContain("Private thought");
    expect(await saved()).toHaveLength(1);

    const paper = answer.getByRole("listitem", { name: "Suggested reference: Paper 111" });
    await expect(paper).toContainText("Why: compares with (Zylberfeld, 2021).");
    await expect(paper).toContainText("Check Section 2");
    await paper.getByRole("button", { name: "Add with note" }).click();
    await expect(paper).toContainText("In your library and notes");
    const own = answer.getByRole("listitem", { name: /^Suggested note/u });
    await expect(own).toHaveCount(1);
    await expect(own).toContainText("Addition to your note");
    await own.getByRole("button", { name: "Add note" }).click();
    await expect(own).toContainText("In your notes");
    const notes = await saved();
    expect(notes.map(({ referenceId }) => referenceId)).toEqual(["zylberfeld2021", "pmid:111"]);
    expect(JSON.stringify(notes[0].document)).toMatch(/Private thought on Lisbon\..*From AI, .*Its drift estimate could anchor/u);
    expect(JSON.stringify(notes[1].document)).toMatch(/"targetId":"sec-methods"/u);

    // Allowed to read them, it can change a passage; the next message says what became of the suggestions.
    await panel.getByRole("button", { name: "More" }).click();
    await panel.getByRole("menuitemcheckbox").click();
    await say(panel, "Correct my note.");
    await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("Corrected.");
    expect(requests[3].messages.at(-1)?.content).toContain("What the author did with the notes you suggested:\n- On [pmid:111]: added to their notes.\n- On [zylberfeld2021]: added to their notes.");
    const change = panel.getByRole("listitem", { name: "AI answer" }).last().getByRole("listitem", { name: /^Suggested note/u });
    await expect(change.locator("del")).toHaveText("Lisbon");
    await change.getByRole("button", { name: "Accept" }).click();
    await expect(change).toContainText("In your notes");
    expect(JSON.stringify((await saved())[0].document)).toContain("Private thought on Porto.");

    // Permission taken back, the passage it quoted from the note is no longer sent either.
    expect(JSON.stringify(requests[4])).toContain("Lisbon");
    await panel.getByRole("button", { name: "More" }).click();
    await panel.getByRole("menuitemcheckbox").click();
    await say(panel, "Thanks.");
    await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: Thanks.");
    expect(JSON.stringify(requests[5])).not.toContain("Lisbon");

    await panel.getByRole("listitem", { name: /^Suggested note/u }).last().getByRole("button", { name: "Open note" }).click();
    await expect(page.locator(".notes-canvas")).toContainText("Private thought on Porto.");
    await expect(page.locator(".notes-canvas")).toContainText("compares with (Zylberfeld, 2021)");
  } finally {
    await page.goto("about:blank");
    await rm(`${workspace}/reference-notes.json`, { force: true });
  }
});

test("reads the reference notes only while the author allows it", async ({ page, request }) => {
  const document = { type: "doc", content: [{ type: "paragraph", content: [text("Private thought on Lisbon, see "),
    { type: "crossReference", attrs: { targetId: "sec-methods" } }, text(" and "), { type: "citation", attrs: { items: [{ referenceId: "zylberfeld2021" }] } }] }] };
  const note = { ...newNote("note-private", manuscript().references[0]), document };
  await writeFile(`${workspace}/reference-notes.json`, JSON.stringify({ version: 1, notes: [note] }));
  try {
    const panel = await open(page, request);
    // Off to begin with: the tool isn't offered, and a model that calls it anyway gets nothing.
    await say(panel, "Use my notes.");
    await expect(panel.getByRole("listitem", { name: "AI answer" })).toContainText("Used your notes.");
    expect(requests[0].offered).not.toContain("read_reference_notes");
    expect(requests[0].offered).toContain("get_abstracts");
    expect(JSON.stringify(requests)).not.toContain("Private thought");
    expect(requests[1].messages[2].content).toMatch(/The author does not share their reference notes\..*Steps left: \d+/su);

    const share = async () => {
      await panel.getByRole("button", { name: "More" }).click();
      await panel.getByRole("menuitemcheckbox", { name: /Let AI read my reference notes/u }).click();
    };
    await share();
    await expect(panel).toContainText("It can read your reference notes.");
    await say(panel, "Use my notes.");
    await expect(panel.getByRole("listitem", { name: "AI answer" })).toHaveCount(2);
    await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("Used your notes.");
    expect(requests[2].offered).toContain("read_reference_notes");
    const read = requests[3].messages.at(-1)?.content ?? "";
    expect(read).toContain("Private thought on Lisbon, see Section 2 and [@zylberfeld2021]");
    expect(read).toContain("1 of the 1 notes match “lisbon”");

    // Taken back: what was read before is no longer sent either.
    await share();
    await expect(panel).not.toContainText("It can read your reference notes.");
    await say(panel, "Thanks.");
    await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: Thanks.");
    expect(requests[4].offered).not.toContain("read_reference_notes");
    expect(JSON.stringify(requests[4])).not.toContain("Private thought");

    // The choice is kept for this document.
    await share();
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Manuscript" })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Alt+j");
    await expect(panel).toContainText("It can read your reference notes.");
  } finally {
    await rm(`${workspace}/reference-notes.json`, { force: true });
  }
});

test("places an edit in the paragraph the model names when its words appear twice", async ({ page, request }) => {
  const asset = await uploadFigure(request);
  try {
    const panel = await open(page, request, undefined, undefined, withResults(asset));
    await say(panel, "Fix the inland drift.");
    await expect(panel.getByRole("listitem", { name: "AI answer" })).toContainText("Strengthened the inland finding.");
    const manuscriptText = page.getByRole("textbox", { name: "Manuscript" });
    await expect(manuscriptText.locator("p", { hasText: "Inland" }).locator("[data-ai-suggestion]").first()).toBeVisible();
    await expect(manuscriptText.locator("p", { hasText: "At the coast" }).locator("[data-ai-suggestion]")).toHaveCount(0);
    expect(requests).toHaveLength(3);
  } finally {
    await rm(`${workspace}/${asset}`, { force: true });
  }
});

test("keeps what the tools did when a later step fails", async ({ page, request }) => {
  const panel = await open(page, request);
  await say(panel, "Fail midway.");
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  await expect(answer).toContainText("I stopped before finishing:");
  await expect(answer).toContainText("the request broke");
  await expect(answer).toContainText("What I did before that stays.");
  // The edit it proposed before the failure is still in the text.
  await expect.poll(() => suggestionCount(page)).toBe(1);

  // The next message carries on, and the model is told how the last answer ended.
  await say(panel, "Thanks.");
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: Thanks.");
  const history = requests.at(-1)?.messages.map(({ content }) => content).join("\n") ?? "";
  expect(history).toContain("[This answer stopped early because of an error:");
  expect(history).toContain("Before that, you did this: Suggested edit 1.");
});

test("chats about a manuscript with no text yet", async ({ page, request }) => {
  const panel = await open(page, request, undefined, undefined, (snapshot) => { snapshot.document.content = [{ type: "paragraph" }]; });
  // A new chat on an empty manuscript offers to start one; a request that needs the author's notes waits in the box.
  await expect(panel.getByRole("heading", { name: "Let's start your manuscript" })).toBeVisible();
  const suggestions = panel.getByRole("list", { name: "Suggestions" });
  await expect(suggestions.getByRole("button", { name: /^Outline a manuscript/u })).toBeVisible();
  await expect(suggestions.getByRole("button", { name: /^Proofread/u })).toHaveCount(0);
  await suggestions.getByRole("button", { name: /^Draft from my notes/u }).click();
  await expect(panel.getByRole("textbox", { name: "Message" })).toHaveValue(/Notes:\n$/u);
  await expect(panel.getByRole("textbox", { name: "Message" })).toBeFocused();
  expect(requests).toHaveLength(0);
  await say(panel, "Help me plan the introduction.");
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toContainText("You said: Help me plan the introduction.");
  expect(requests[0].messages[0].content).toContain("The manuscript has no text yet.");
  await expect(panel.getByText("to discuss")).toHaveCount(0);
});

test("starts a new chat from a suggestion, sends the selection with it, and is the one AI entry in the menus", async ({ page, request }) => {
  const panel = await open(page, request);
  // The AI menu holds the chat and its settings, nothing else.
  await panel.getByRole("button", { name: "Close" }).click();
  await openMenu(page, "AI");
  await expect(page.getByRole("menu").getByRole("menuitemcheckbox")).toHaveText([/^Chat with AI/u]);
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([/^AI connections/u, /^Dictation/u, /^AI usage in this document/u]);
  await page.keyboard.press("Escape");

  // Right-clicking selected text asks the chat about it, with the selection shown above the box.
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.getByText("showed, the effect").dblclick();
  await editor.getByText("showed, the effect").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ask AI about this" }).click();
  await expect(panel).toBeVisible();
  await expect(panel.getByText(/Selection · \d+ words?/u)).toBeVisible();
  await expect(panel.getByRole("heading", { name: "How can I help with your manuscript?" })).toBeVisible();
  const suggestions = panel.getByRole("list", { name: "Suggestions" });
  await expect(suggestions.getByRole("button", { name: /^Improve the selection/u })).toBeVisible();
  await expect(suggestions.getByRole("button", { name: /^Review as a peer reviewer/u })).toBeVisible();

  // A suggestion is sent as it is, and the greeting gives way to the conversation.
  await suggestions.getByRole("button", { name: /^Proofread/u }).click();
  await expect(panel.getByRole("listitem", { name: "Your message" })).toContainText("Proofread the manuscript for spelling, grammar and punctuation.");
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toBeVisible();
  await expect(panel.getByRole("list", { name: "Suggestions" })).toHaveCount(0);
  expect(requests[0].messages[0].content).toContain("Proofread the manuscript");
  // The header names the chat by its first message.
  await expect(panel.getByRole("heading", { name: /^Proofread the manuscript/u })).toBeVisible();

  // The ⋯ menu leads to the connections.
  await panel.getByRole("button", { name: "More" }).click();
  await panel.getByRole("menuitem", { name: "AI connections…" }).click();
  await expect(page.getByRole("dialog", { name: "AI connections" })).toBeVisible();
});

test("proposes changes to the title and abstract, shown under them, to accept or ignore there or in the chat", async ({ page, request }) => {
  const panel = await open(page, request);
  await say(panel, "Sharpen the title and abstract.");
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toContainText("A sharper title and abstract.");
  // The model is told which fields it may change, and why its wrong calls were not placed.
  const results = requests.at(-1)?.messages.map(({ content }) => content).join("\n") ?? "";
  expect(results).toContain("- title: the manuscript's title, one line of plain text (plain text)");
  expect(results).toContain("Placed as suggested edit 1 to the title");
  expect(results).toContain("Not placed: the title is plain text: write it without citations, cross-references or footnotes.");
  expect(results).toContain("Not placed: there is no field “keywords”. The fields: body, title, abstract.");
  expect(results).toContain("Not placed: that field already has text: change it with propose_edit");

  // Each shows under its field, and as a card in the chat, marked with the field.
  const titleSuggestions = page.getByRole("list", { name: "Suggested changes to the title" });
  const abstractSuggestions = page.getByRole("list", { name: "Suggested changes to the abstract" });
  await expect(titleSuggestions).toContainText("Measurement drift across three sites");
  await expect(abstractSuggestions).toContainText("three hospital sites");
  const cards = panel.getByRole("list", { name: "Suggested edits" }).getByRole("listitem");
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("Title");
  await expect(cards.nth(1)).toContainText("Abstract");

  // Showing one selects its text in the field.
  await cards.first().getByRole("button", { name: /Drift across sites/u }).click();
  const title = page.getByRole("textbox", { name: "Title" });
  await expect(title).toBeFocused();
  expect(await title.evaluate((input: HTMLTextAreaElement) => input.value.slice(input.selectionStart, input.selectionEnd))).toBe("Drift across sites");

  // Accepted under the field, the chat's card says so; the abstract's, edited first, drops out.
  await titleSuggestions.getByRole("button", { name: "Accept" }).click();
  await expect(title).toHaveValue("Measurement drift across three sites");
  await expect(titleSuggestions).toHaveCount(0);
  await expect(cards.first()).toContainText("Accepted");
  const abstract = page.getByRole("textbox", { name: "Abstract" });
  await abstract.fill("We measured drift at three clinics.");
  await expect(abstractSuggestions).toHaveCount(0);
  await expect(cards.nth(1)).toContainText("Dropped: the text it changes was edited");
  await expect.poll(async () => (await (await request.get("/api/manuscript")).json()).metadata.title).toBe("Measurement drift across three sites");

  // An empty title is filled, and ignored in the chat it goes from under the field.
  await title.fill("");
  await say(panel, "Name it.");
  await expect(titleSuggestions).toContainText("Drift in multi-site studies");
  await panel.getByRole("listitem", { name: "AI answer" }).last().getByRole("button", { name: "Ignore" }).click();
  await expect(titleSuggestions).toHaveCount(0);
  await expect(title).toHaveValue("");
  // The next message tells the model what became of its edits.
  await say(panel, "Name it.");
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toHaveCount(3);
  const told = requests.at(-1)?.messages.map(({ content }) => content).join("\n") ?? "";
  expect(told).toContain("Your answer 1, edit 1: accepted.");
  expect(told).toContain("Your answer 1, edit 2: no longer in the text");
  expect(told).toContain("Your answer 2, edit 1: ignored.");
  await page.getByRole("list", { name: "Suggested changes to the title" }).getByRole("button", { name: "Accept" }).click();
  await expect(title).toHaveValue("Drift in multi-site studies");
});

test("the model sees the title and abstract as they are now, changed during its answer or between messages", async ({ page, request }) => {
  // Tall enough that the suggestions under the abstract fit in view.
  await page.setViewportSize({ width: 1280, height: 1000 });
  const panel = await open(page, request);
  const title = page.getByRole("textbox", { name: "Title" });
  const abstract = page.getByRole("textbox", { name: "Abstract" });
  const answers = panel.getByRole("listitem", { name: "AI answer" });
  const last = (start: string) => [...(requests.at(-1)?.messages ?? [])].reverse().find(({ content }) => content.startsWith(start))?.content ?? "";
  /** Sends a message, and does something before the model responds to it. */
  const during = async (message: string, work: () => Promise<void>) => {
    let release = () => {};
    gate = new Promise((done) => { release = done; });
    const before = requests.length;
    try {
      await say(panel, message);
      await expect.poll(() => requests.length).toBe(before + 1);
      await work();
    } finally {
      gate = null;
      release();
    }
  };
  await say(panel, "Sharpen the title and abstract.");
  await expect(answers).toHaveCount(1);

  // A suggestion accepted and a field edited while the model works: its tool reads both as they are now.
  await during("Read the abstract.", async () => {
    await page.getByRole("list", { name: "Suggested changes to the abstract" }).getByRole("button", { name: "Accept" }).click();
    await expect(abstract).toHaveValue("We measured drift at three hospital sites.");
    await title.fill("Drift in hospitals");
  });
  await expect(answers).toHaveCount(2);
  expect(last("[result")).toContain("Title: Drift in hospitals\n");
  expect(last("[result")).toContain("Abstract: We measured drift at three hospital sites.\n");
  expect(last("[result")).toContain("7 in the abstract, 3 in the title.");

  // It has read them, so the next message does not report them; an edit made during that answer, unread, comes with the one after.
  await during("Carry on.", async () => {
    await abstract.fill("We measured drift at four sites.");
    // The main text too.
    await page.getByRole("textbox", { name: "Manuscript" }).getByText("showed, the effect").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Very small.");
  });
  await expect(answers).toHaveCount(3);
  expect(last("<context>")).not.toContain("changed since you last saw it");
  await say(panel, "And now?");
  await expect(answers).toHaveCount(4);
  expect(last("<context>")).toContain("The abstract changed since you last saw it");
  expect(last("<context>")).toContain("Now: “We measured drift at four sites.”");
  expect(last("<context>")).not.toContain("The title changed");
  expect(last("<context>")).toMatch(/- ¶\d+ changed\. Now: “As .*Very small\..*”/u);

  // Edited between messages, each is told once.
  await title.fill("Drift at four sites");
  await abstract.fill("");
  await say(panel, "What changed?");
  await expect(answers).toHaveCount(5);
  expect(last("<context>")).toContain("The title changed since you last saw it");
  expect(last("<context>")).toContain("Now: “Drift at four sites”");
  expect(last("<context>")).toMatch(/The abstract changed since you last saw it .* It is now empty\./u);
  await say(panel, "Once more.");
  await expect(answers).toHaveCount(6);
  expect(last("<context>")).not.toContain("changed since you last saw it");
  expect(last("<context>")).not.toContain("The manuscript changed");
});

test("the shortcut puts the cursor in the message box, with the chat closed, open or showing its history", async ({ page, request }) => {
  const panel = await open(page, request);
  const box = panel.getByRole("textbox", { name: "Message" });
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await expect(box).toBeFocused();
  await page.keyboard.type("Half a question");
  await editor.getByText("showed, the effect").click();
  await expect(box).not.toBeFocused();
  await page.keyboard.press("ControlOrMeta+Alt+j");
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("Half a question");
  await panel.getByRole("button", { name: "History" }).click();
  await editor.getByText("showed, the effect").click();
  await page.keyboard.press("ControlOrMeta+Alt+j");
  await expect(box).toBeFocused();
  // From the menu too.
  await panel.getByRole("button", { name: "Close" }).click();
  await openMenu(page, "AI");
  await page.getByRole("menuitemcheckbox", { name: "Chat with AI" }).click();
  await expect(box).toBeFocused();
});

test("opens on a new chat each time, keeping the last one's suggestions and any answer still being written", async ({ page, request }) => {
  const panel = await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  const questions = panel.getByRole("listitem", { name: "Your message" });
  const reopen = async () => {
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(panel).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+Alt+j");
    await expect(panel).toBeVisible();
  };
  await say(panel, "Tighten the methods.");
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toContainText("Two changes make the methods tighter.");
  // Closed at once, before the usual moment to save.
  await reopen();
  await expect(panel.getByRole("heading", { name: "New chat" })).toBeVisible();
  await expect(questions).toHaveCount(0);
  await expect.poll(() => suggestionCount(page)).toBe(2);

  // One is accepted in the text meanwhile; the chat reopened from the history knows, and still offers the other.
  await editor.getByText("The results were").click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Change to/u }).click();
  await expect(editor).toContainText("Results were consistent across all three sites.");
  await panel.getByRole("button", { name: "History" }).click();
  await panel.getByRole("button", { name: /^Tighten the methods\./u }).click();
  await expect(questions).toHaveText(["Tighten the methods."]);
  const cards = panel.getByRole("listitem", { name: /^Suggested edit/u });
  await expect(cards.first()).toContainText("Accepted");
  await cards.nth(1).getByRole("button", { name: "Accept" }).click();
  await expect(editor).toContainText("The effect was small, as (Zylberfeld, 2021) showed.");

  // An answer under way is not stopped by closing the panel, and is there on opening it.
  let release = () => {};
  gate = new Promise((done) => { release = done; });
  try {
    await say(panel, "Still there?");
    await expect(panel.getByRole("button", { name: "Stop" })).toBeVisible();
    await reopen();
    await expect(questions).toHaveCount(2);
  } finally {
    gate = null;
    release();
  }
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: Still there?");
  // Done, it gives way to a new chat the next time.
  await reopen();
  await expect(questions).toHaveCount(0);
});

test("the model under the box follows the default connection, and switches connection and model from the chat", async ({ page, request }) => {
  const panel = await open(page, request);
  const picker = panel.getByRole("button", { name: "claude-opus-5-5" });
  await expect(picker).toBeVisible();
  const local = await request.post("/api/ai/connections", { data: { name: "Ollama", provider: "ollama", baseUrl: `${base}/ollama`, model: "qwen3:8b" } });
  const { id: ollama } = await local.json() as { id: string };

  // Made the default in AI connections, the chat follows at once.
  await openMenu(page, "AI");
  await page.getByRole("menuitem", { name: "AI connections…" }).click();
  const dialog = page.getByRole("dialog", { name: "AI connections" });
  await dialog.getByRole("listitem").filter({ hasText: "Ollama" }).getByRole("button", { name: "Make default" }).click();
  await expect(panel.getByRole("button", { name: "qwen3:8b" })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();

  // The menu lists the connections and the default one's models, newest first. Escape right after opening it
  // closes the menu only.
  const menu = panel.getByRole("menu", { name: "Connection and model" });
  await panel.getByRole("button", { name: "qwen3:8b" }).click();
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "qwen3:8b" }).click();
  await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveText(["Ollamaqwen3:8b", "qwen3:8b"]);
  await expect(menu.getByRole("menuitemradio")).toHaveText(["Claudeclaude-opus-5-5", "Ollamaqwen3:8b", "llama4:latest", "qwen3:8b"]);
  await menu.getByRole("menuitemradio", { name: "llama4:latest" }).click();
  await expect(panel.getByRole("button", { name: "llama4:latest" })).toBeVisible();
  expect((await (await request.get("/api/ai/connections")).json()).connections.find(({ id }: { id: string }) => id === ollama).model).toBe("llama4:latest");

  // Back to Claude, and to another of its models; Escape closes the menu and leaves the chat open.
  await menu.getByRole("menuitemradio", { name: /^Claude/u }).click();
  await expect(menu.getByRole("menuitemradio", { name: "Claude Sonnet 5.5" })).toBeVisible();
  await menu.getByRole("menuitemradio", { name: "Claude Sonnet 5.5" }).click();
  await expect(panel.getByRole("button", { name: "claude-sonnet-5-5" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("button", { name: "claude-sonnet-5-5" })).toBeFocused();

  // The next message goes to the chosen model.
  await say(panel, "Hello there.");
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toBeVisible();
});

/** Selects `text` inside `scope`, as a drag with the mouse would, and lets go. */
async function select(scope: ReturnType<Page["getByRole"]>, text: string) {
  await scope.evaluate((element, wanted) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent?.indexOf(wanted) ?? -1;
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + wanted.length);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      return;
    }
    throw new Error(`“${wanted}” is not there`);
  }, text);
}

test("quotes parts of an answer, each with a comment, in the next message", async ({ page, request }) => {
  const panel = await open(page, request);
  await say(panel, "Tighten the methods.");
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  await expect(answer).toContainText("Two changes make the methods tighter.");

  // Selecting part of an answer offers to quote it; the quote waits above the box for a comment.
  await select(answer, "Two changes");
  await panel.getByRole("button", { name: "Quote", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Quote", exact: true })).toHaveCount(0);
  const quotes = panel.getByRole("list", { name: "Quotes" });
  await expect(quotes.getByRole("listitem")).toHaveCount(1);
  const comment = panel.getByRole("textbox", { name: "Your comment on “Two changes”" });
  await expect(comment).toBeFocused();
  await comment.fill("Why only two?");

  // A second quote, then one removed, and a third kept without a comment.
  await select(answer, "methods tighter");
  await panel.getByRole("button", { name: "Quote", exact: true }).click();
  await expect(panel.getByRole("textbox", { name: "Your comment on “methods tighter”" })).toBeFocused();
  await select(answer, "tighter.");
  await panel.getByRole("button", { name: "Quote", exact: true }).click();
  await expect(quotes.getByRole("listitem")).toHaveCount(3);
  await panel.getByRole("button", { name: "Remove the quote “tighter.”" }).click();
  await panel.getByRole("textbox", { name: "Your comment on “methods tighter”" }).fill("Which ones?");
  await panel.getByRole("textbox", { name: "Message" }).fill("And keep it short.");
  await panel.getByRole("textbox", { name: "Message" }).press("Enter");

  // The model gets each quote, then its comment, then the rest; the bubble sets the quotes apart.
  await expect(answer.last()).toContainText("You said:");
  expect(requests.at(-1)?.messages.at(-1)?.content).toContain("> Two changes\n\nWhy only two?\n\n> methods tighter\n\nWhich ones?\n\nAnd keep it short.");
  const asked = panel.getByRole("listitem", { name: "Your message" }).last();
  await expect(asked.locator("blockquote")).toHaveText(["Two changes", "methods tighter"]);
  await expect(asked).toContainText("Why only two?");
  await expect(panel.getByRole("list", { name: "Quotes" })).toHaveCount(0);

  // Only answers can be quoted, not the author's own messages.
  await select(asked, "Why only two?");
  await expect(panel.getByRole("button", { name: "Quote", exact: true })).toHaveCount(0);
});

test("saves each chat in the workspace, and reopens or deletes it from the history", async ({ page, request }) => {
  const panel = await open(page, request);
  await say(panel, "Tighten the methods.");
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toContainText("Two changes make the methods tighter.");

  // It is saved in the workspace's chats folder, with the tool steps and without images.
  await expect.poll(async () => (await (await request.get("/api/chats")).json()).chats.length).toBe(1);
  const [summary] = (await (await request.get("/api/chats")).json()).chats as { id: string; title: string; messages: number }[];
  expect(summary).toMatchObject({ title: "Tighten the methods.", messages: 2 });
  const saved = JSON.parse(await readFile(`${workspace}/chats/${summary.id}.json`, "utf8")) as { messages: { steps?: unknown[] }[] };
  expect(saved.messages[1].steps?.length).toBe(2);

  // A new chat leaves it in the history; opening it brings back the conversation to carry on.
  await panel.getByRole("button", { name: "New chat" }).click();
  await say(panel, "A second question.");
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toContainText("You said: A second question.");
  await panel.getByRole("button", { name: "History" }).click();
  // The history takes the panel's place: the conversation and the box go until a chat is chosen, or Back.
  await expect(panel.getByRole("heading", { name: "Chats" })).toBeVisible();
  await expect(panel.getByRole("textbox", { name: "Message" })).toHaveCount(0);
  await expect(panel.getByRole("list", { name: "Conversation" })).toHaveCount(0);
  const history = panel.getByRole("list", { name: "Saved chats" });
  await expect(history.getByRole("heading", { name: "Today" })).toBeVisible();
  await expect(history.getByRole("button", { name: /^(A second question\.|Tighten the methods\.)/u })).toHaveCount(2);
  // Search narrows the list by title; Escape goes back to the chat.
  await panel.getByRole("searchbox", { name: "Search chats" }).fill("tighten");
  await expect(history.getByRole("button", { name: /^(A second question\.|Tighten the methods\.)/u })).toHaveCount(1);
  await panel.getByRole("searchbox", { name: "Search chats" }).fill("nothing like it");
  await expect(panel.getByText("No chat title matches “nothing like it”.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel.getByRole("listitem", { name: "Your message" })).toHaveText(["A second question."]);
  await panel.getByRole("button", { name: "History" }).click();
  await history.getByRole("button", { name: /^Tighten the methods\./u }).click();
  await expect(panel.getByRole("listitem", { name: "Your message" })).toHaveText(["Tighten the methods."]);
  await expect(panel.getByRole("listitem", { name: "AI answer" })).toContainText("Two changes make the methods tighter.");
  await say(panel, "And now?");
  await expect(panel.getByRole("listitem", { name: "AI answer" }).last()).toContainText("You said: And now?");
  // The model gets the reopened conversation as it was, tool steps included.
  expect(requests.at(-1)?.messages.map(({ role }) => role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
  // It is told the manuscript may have changed while the chat was closed, and its old edits are not in the text.
  expect(requests.at(-1)?.messages.at(-1)?.content).toContain("This chat was reopened, so what changed in the manuscript since your last answer is not known.");
  expect(requests.at(-1)?.messages.at(-1)?.content).toMatch(/Your answer 1, edit 1: no longer in the text/u);
  await expect.poll(async () => JSON.parse(await readFile(`${workspace}/chats/${summary.id}.json`, "utf8")).messages.length).toBe(4);

  // Deleting asks first, then removes the file; deleting the open chat starts a new one.
  await panel.getByRole("button", { name: "History" }).click();
  page.once("dialog", (dialog) => void dialog.accept());
  await panel.getByRole("button", { name: "Delete the chat “Tighten the methods.”" }).click();
  await expect.poll(async () => (await (await request.get("/api/chats")).json()).chats.map(({ title }: { title: string }) => title)).toEqual(["A second question."]);
  await panel.getByRole("button", { name: "Back to the chat" }).click();
  await expect(panel.getByRole("heading", { name: "New chat" })).toBeVisible();
  await expect(panel.getByRole("listitem", { name: "Your message" })).toHaveCount(0);
});

test("resizes the chat panel by dragging its edge or with the keyboard, and keeps the width", async ({ page, request }) => {
  const panel = await open(page, request);
  const handle = panel.getByRole("separator", { name: "Resize the chat" });
  const before = (await panel.boundingBox())?.width ?? 0;
  const box = await handle.boundingBox();
  if (!box) throw new Error("No resize handle");
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 200, box.y + 200, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await panel.boundingBox())?.width ?? 0)).toBe(Math.round(before + 200));
  // The page keeps clear of the wider panel.
  expect(await page.evaluate(() => (document.querySelector(".canvas")?.getBoundingClientRect().right ?? Number.NaN) <= (document.querySelector(".chat-panel")?.getBoundingClientRect().left ?? 0))).toBe(true);

  await handle.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Math.round((await panel.boundingBox())?.width ?? 0)).toBe(Math.round(before + 184));
  // Too narrow is not allowed, and the width is kept for next time.
  for (let press = 0; press < 20; press++) await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(async () => Math.round((await panel.boundingBox())?.width ?? 0)).toBe(320);
  await page.reload();
  await page.getByRole("textbox", { name: "Manuscript" }).getByText("showed, the effect").click();
  await page.keyboard.press("ControlOrMeta+Alt+j");
  await expect.poll(async () => Math.round((await page.getByRole("dialog", { name: "Chat with AI" }).boundingBox())?.width ?? 0)).toBe(320);
  await page.evaluate(() => localStorage.removeItem("scidoc-chat-width"));
});

test("drafts new sections in an empty manuscript as a suggested addition the author accepts", async ({ page, request }) => {
  const panel = await open(page, request, undefined, undefined, (snapshot) => { snapshot.document.content = [{ type: "paragraph" }]; });
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await say(panel, "Draft the introduction.");
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  await expect(answer).toContainText("Here is a first draft.");
  expect(requests[1].messages.at(-1)?.content).toContain("Placed as suggested edit 1 (2 headings and 2 paragraphs), for the author to accept or ignore.");
  // Nothing is in the text yet: the addition is a preview, with a card to accept or ignore it.
  const preview = editor.getByLabel("Suggested addition");
  await expect(preview.locator("h1")).toHaveText("Introduction");
  await expect(preview.locator("h2")).toHaveText("Aims");
  await expect(preview.locator("p")).toHaveText(["Drift is a known problem in multi-site studies.", "We ask how large it is."]);
  await expect(editor.locator("h1:not(.ai-suggestion-insert *)")).toHaveCount(0);
  const card = answer.getByRole("listitem", { name: "Suggested edit: A first draft." });
  await expect(card).toContainText("Add");
  await card.getByRole("button", { name: "Accept" }).click();
  await expect(preview).toHaveCount(0);
  await expect(editor.getByRole("heading")).toHaveText(["1 Introduction", "1.1 Aims"]);
  await expect(editor.locator("p").first()).toHaveText("Drift is a known problem in multi-site studies.");
  await expect(card).toContainText("Accepted");
});

test("an edit to existing text can add a cross-reference, a citation and formatting, linked once accepted", async ({ page, request }) => {
  const panel = await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await say(panel, "Link the methods.");
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  await expect(answer).toContainText("Linked.");
  // A label that doesn't exist is refused, with the reason, so the model can fix it.
  const results = requests[1].messages.at(-1)?.content ?? "";
  expect(results).toContain("Placed as suggested edit 1");
  expect(results).toContain("Not placed: There is nothing labelled “Appendix Z” to refer to.");
  // The card shows the new text as it will read, not the Markdown it was written in.
  const card = answer.getByRole("listitem", { name: /^Suggested edit/u });
  await expect(card.locator("ins")).toHaveText("The results were consistent across sites, as Section 2 and (Zylberfeld, 2021) show.");

  await card.getByRole("button", { name: "Accept" }).click();
  const changed = editor.locator("p", { hasText: "The results were" });
  await expect(changed).toContainText("as Section 2 and");
  await expect(changed.locator("em")).toHaveText("consistent");
  await expect(changed.locator("[data-cross-reference]")).toHaveAttribute("data-cross-reference", "sec-methods");
  await expect(changed.locator("[data-citation], .citation")).toHaveCount(1);
  await expect(changed).not.toContainText("[[");
});

/** Scrolls whatever scrolls `locator` as far down as it goes. */
async function scrollAway(locator: ReturnType<Page["locator"]>) {
  await locator.evaluate((element) => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (/auto|scroll/u.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) { parent.scrollTop = parent.scrollHeight; return; }
    }
    window.scrollTo(0, document.body.scrollHeight);
  });
}

test("clicking a suggested edit's card scrolls its text into view", async ({ page, request }) => {
  const panel = await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await say(panel, "Link the methods.");
  const card = panel.getByRole("listitem", { name: /^Suggested edit/u }).first();
  await expect(card).toBeVisible();
  await page.setViewportSize({ width: 1200, height: 360 });
  const target = editor.locator(".ai-suggestion").first();
  await page.evaluate(() => {
    const spacer = document.createElement("div");
    spacer.style.height = "2000px";
    document.querySelector(".ProseMirror")?.after(spacer);
  });
  await scrollAway(target);
  await expect(target).not.toBeInViewport();
  // Anywhere on the card does it, its reason included.
  await card.getByText("Link it.").click();
  await expect(target).toBeInViewport({ ratio: 1 });
});

test("adds new text after the paragraph the model names, only once the author accepts it", async ({ page, request }) => {
  const panel = await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  const before = await editor.textContent();
  await say(panel, "Add a limitation.");
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  await expect(answer).toContainText("Added a limitation.");
  const results = requests[1].messages.at(-1)?.content ?? "";
  expect(results).toContain("Placed as suggested edit 1 (1 paragraph)");
  expect(results).toContain("Not placed: there is no paragraph ¶99.");
  await expect(editor.getByLabel("Suggested addition")).toHaveText("Three sites may not be enough.");

  // A click on its card brings the whole addition into view, from wherever the page was.
  await page.setViewportSize({ width: 1200, height: 420 });
  const preview = editor.getByLabel("Suggested addition");
  await preview.evaluate((element) => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (/auto|scroll/u.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) { parent.scrollTop = parent.scrollHeight; return; }
    }
    window.scrollTo(0, document.body.scrollHeight);
  });
  await expect(preview).not.toBeInViewport({ ratio: 1 });
  await expect(answer.getByRole("button", { name: "Show in the text" })).toHaveCount(0);
  await answer.getByRole("listitem", { name: /^Suggested edit/u }).getByText("Say the limit.").click();
  await expect(preview).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1200, height: 900 });

  // Ignoring it leaves the text as it was.
  await answer.getByRole("button", { name: "Ignore" }).click();
  await expect(editor.getByLabel("Suggested addition")).toHaveCount(0);
  expect(await editor.textContent()).toBe(before);

  // Asked again and accepted, it goes right after ¶2, the introduction's paragraph, before the Methods heading.
  await say(panel, "Add a limitation.");
  await panel.getByRole("listitem", { name: "AI answer" }).last().getByRole("button", { name: "Accept" }).click();
  const added = editor.locator("p", { hasText: "Three sites may not be enough." });
  await expect(added).toHaveCount(1);
  await expect(editor.locator("p", { hasText: "An introduction that sets out the question." }).locator("xpath=following-sibling::*[1]")).toHaveText("Three sites may not be enough.");
  await expect(added.locator("xpath=following-sibling::*[1]")).toHaveText("2 Methods");
});

test("adds formatted text, lists, a table, an equation, citations and cross-references", async ({ page, request }) => {
  const panel = await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await say(panel, "Draft the results.");
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  await expect(answer).toContainText("Drafted the results.");
  const results = requests[1].messages.at(-1)?.content ?? "";
  expect(results).toContain("Placed as suggested edit 1 (1 heading, 2 paragraphs, 1 list, 1 table and 1 equation)");
  expect(results).toContain("Not placed: These citation keys are not in the reference library: @nobody2020.");
  expect(results).toContain("There is nothing labelled “Figure 9” to refer to.");

  // The preview, and the card under the answer, show it as it will look.
  const preview = editor.getByLabel("Suggested addition");
  await expect(preview.locator("h2")).toHaveText("Results by site");
  await expect(preview.locator("strong").first()).toHaveText("larger");
  await expect(preview.locator(".table-caption")).toHaveText("Table 1.Drift by site");
  // Maths drawn with KaTeX, and the citation in the manuscript's style, as the editor shows them.
  await expect(preview.locator(".equation-preview .katex-display")).toHaveCount(1);
  await expect(preview.locator("[data-inline-math] .katex")).toHaveCount(1);
  await expect(preview.locator("[data-citation]")).toHaveText("(Zylberfeld, 2021, p. 4)");
  await expect(preview.locator("th")).toHaveText(["Site", "Drift"]);
  const resultsCard = answer.getByRole("listitem", { name: "Suggested edit: Results." });
  await expect(resultsCard.getByRole("table")).toBeVisible();
  await expect(resultsCard.locator(".table-caption")).toHaveText("Table 1.Drift by site");
  await expect(resultsCard.locator(".equation-preview .katex-display")).toHaveCount(1);
  await expect(resultsCard.locator("[data-inline-math] .katex")).toHaveCount(1);
  await expect(resultsCard.locator("[data-citation]")).toHaveText("(Zylberfeld, 2021, p. 4)");

  await answer.getByRole("button", { name: "Accept" }).click();
  await expect(preview).toHaveCount(0);
  const added = editor.locator("p", { hasText: "Drift was larger at inland sites" });
  await expect(added.locator("strong")).toHaveText("larger");
  await expect(added.locator("em")).toHaveText("inland");
  await expect(added.locator("[data-citation], .citation")).toHaveCount(1);
  await expect(added).toContainText("p. 4");
  await expect(added.locator("[data-cross-reference]")).toHaveAttribute("data-cross-reference", "sec-methods");
  await expect(added.locator(".footnote")).toHaveText("Measured in mm.");
  await expect(editor.locator("ul > li")).toHaveCount(2);
  await expect(editor.locator("ul > li ol > li")).toHaveText(["Morning", "Evening"]);
  const table = editor.locator("table").last();
  await expect(table.locator("th")).toHaveText(["Site", "Drift"]);
  await expect(table.locator("td")).toHaveText(["Lisbon", "0.4", "Porto", "0.6"]);
  await expect(table.locator("td strong")).toHaveText("0.6");
  await expect(editor.locator(".table-caption-input").last()).toHaveValue("Drift by site");
  await expect(editor.locator("[data-equation]")).toHaveCount(1);
  const last = editor.locator("p", { hasText: "rose and" });
  await expect(last.locator("sub")).toHaveText("2");
  await expect(last.locator("sup")).toHaveText("2");
  await expect(last.locator("s")).toHaveText("no");
  await expect(last.getByRole("link", { name: "a link" })).toHaveAttribute("href", "https://example.org");
  await expect(last.locator("[data-inline-math]")).toHaveCount(1);
});

test("adds a table with merged cells, written in HTML, without using its HTML", async ({ page, request }) => {
  const panel = await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await say(panel, "Merge the cells.");
  const answer = panel.getByRole("listitem", { name: "AI answer" });
  await expect(answer).toContainText("Added the table.");
  expect(requests[1].messages.at(-1)?.content).toContain("Placed as suggested edit 1 (1 paragraph and 1 table)");

  // The card and the preview both draw the table, spans included, and no script or handler gets through.
  const card = answer.getByRole("listitem", { name: "Suggested edit: Merged." });
  await expect(card.locator(".table-caption")).toHaveText("Table 1.Visits by initiative");
  await expect(card.locator("th", { hasText: "Visits" })).toHaveAttribute("colspan", "2");
  await expect(card.locator("th", { hasText: "Initiative" })).toHaveAttribute("rowspan", "2");
  const preview = editor.getByLabel("Suggested addition");
  await expect(preview.locator(".table-caption")).toHaveText("Table 1.Visits by initiative");
  await expect(preview.locator("th", { hasText: "Visits" })).toHaveAttribute("colspan", "2");
  await expect(page.locator("script", { hasText: "alert" })).toHaveCount(0);
  await expect(page.locator("[onclick]")).toHaveCount(0);

  await card.getByRole("button", { name: "Accept" }).click();
  const table = editor.locator("table").last();
  await expect(table.locator("th", { hasText: "Visits" })).toHaveAttribute("colspan", "2");
  await expect(table.locator("th", { hasText: "Initiative" })).toHaveAttribute("rowspan", "2");
  await expect(table.locator("th")).toHaveText(["Initiative", "Visits", "Scheduled", "Completed", "A", "B"]);
  await expect(table.locator("td")).toHaveText(["12", "9", "12", "9a"]);
  await expect(table.locator("td strong")).toHaveText("9");
  await expect(table.locator("td sup")).toHaveText("a");
  await expect(editor.locator(".table-caption-input").last()).toHaveValue("Visits by initiative");
  await expect(editor.locator("p strong", { hasText: "Merged-cell test." })).toHaveCount(1);
});
