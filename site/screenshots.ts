import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { Resvg } from "@resvg/resvg-js";
import { chart, demoManuscript, threads } from "./demo.ts";

/**
 * Takes the documentation's screenshots from the running editor, with a fictional manuscript in a temporary
 * workspace and a stand-in for the AI model, so nothing personal is shown and nothing is sent anywhere.
 */
const port = 4357;
const origin = `http://127.0.0.1:${port}`;
const out = resolve("docs/images");
const folder = await mkdtemp(join(tmpdir(), "scidoc-site-"));

const calls = [
  { name: "read_section", input: { section: "Discussion" } },
  { name: "get_table", input: { table: "Table 1" } },
  { name: "propose_edit", input: { original: "The results were consistent across sites and suggest that calibration is worth doing every week.",
    replacement: "Weekly calibration cut drift by about two thirds at all three sites, from 4.2 to 1.4 at the inland site ([[Table 1]]).", reason: "States the finding with its size." } },
];
const model = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const json = (value: unknown) => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
  if (request.method === "GET") return json({ data: [{ type: "model", id: "claude-opus-5-5", display_name: "Claude Opus 5.5", created_at: "2026-01-01T00:00:00Z" }], has_more: false, first_id: null, last_id: null });
  const answered = JSON.stringify(JSON.parse(Buffer.concat(chunks).toString("utf8")).messages.at(-1)).includes("tool_result");
  json({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: answered ? "end_turn" : "tool_use", stop_sequence: null,
    usage: { input_tokens: 2100, output_tokens: 160, cache_read_input_tokens: 1400 },
    content: answered ? [{ type: "text", text: "The discussion says the results were *consistent* but not how large the effect was. I suggest opening with the numbers from Table 1." }]
      : calls.map((call, index) => ({ type: "tool_use", id: `toolu_${index}`, ...call })) });
});
await new Promise<void>((done) => model.listen(0, "127.0.0.1", done));
const address = model.address();
if (!address || typeof address === "string") throw new Error("The stand-in model did not start.");

const server = spawn(process.execPath, ["--import", "tsx", "server/dev.ts"], { stdio: "inherit", env: { ...process.env, SCIDOC_PORT: String(port),
  SCIDOC_WORKSPACE: join(folder, "workspace"), SCIDOC_AI_CONFIG_DIR: join(folder, "ai"), SCIDOC_AI_SECRET_STORE: "memory" } });
const browser = await chromium.launch();

async function api(path: string, method = "GET", data?: unknown, headers: Record<string, string> = {}) {
  const body = data === undefined ? undefined : data instanceof Uint8Array ? Buffer.from(data) : JSON.stringify(data);
  const response = await fetch(origin + path, { method, body, headers: { "Content-Type": "application/json", Origin: origin, ...headers } });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response;
}
const etag = async () => (await api("/api/manuscript")).headers.get("etag") ?? "";

async function open(theme: "light" | "dark" = "light", size = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: 1.5, colorScheme: theme, reducedMotion: "reduce" });
  await context.addInitScript((value) => localStorage.setItem("scidoc-view", JSON.stringify({ proofing: false, theme: value })), theme);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(origin);
  await page.locator(".tiptap").first().waitFor();
  await page.locator(".tiptap img").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
}
async function shot(page: Page, name: string) {
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, `${name}.png`) });
  await page.context().close();
  console.log("Saved", name);
}
async function fromFile(page: Page, item: RegExp) {
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("menubar", { name: "Main menu" }).getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menu", { name: "File", exact: true }).getByRole("menuitem", { name: item }).click();
}

