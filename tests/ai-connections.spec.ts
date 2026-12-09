import { readFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { resolve } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

/**
 * A fake provider server speaks just enough of the Anthropic, OpenAI, Gemini, and Ollama APIs to
 * list models and answer a chat request, so the tests need no real keys or network.
 */
const anthropicKey = "sk-ant-test-key-0000-7890";
const openAIKey = "sk-openai-test-key-4242";
const geminiKey = "AIzaTestGeminiKey123456";
const gatewayHeader = "gateway-secret-5150";

let fake: Server;
let base = "";
const seen: { path: string; headers: IncomingHttpHeaders }[] = [];

test.beforeAll(async () => {
  fake = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://fake").pathname;
    seen.push({ path, headers: request.headers });
    const json = (status: number, body: unknown) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    if (path === "/anthropic/v1/models") {
      // The Anthropic SDK sends the key as a bearer token; the API also accepts x-api-key.
      const key = request.headers["x-api-key"] ?? request.headers.authorization?.replace(/^Bearer /u, "");
      if (key !== anthropicKey) {
        return json(401, { type: "error", error: { type: "authentication_error", message: `invalid x-api-key ${key}` } });
      }
      return json(200, { data: [{ type: "model", id: "claude-opus-5-5", display_name: "Claude Opus 5.5", created_at: "2026-01-01T00:00:00Z" }],
        has_more: false, first_id: "claude-opus-5-5", last_id: "claude-opus-5-5" });
    }
    if (path === "/openai/v1/models") {
      if (request.headers.authorization !== `Bearer ${openAIKey}`) return json(401, { error: { message: "Incorrect API key provided", type: "invalid_request_error" } });
      return json(200, { object: "list", data: [["gpt-old", 1_600_000_000], ["text-embedding-test", 1_700_000_000], ["gpt-test", 1_780_000_000], ["tts-test", 0]]
        .map(([id, created]) => ({ id, object: "model", created, owned_by: "test" })) });
    }
    if (path === "/gemini/v1/models" || path === "/gemini/v1beta/models") {
      if (request.headers["x-goog-api-key"] !== geminiKey) return json(400, { error: { code: 400, message: "API key not valid.", status: "INVALID_ARGUMENT" } });
      return json(200, { models: [
        { name: "models/gemini-test", displayName: "Gemini Test", supportedGenerationMethods: ["generateContent", "countTokens"] },
        { name: "models/embedding-test", displayName: "Embedding Test", supportedGenerationMethods: ["embedContent"] },
      ] });
    }
    if (path === "/ollama/api/tags") {
      return json(200, { models: [{ name: "qwen-test:7b", modified_at: "2026-03-01T10:00:00Z" }, { name: "llama-test:latest", modified_at: "2026-11-20T10:00:00Z" }] });
    }
    if (path === "/gateway/v1/chat/completions") {
      if (request.headers["api-key"] !== gatewayHeader) return json(401, { error: { message: "missing api-key header" } });
      return json(200, { id: "chat-1", object: "chat.completion", created: 0, model: "house-model",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "OK" } }] });
    }
    return json(404, { error: { message: `No route ${path}` } });
  });
  await new Promise<void>((done) => fake.listen(0, "127.0.0.1", done));
  const address = fake.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

test.afterAll(() => new Promise<void>((done) => fake.close(() => done())));

async function removeAll(request: APIRequestContext) {
  const { connections } = await (await request.get("/api/ai/connections")).json() as { connections: { id: string }[] };
  for (const { id } of connections) expect((await request.delete(`/api/ai/connections/${id}`)).ok()).toBe(true);
}

test.beforeEach(async ({ request }) => {
  await removeAll(request);
  seen.length = 0;
});
test.afterEach(async ({ request }) => removeAll(request));

async function openDialog(page: Page) {
  await page.goto("/");
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "AI connections…" }).click();
  return page.getByRole("dialog", { name: "AI connections" });
}

