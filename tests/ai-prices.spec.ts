import { rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { type APIRequestContext, expect, test } from "@playwright/test";

/**
 * A fake of LiteLLM's price list on the address playwright.config.ts gives SCIDOC_PRICE_LIST_URL,
 * and a fake OpenAI-compatible gateway that reports cached tokens.
 */
let fake: Server;
let base = "";
let listBody = "";
const settings = resolve(".scidoc/test-ai-config");
const usageLog = resolve(".scidoc/test-workspace/ai-usage.json");

const litellm = {
  sample_spec: { mode: "one of: chat, embedding", input_cost_per_token: 0, output_cost_per_token: 0 },
  // $1 in, $2 out, and $0.10 for cached input, per million tokens.
  "house-model": { mode: "chat", litellm_provider: "openai", input_cost_per_token: 1e-6, output_cost_per_token: 2e-6, cache_read_input_token_cost: 1e-7 },
  "house-image": { mode: "image_generation", input_cost_per_token: 5e-6, output_cost_per_token: 5e-6 },
};

test.beforeAll(async () => {
  fake = createServer((request, response) => {
    const json = (status: number, body: unknown) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    if (request.url === "/litellm.json") return response.writeHead(200, { "Content-Type": "application/json" }).end(listBody);
    if (request.url === "/v1/chat/completions") {
      return json(200, { id: "chat-1", object: "chat.completion", created: 1, model: "vendor/house-model",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "{\"suggestions\":[]}", refusal: null } }],
        usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100, prompt_tokens_details: { cached_tokens: 400 } } });
    }
    json(404, { error: "Not found" });
  });
  await new Promise<void>((done) => fake.listen(4397, "127.0.0.1", done));
  base = "http://127.0.0.1:4397";
});
test.afterAll(() => new Promise<void>((done) => fake.close(() => done())));

async function reset(request: APIRequestContext) {
  const { connections } = await (await request.get("/api/ai/connections")).json() as { connections: { id: string }[] };
  for (const { id } of connections) await request.delete(`/api/ai/connections/${id}`);
  // Start without a settings folder, as on a new computer.
  await rm(settings, { recursive: true, force: true });
  await rm(usageLog, { force: true });
}
test.beforeEach(({ request }) => reset(request));
test.afterEach(({ request }) => reset(request));

test("prices AI requests from the bundled list, or from the latest one after Update prices", async ({ page, request }) => {
  // SciDoc ships LiteLLM's prices for thousands of text models.
  const bundled = await (await request.get("/api/ai/prices")).json();
  expect(bundled.source).toBe("bundled");
  expect(bundled.models).toBeGreaterThan(1000);
  expect((await (await request.get("/api/ai/prices?provider=anthropic&model=claude-opus-5-5")).json()).price)
    .toEqual({ name: "claude-opus-5-5", input: 4, output: 20, cachedInput: 0.2 });

  // A request logged before its model had a price shows no cost.
  const early = { id: "early", at: "2026-12-01T10:00:00.000Z", kind: "chat", connection: "Gateway", provider: "openai-compatible",
    model: "vendor/house-model", host: "gateway.example", local: false, requests: 1, characters: 12, inputTokens: 1000, outputTokens: 100,
    cachedInputTokens: 400, cost: null, priceSource: null, ok: true };
  await writeFile(usageLog, JSON.stringify({ version: 1, entries: [early] }));
  const earlyEntry = async () => (await (await request.get("/api/ai/usage")).json()).entries.find(({ id }: { id: string }) => id === "early");
  expect(await earlyEntry()).toEqual(expect.objectContaining({ cost: null }));

  // Update prices works before any connection exists, when there is no settings folder yet.
  await page.goto("/");
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "AI connections…" }).click();
  const dialog = page.getByRole("dialog", { name: "AI connections" });
  await expect(dialog).toContainText("community price list, included with SciDoc on");
  // A download that isn't a price list changes nothing.
  listBody = "<html>Not found</html>";
  await dialog.getByRole("button", { name: "Update prices" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("SciDoc could not update the prices: The downloaded price list is not valid JSON.");
  listBody = JSON.stringify(litellm);
  await dialog.getByRole("button", { name: "Update prices" }).click();
  // Only the text model is kept.
  await expect(dialog.getByRole("status").filter({ hasText: "Updated" })).toHaveText("Updated: prices for 1 model.");
  await expect(dialog).toContainText("community price list, downloaded on");
  // Now that the list knows the model, the earlier request is priced, and marked as priced later.
  expect(await earlyEntry()).toEqual(expect.objectContaining({ cost: expect.closeTo(0.00084, 10), priceSource: "list", pricedLater: true }));
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "AI usage in this document…" }).click();
  const usage = page.getByRole("dialog", { name: "AI usage in this document" });
  await expect(usage.getByRole("listitem").filter({ hasText: "Gateway" })).toContainText("$0.0008 (priced later)");
  await expect(usage).toContainText("Requests marked “priced later” were logged without a price");
  await usage.getByRole("button", { name: "Close" }).click();

  // Back to the bundled list, which doesn't know this gateway's model; the gateway runs on this computer.
  await rm(resolve(settings, "prices.json"));
  expect((await (await request.get("/api/ai/prices")).json()).source).toBe("bundled");
  const added = await request.post("/api/ai/connections", { data: { name: "Gateway", provider: "openai-compatible", baseUrl: `${base}/v1`, model: "vendor/house-model" } });
  expect(added.ok(), await added.text()).toBe(true);
  const { connections } = await added.json() as { connections: { id: string }[] };
  const check = async () => {
    const response = await request.post("/api/ai/chat", { data: { connectionId: connections[0].id, language: "en-US",
      messages: [{ role: "user", content: "Hello world." }] } });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).usage;
  };
  expect(await check()).toEqual(expect.objectContaining({ inputTokens: 1000, outputTokens: 100, cachedInputTokens: 400, cost: 0, priceSource: "local" }));

  // With the downloaded list, a gateway's vendor/model name matches the model's own entry, and cached
  // input costs less: 600 new input tokens at $1, 400 cached at $0.10, 100 output at $2, per million.
  expect((await request.post("/api/ai/prices", { data: {} })).ok()).toBe(true);
  expect(await check()).toEqual(expect.objectContaining({ cost: expect.closeTo(0.00084, 10), priceSource: "list" }));

  // The connection form shows the list's price as the default.
  await page.reload();
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "AI connections…" }).click();
  await dialog.getByRole("listitem", { name: "Gateway" }).getByRole("button", { name: "Edit" }).click();
  const prices = page.getByRole("group", { name: /^Price/u });
  await expect(prices.getByLabel("Input", { exact: true })).toHaveAttribute("placeholder", "1");
  await expect(prices.getByLabel("Output", { exact: true })).toHaveAttribute("placeholder", "2");
  await expect(prices).toContainText("Empty uses the price list's price for house-model.");
});