const scenes = {
  async editor() { await shot(await open(), "editor"); },
  async dark() { await shot(await open("dark"), "editor-dark"); },
  async table() {
    const page = await open();
    await page.locator(".tiptap table").scrollIntoViewIfNeeded();
    await page.locator(".tiptap td").nth(5).click();
    await shot(page, "table");
  },
  async references() {
    const page = await open();
    await page.keyboard.press("ControlOrMeta+Alt+c");
    const entries = page.locator(".panel-open input[type=checkbox]:visible");
    await entries.nth(1).check();
    await entries.nth(3).check();
    await shot(page, "references");
  },
  async chat() {
    const page = await open();
    await page.locator(".tiptap").getByText("The results were consistent").click();
    await page.keyboard.press("ControlOrMeta+Alt+j");
    const chat = page.getByRole("dialog", { name: "Chat with AI" });
    await chat.getByRole("textbox", { name: "Message" }).fill("Does the discussion report the size of the effect?");
    await chat.getByRole("textbox", { name: "Message" }).press("Enter");
    await chat.getByRole("listitem", { name: /^Suggested edit/u }).waitFor();
    await chat.getByText("I suggest opening with").waitFor();
    await shot(page, "chat");
  },
  async notes() {
    const page = await open();
    await page.getByRole("button", { name: /^Notes/u }).click();
    const notes = page.getByRole("main", { name: "Reference notes" });
    await notes.getByRole("button", { name: "New note" }).click();
    await page.getByRole("dialog", { name: "New note" }).getByRole("button", { name: /field guide/u }).click();
    await notes.locator(".tiptap").first().click();
    await page.keyboard.type("Defines drift as the slow change left after calibration. Use this wording in the introduction.");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Its six-week trial supports logging for eight.");
    await page.waitForTimeout(1500);
    await shot(page, "notes");
  },
  async compare() {
    const page = await open();
    await fromFile(page, /^Version history/u);
    await page.getByRole("dialog", { name: "Version history" }).getByRole("button", { name: "Compare First draft" }).click();
    await page.getByRole("dialog", { name: "Compare versions" }).getByText("What changed").first().waitFor();
    await shot(page, "compare");
  },
  async styles() {
    const page = await open();
    await fromFile(page, /^Styles/u);
    await page.getByRole("button", { name: /^New style/u }).click();
    await shot(page, "styles");
  },
};

try {
  await mkdir(out, { recursive: true });
  for (let attempt = 0; ; attempt++) {
    if (await fetch(`${origin}/api/workspace`).then((response) => response.ok, () => false)) break;
    if (attempt > 120) throw new Error("SciDoc did not start.");
    await new Promise((done) => setTimeout(done, 500));
  }
  const png = new Resvg(chart, { fitTo: { mode: "width", value: 1350 } }).render().asPng();
  const { asset } = await (await api("/api/figures", "POST", png, { "Content-Type": "image/png" })).json() as { asset: string };
  const manuscript = demoManuscript(asset);

  // An earlier version to compare with.
  const earlier = structuredClone(manuscript);
  earlier.metadata.title = "Drift of low-cost soil sensors";
  const body = JSON.stringify(earlier.document).replace("Weekly calibration reduced it at every site, as ", "Calibration reduced it, as ")
    .replace("yet their readings drift away from reference probes within weeks ", "but their readings drift ");
  earlier.document = JSON.parse(body);
  await api("/api/manuscript", "PUT", earlier, { "If-Match": await etag() });
  await api("/api/versions?name=First%20draft", "POST", undefined, { "If-Match": await etag() });
  await api("/api/manuscript", "PUT", manuscript, { "If-Match": await etag() });
  for (const { threadId, quote, author, body } of threads) await api("/api/comments", "POST", { action: "create", threadId, commentId: `${threadId}-c`, quote, author, body });
  await api("/api/ai/connections", "POST", { name: "Claude", provider: "anthropic", baseUrl: `http://127.0.0.1:${address.port}`, model: "claude-opus-5-5", apiKey: "stand-in" });

  // Each scene has its own window, so they run side by side; one that fails doesn't hide the others.
  const failed = (await Promise.allSettled(Object.values(scenes).map((scene) => scene()))).filter((result) => result.status === "rejected");
  for (const { reason } of failed) console.error(reason);
  if (failed.length) process.exitCode = 1;
} finally {
  await browser.close();
  model.close();
  server.kill();
  await new Promise((done) => server.once("exit", done));
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