test("adds an Anthropic connection, keeps its key out of the page and the settings file, and edits it", async ({ page, request }) => {
  const dialog = await openDialog(page);
  await expect(dialog.getByText("No connections yet.")).toBeVisible();
  await dialog.getByRole("button", { name: "Add connection" }).click();
  const form = page.getByRole("dialog", { name: "Add AI connection" });
  await expect(form.getByLabel("Provider")).toHaveValue("anthropic");
  await expect(form.getByLabel("Model")).toHaveValue("claude-opus-5-5");
  await form.getByLabel(/^Base URL/u).fill(`${base}/anthropic`);

  // A wrong key is rejected, and the message never repeats it.
  await form.getByLabel("API key").fill("sk-ant-wrong-key-1111-2222");
  await form.getByRole("button", { name: "Test connection" }).click();
  const alert = form.getByRole("alert");
  await expect(alert).toContainText("rejected the API key (401)");
  await expect(alert).not.toContainText("wrong-key-1111");

  await form.getByLabel("API key").fill(anthropicKey);
  await form.getByRole("button", { name: "Test connection" }).click();
  await expect(form.getByRole("status")).toHaveText(/^Connected to Anthropic at 127\.0\.0\.1:\d+\. 1 model available\.$/u);
  await form.getByRole("button", { name: "Save" }).click();

  const item = dialog.getByRole("listitem", { name: "Anthropic" });
  await expect(item).toContainText("Default");
  await expect(item).toContainText("Anthropic · claude-opus-5-5 · 127.0.0.1");
  await expect(item).toContainText("key saved (ends 7890)");

  // Neither the server's answers nor the settings file contain the key.
  const listing = await (await request.get("/api/ai/connections")).text();
  expect(listing).not.toContain(anthropicKey);
  const settings = await readFile(resolve(".scidoc/test-ai-config/ai-connections.json"), "utf8");
  expect(settings).toContain(`${base}/anthropic`);
  expect(settings).not.toContain(anthropicKey);

  // Testing a saved connection uses the saved key.
  await item.getByRole("button", { name: "Test" }).click();
  await expect(item.getByRole("status")).toContainText("1 model available");

  // Editing keeps the key unless a new one is typed, and lists the models with it.
  await item.getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("dialog", { name: "Edit Anthropic" });
  await expect(edit.getByText("Saved in test memory store · ends in 7890")).toBeVisible();
  await expect(edit.getByLabel("API key")).toHaveValue("");
  await expect(edit.getByLabel("Model")).toHaveValue("claude-opus-5-5");
  await expect(edit.getByLabel("Model").locator("option")).toHaveText(["Claude Opus 5.5 (claude-opus-5-5)", "Other: type a model name…"]);
  await edit.getByLabel("Name", { exact: true }).fill("Claude");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("listitem", { name: "Claude" }).getByRole("button", { name: "Test" })).toBeVisible();
  await dialog.getByRole("listitem", { name: "Claude" }).getByRole("button", { name: "Test" }).click();
  await expect(dialog.getByRole("listitem", { name: "Claude" }).getByRole("status")).toContainText("Connected to Anthropic");

  // Removing the key: the next test asks for one.
  await dialog.getByRole("listitem", { name: "Claude" }).getByRole("button", { name: "Edit" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove key" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await dialog.getByRole("listitem", { name: "Claude" }).getByRole("button", { name: "Test" }).click();
  await expect(dialog.getByRole("listitem", { name: "Claude" }).getByRole("status")).toHaveText("Add an API key for Anthropic.");
  // Keys only ever went to the provider they belong to.
  for (const { path, headers } of seen) if (!path.startsWith("/anthropic/")) expect(JSON.stringify(headers)).not.toContain(anthropicKey);
});

test("connects to Ollama on this computer and to an OpenAI-compatible gateway with a secret header", async ({ page, request }) => {
  const dialog = await openDialog(page);
  await dialog.getByRole("button", { name: "Add connection" }).click();
  let form = page.getByRole("dialog", { name: "Add AI connection" });
  await form.getByLabel("Provider").selectOption("ollama");
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue("Ollama");
  await expect(form.getByLabel("API key")).toHaveCount(0);
  await form.getByLabel(/^Base URL/u).fill(`${base.replace("127.0.0.1", "localhost")}/ollama`);
  await form.getByRole("button", { name: "Load models" }).click();
  await expect(form.getByRole("status")).toHaveText("2 models available.");
  // Newest first: the model installed most recently leads the list.
  await expect(form.getByLabel("Model").locator("option")).toHaveText(["Choose a model", "llama-test:latest", "qwen-test:7b", "Other: type a model name…"]);
  await form.getByLabel("Model").selectOption("qwen-test:7b");
  // A model the provider does not list can still be typed.
  await form.getByLabel("Model").selectOption("Other: type a model name…");
  await expect(form.getByLabel("Model")).toBeFocused();
  await form.getByLabel("Model").fill("qwen-test:14b");
  await form.getByRole("button", { name: "Choose from list" }).click();
  await expect(form.getByLabel("Model")).toHaveValue("qwen-test:14b");
  await expect(form.getByLabel("Model").locator("option").first()).toHaveText("qwen-test:14b (not in the provider's list)");
  await form.getByLabel("Model").selectOption("qwen-test:7b");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("listitem", { name: "Ollama" })).toContainText("On this computer");

  await dialog.getByRole("button", { name: "Add connection" }).click();
  form = page.getByRole("dialog", { name: "Add AI connection" });
  await form.getByLabel("Provider").selectOption("openai-compatible");
  await form.getByLabel("Name", { exact: true }).fill("House gateway");
  await form.getByLabel("Base URL").fill(`${base}/gateway/v1`);
  await form.getByLabel(/^Extra headers/u).fill(`api-key: ${gatewayHeader}`);
  // This gateway lists no models, so the test needs a model name and makes one tiny request.
  await form.getByLabel("Model").fill("");
  await form.getByRole("button", { name: "Test connection" }).click();
  await expect(form.getByRole("alert")).toHaveText("This endpoint does not list its models. Type the model's name, then test again.");
  await form.getByLabel("Model").fill("house-model");
  await form.getByRole("button", { name: "Test connection" }).click();
  await expect(form.getByRole("status")).toHaveText(/^Connected to OpenAI-compatible at 127\.0\.0\.1:\d+\. house-model answered\.$/u);
  // A price, to estimate costs, needs both halves.
  const prices = form.getByRole("group", { name: /^Price/u });
  await expect(prices).toContainText("Empty counts this connection as free, because it runs on this computer.");
  await prices.getByLabel("Input", { exact: true }).fill("0.5");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByRole("alert")).toHaveText("Enter both the input and the output price, or neither.");
  await prices.getByLabel("Output", { exact: true }).fill("1.5");
  await form.getByRole("button", { name: "Save" }).click();

  const gateway = dialog.getByRole("listitem", { name: "House gateway" });
  await expect(gateway).not.toContainText("Default");
  await gateway.getByRole("button", { name: "Make default" }).click();
  await expect(gateway).toContainText("Default");
  await expect(dialog.getByRole("listitem", { name: "Ollama" })).not.toContainText("Default");

  // The header's value is a secret: kept on the server and shown as dots.
  const listing = await (await request.get("/api/ai/connections")).text();
  expect(listing).not.toContain(gatewayHeader);
  expect(JSON.parse(listing).connections).toContainEqual(expect.objectContaining({ name: "House gateway", inputPrice: 0.5, outputPrice: 1.5 }));
  await gateway.getByRole("button", { name: "Edit" }).click();
  await expect(page.getByLabel(/^Extra headers/u)).toHaveValue("api-key: ••••");
  await page.getByRole("dialog").getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByRole("dialog").getByRole("status")).toContainText("house-model answered");
});

test("lists only text models from OpenAI and Gemini, and refuses requests from other sites", async ({ request }) => {
  const models = async (connection: object) => {
    const response = await request.post("/api/ai/models", { data: { connection } });
    return { status: response.status(), body: await response.json() as { models?: { id: string; name: string }[]; error?: string } };
  };
  const openAI = await models({ name: "OpenAI", provider: "openai", baseUrl: `${base}/openai/v1`, apiKey: openAIKey });
  // Text models only, newest first.
  expect(openAI.body.models).toEqual([{ id: "gpt-test", name: "gpt-test" }, { id: "gpt-old", name: "gpt-old" }]);
  const gemini = await models({ name: "Gemini", provider: "gemini", baseUrl: `${base}/gemini`, apiKey: geminiKey });
  expect(gemini.body.models).toEqual([{ id: "gemini-test", name: "Gemini Test" }]);
  const wrong = await models({ name: "Gemini", provider: "gemini", baseUrl: `${base}/gemini`, apiKey: "AIzaWrongGeminiKey99999" });
  expect(wrong.status).toBe(502);
  expect(wrong.body.error).not.toContain("WrongGeminiKey");
  const missing = await models({ name: "OpenAI", provider: "openai", baseUrl: `${base}/openai/v1` });
  expect(missing.body.error).toBe("Add an API key for OpenAI.");
  const unreachable = await models({ name: "Ollama", provider: "ollama", baseUrl: "http://127.0.0.1:9" });
  expect(unreachable.body.error).toBe("SciDoc could not reach Ollama at http://127.0.0.1:9. Is Ollama running?");

  // Another website cannot add a connection or use a saved key.
  const foreign = await request.post("/api/ai/connections", { headers: { Origin: "https://example.org" },
    data: { name: "Stolen", provider: "openai-compatible", baseUrl: "https://example.org/v1" } });
  expect(foreign.status()).toBe(403);
  const form = await request.post("/api/ai/connections", { headers: { "Content-Type": "application/x-www-form-urlencoded" }, data: "name=x" });
  expect(form.status()).toBe(415);
  const invalid = await request.post("/api/ai/connections", { data: { name: "Gateway", provider: "openai-compatible", baseUrl: "" } });
  expect((await invalid.json()).error).toBe("Enter the endpoint's base URL, such as https://example.org/v1.");
  const reserved = await request.post("/api/ai/connections", { data: { name: "Gateway", provider: "openai-compatible",
    baseUrl: `${base}/gateway/v1`, headers: [{ name: "Authorization", value: "Bearer x" }] } });
  expect((await reserved.json()).error).toBe("SciDoc sets Authorization itself; use the API key field instead.");
});
