import { createHash } from "node:crypto";
import { access, rm } from "node:fs/promises";
import { createServer, get, type IncomingHttpHeaders, type Server } from "node:http";
import { WebSocketServer } from "ws";
import { resolve } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

/**
 * Dictation in the AI chat. Chromium's fake microphone stands in for a real one, and a fake server speaks just enough
 * of OpenAI's and Gemini's speech APIs, and of Hugging Face's model hub, for the tests to need no network.
 */
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

const openAIKey = "sk-openai-dictation-key-3141";
const geminiKey = "AIzaDictationGeminiKey2718";
/** Fixed, because the dev server is told where Hugging Face is when it starts (playwright.config.ts). */
const hubPort = 4398;
const revision = "0123456789abcdef0123456789abcdef01234567";
const speechDirectory = resolve(".scidoc/test-ai-config/speech-models");

let fake: Server;
let base = "";
const transcriptions: { headers: IncomingHttpHeaders; body: Buffer }[] = [];
const geminiRequests: { contents: { parts: { inlineData?: { mimeType: string; data: string }; text?: string }[] }[] }[] = [];
const downloads: string[] = [];
/** Live sessions with the fake OpenAI realtime API. */
const live: { url: string; authorization?: string; session?: unknown; bytes: number; committed: boolean; closed: boolean }[] = [];

/** The files of a fake speech model: settings as plain Git files, weights in Git LFS. */
function modelFiles(type: string) {
  return new Map<string, { content: Buffer; lfs: boolean }>([
    ["config.json", { content: Buffer.from(JSON.stringify({ model_type: type })), lfs: false }],
    ["preprocessor_config.json", { content: Buffer.from("{}"), lfs: false }],
    ["tokenizer.json", { content: Buffer.from("{\"model\":{}}"), lfs: false }],
    ["tokenizer_config.json", { content: Buffer.from("{}"), lfs: false }],
    ["README.md", { content: Buffer.from("# Not downloaded"), lfs: false }],
    // Big enough that the page can drop it halfway.
    ["onnx/encoder_model.onnx", { content: Buffer.alloc(16 * 1024 * 1024, 1), lfs: true }],
    ["onnx/decoder_model_merged.onnx", { content: Buffer.alloc(8192, 2), lfs: true }],
    ["onnx/decoder_model_merged_quantized.onnx", { content: Buffer.alloc(2048, 3), lfs: true }],
  ]);
}
const models: Record<string, Map<string, { content: Buffer; lfs: boolean }>> = {
  "test-org/whisper-fake": modelFiles("whisper"),
  "test-org/tampered": modelFiles("whisper"),
  "test-org/bert-fake": modelFiles("bert"),
};

function treeEntry(path: string, { content, lfs }: { content: Buffer; lfs: boolean }) {
  const blob = createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
  return { type: "file", path, size: lfs ? 134 : content.length, oid: blob,
    ...(lfs && { lfs: { oid: createHash("sha256").update(content).digest("hex"), size: content.length } }) };
}

test.beforeAll(async () => {
  fake = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://fake");
    const path = url.pathname;
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const json = (status: number, value: unknown) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));

    if (path === "/openai/v1/models") {
      if (request.headers.authorization !== `Bearer ${openAIKey}`) return json(401, { error: { message: "Incorrect API key provided" } });
      return json(200, { object: "list", data: ["gpt-test", "whisper-1", "gpt-4o-mini-transcribe", "gpt-live-transcribe", "gpt-realtime-whisper"].map((id) => ({ id, object: "model", created: 1_700_000_000, owned_by: "test" })) });
    }
    if (path === "/openai/v1/audio/transcriptions") {
      if (request.headers.authorization !== `Bearer ${openAIKey}`) return json(401, { error: { message: "Incorrect API key provided" } });
      // Like OpenAI, which serves streaming-only models over a WebSocket.
      if (/name="model"\r\n\r\ngpt-(live|realtime)/u.test(body.toString("latin1"))) return json(404, { error: { message: "Invalid URL (POST /v1/audio/transcriptions)" } });
      transcriptions.push({ headers: request.headers, body });
      return json(200, { text: " the fake transcript. " });
    }
    const gemini = /^\/gemini\/v1(?:beta)?\/models\/([^:]+):generateContent$/u.exec(path);
    if (gemini) {
      if (request.headers["x-goog-api-key"] !== geminiKey) return json(400, { error: { code: 400, message: "API key not valid.", status: "INVALID_ARGUMENT" } });
      geminiRequests.push(JSON.parse(body.toString("utf8")));
      return json(200, {
        candidates: [{ content: { role: "model", parts: [{ text: "Gemini heard this.\n" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 60, candidatesTokenCount: 5, promptTokensDetails: [{ modality: "AUDIO", tokenCount: 50 }, { modality: "TEXT", tokenCount: 10 }] },
        modelVersion: gemini[1],
      });
    }
    if (path === "/gemini/v1/models" || path === "/gemini/v1beta/models") {
      return json(200, { models: [{ name: "models/gemini-test", displayName: "Gemini Test", supportedActions: ["generateContent"] }] });
    }

    // Hugging Face: model info, the file listing at a revision, and the files.
    const info = /^\/hf\/api\/models\/([^/]+\/[^/]+)$/u.exec(path);
    if (info) return models[info[1]] ? json(200, { id: info[1], sha: revision }) : json(404, { error: "Repository not found" });
    const tree = /^\/hf\/api\/models\/([^/]+\/[^/]+)\/tree\/([0-9a-f]{40})$/u.exec(path);
    if (tree && models[tree[1]] && tree[2] === revision && url.searchParams.get("recursive") === "true") {
      return json(200, [...models[tree[1]]].map(([file, entry]) => treeEntry(file, entry)));
    }
    const file = /^\/hf\/([^/]+\/[^/]+)\/resolve\/([0-9a-f]{40})\/(.+)$/u.exec(path);
    if (file && models[file[1]]?.has(file[3]) && file[2] === revision) {
      downloads.push(`${file[1]}/${file[3]}`);
      const { content } = models[file[1]].get(file[3]) as { content: Buffer };
      // One model's weights are not what Hugging Face lists for them.
      const sent = file[1] === "test-org/tampered" && file[3].endsWith(".onnx") ? Buffer.alloc(content.length, 9) : content;
      return response.writeHead(200, { "Content-Type": "application/octet-stream" }).end(sent);
    }
    return json(404, { error: { message: `No route ${path}` } });
  });
  // OpenAI's realtime transcription: words come back as audio arrives, and the whole part once it is committed.
  const sockets = new WebSocketServer({ server: fake });
  sockets.on("connection", (socket, request) => {
    const session = { url: request.url ?? "", authorization: request.headers.authorization, bytes: 0, committed: false, closed: false } as (typeof live)[number];
    live.push(session);
    const send = (event: unknown) => socket.send(JSON.stringify(event));
    socket.on("close", () => { session.closed = true; });
    socket.on("message", (data) => {
      const event = JSON.parse(data.toString()) as { type: string; session?: unknown; audio?: string };
      if (event.type === "session.update") {
        session.session = event.session;
        send({ type: "session.updated", session: event.session });
      } else if (event.type === "input_audio_buffer.append") {
        const before = session.bytes;
        session.bytes += Buffer.from(event.audio ?? "", "base64").length;
        // A third of a second in, the first words.
        if (before < 16_000 && session.bytes >= 16_000) send({ type: "conversation.item.input_audio_transcription.delta", item_id: "item_1", content_index: 0, delta: "The live" });
      } else if (event.type === "input_audio_buffer.commit") {
        session.committed = true;
        send({ type: "input_audio_buffer.committed", item_id: "item_1" });
        send({ type: "conversation.item.input_audio_transcription.delta", item_id: "item_1", content_index: 0, delta: " words" });
        send({ type: "conversation.item.input_audio_transcription.completed", item_id: "item_1", content_index: 0, transcript: "The live words." });
      }
    });
  });
  await new Promise<void>((done) => fake.listen(hubPort, "127.0.0.1", done));
  base = `http://127.0.0.1:${hubPort}`;
});

test.afterAll(() => new Promise<void>((done) => fake.close(() => done())));

async function reset(request: APIRequestContext) {
  const { connections } = await (await request.get("/api/ai/connections")).json() as { connections: { id: string }[] };
  for (const { id } of connections) await request.delete(`/api/ai/connections/${id}`);
  await request.put("/api/ai/dictation", { data: { source: null, language: "document" } });
  await rm(speechDirectory, { recursive: true, force: true });
  await rm(resolve(".scidoc/test-workspace/ai-usage.json"), { force: true });
}

test.beforeEach(async ({ request }) => {
  await reset(request);
  transcriptions.length = 0;
  geminiRequests.length = 0;
  downloads.length = 0;
  live.length = 0;
});
test.afterEach(async ({ request }) => reset(request));

async function addOpenAI(request: APIRequestContext) {
  const response = await request.post("/api/ai/connections", { data: { name: "OpenAI", provider: "openai", baseUrl: `${base}/openai/v1`, model: "gpt-test", apiKey: openAIKey } });
  expect(response.ok()).toBe(true);
  return (await response.json() as { id: string }).id;
}

async function openChat(page: Page) {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.addInitScript(() => localStorage.setItem("scidoc-view", JSON.stringify({ proofing: false })));
  await page.goto("/");
  await page.getByRole("textbox", { name: "Manuscript" }).click();
  await page.keyboard.press("ControlOrMeta+Alt+j");
  const panel = page.getByRole("dialog", { name: "Chat with AI" });
  await expect(panel).toBeVisible();
  return panel;
}

/** Records about a second from the fake microphone, then stops and transcribes. */
async function dictate(panel: ReturnType<Page["getByRole"]>) {
  await panel.getByRole("button", { name: "Dictate" }).click();
  await expect(panel.getByText(/^Listening… 0:0\d$/u)).toBeVisible();
  await panel.page().waitForTimeout(1200);
  await panel.getByRole("button", { name: "Stop and transcribe" }).click();
}

/** Half a second of 16 kHz silence as WAV. */
function silence() {
  const wav = Buffer.alloc(44 + 16_000);
  wav.write("RIFF", 0, "ascii");
  wav.write("WAVE", 8, "ascii");
  wav.writeUInt32LE(32_000, 28);
  return wav;
}

const field = (body: Buffer, name: string) => new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`, "u").exec(body.toString("latin1"))?.[1];

test("dictates into the message box through an OpenAI connection, in the document's language, and logs the cost", async ({ page, request }) => {
  const id = await addOpenAI(request);
  expect((await request.put("/api/ai/dictation", { data: { source: { kind: "connection", connectionId: id, model: "whisper-1" }, language: "document" } })).ok()).toBe(true);
  const panel = await openChat(page);
  const box = panel.getByRole("textbox", { name: "Message" });
  await box.fill("Please rewrite:");
  await dictate(panel);
  // The words go in at the cursor, with a space before them, and the box keeps the focus to go on typing.
  await expect(box).toHaveValue("Please rewrite: the fake transcript.");
  await expect(box).toBeFocused();

  expect(transcriptions).toHaveLength(1);
  const [{ body }] = transcriptions;
  expect(field(body, "model")).toBe("whisper-1");
  // The manuscript is in en-US, so Whisper is told English.
  expect(field(body, "language")).toBe("en");
  // 16 kHz mono 16-bit WAV.
  const wav = body.subarray(body.indexOf("RIFF"));
  expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
  expect(wav.readUInt16LE(22)).toBe(1);
  expect(wav.readUInt32LE(24)).toBe(16_000);
  expect(wav.readUInt16LE(34)).toBe(16);

  // The request is in the document's AI usage, priced per minute from the price list.
  const usage = await (await request.get("/api/ai/usage")).json() as { entries: { kind: string; model: string; cost: number | null; priceSource: string; characters: number }[] };
  expect(usage.entries).toHaveLength(1);
  expect(usage.entries[0]).toMatchObject({ kind: "dictation", model: "whisper-1", priceSource: "list", characters: "the fake transcript.".length });
  expect(usage.entries[0].cost).toBeGreaterThan(0);
  expect(usage.entries[0].cost).toBeLessThan(0.006);
});

test("shows the words as the author speaks with OpenAI's live model, through SciDoc's server", async ({ page, request }) => {
  const id = await addOpenAI(request);
  await request.put("/api/ai/dictation", { data: { source: { kind: "connection", connectionId: id, model: "gpt-live-transcribe" }, language: "document" } });
  const panel = await openChat(page);
  const box = panel.getByRole("textbox", { name: "Message" });
  await box.fill("Please rewrite:");
  await panel.getByRole("button", { name: "Dictate" }).click();
  // The words appear while the microphone is still on, and the box cannot be typed in meanwhile.
  await expect(box).toHaveValue("Please rewrite: The live");
  await expect(panel.getByText(/^Listening… 0:0\d$/u)).toBeVisible();
  await expect(box).toHaveAttribute("readonly", "");
  await panel.getByRole("button", { name: "Stop and transcribe" }).click();
  await expect(box).toHaveValue("Please rewrite: The live words.");
  await expect(box).toBeFocused();

  // The server, not the page, held the session, with the key, in transcription mode, at 24 kHz, in English.
  expect(live).toHaveLength(1);
  expect(live[0]).toMatchObject({ url: "/openai/v1/realtime?intent=transcription", authorization: `Bearer ${openAIKey}`, committed: true });
  expect(live[0].session).toEqual({ type: "transcription", audio: { input: {
    format: { type: "audio/pcm", rate: 24_000 }, transcription: { model: "gpt-live-transcribe", languages: ["en"] }, turn_detection: null,
  } } });
  await expect.poll(() => live[0].closed).toBe(true);
  // Priced per minute of audio streamed.
  const usage = await (await request.get("/api/ai/usage")).json() as { entries: { kind: string; model: string; cost: number | null; ok: boolean }[] };
  expect(usage.entries).toHaveLength(1);
  expect(usage.entries[0]).toMatchObject({ kind: "dictation", model: "gpt-live-transcribe", ok: true });
  expect(usage.entries[0].cost).toBeGreaterThan(0);
  expect(transcriptions).toHaveLength(0);

  // Cancelling puts the box back as it was and ends the session at OpenAI.
  await panel.getByRole("button", { name: "Dictate" }).click();
  await expect(box).toHaveValue("Please rewrite: The live words. The live");
  await panel.getByRole("button", { name: "Cancel dictation" }).click();
  await expect(box).toHaveValue("Please rewrite: The live words.");
  await expect.poll(() => live[1]?.closed).toBe(true);
  expect(live[1].committed).toBe(false);
});

test("dictates through Gemini, which takes the recording inline", async ({ page, request }) => {
  const response = await request.post("/api/ai/connections", { data: { name: "Gemini", provider: "gemini", baseUrl: `${base}/gemini`, model: "gemini-test", apiKey: geminiKey } });
  const { id } = await response.json() as { id: string };
  await request.put("/api/ai/dictation", { data: { source: { kind: "connection", connectionId: id, model: "gemini-test" }, language: "pt" } });
  const panel = await openChat(page);
  await dictate(panel);
  await expect(panel.getByRole("textbox", { name: "Message" })).toHaveValue("Gemini heard this.");
  const [part, prompt] = geminiRequests[0].contents[0].parts;
  expect(part.inlineData?.mimeType).toBe("audio/wav");
  expect(Buffer.from(part.inlineData?.data ?? "", "base64").toString("ascii", 0, 4)).toBe("RIFF");
  expect(prompt.text).toContain("“pt”");
  const usage = await (await request.get("/api/ai/usage")).json() as { entries: { inputTokens: number; outputTokens: number }[] };
  expect(usage.entries[0]).toMatchObject({ inputTokens: 50, outputTokens: 5 });
});

test("cancels a recording without sending it, and asks where to send speech when nothing is chosen", async ({ page, request }) => {
  const panel = await openChat(page);
  // Nothing chosen yet: the dictation settings open instead of the microphone.
  await panel.getByRole("button", { name: "Dictate" }).click();
  const settings = page.getByRole("dialog", { name: "Dictation" });
  await expect(settings).toBeVisible();
  await expect(settings.getByText("No connection can transcribe yet.")).toBeVisible();
  await settings.getByRole("button", { name: "Close" }).click();

  const id = await addOpenAI(request);
  await request.put("/api/ai/dictation", { data: { source: { kind: "connection", connectionId: id, model: "whisper-1" }, language: "auto" } });
  const box = panel.getByRole("textbox", { name: "Message" });
  await box.fill("Unchanged");
  await panel.getByRole("button", { name: "Dictate" }).click();
  await expect(panel.getByText(/^Listening…/u)).toBeVisible();
  await panel.getByRole("button", { name: "Cancel dictation" }).click();
  await expect(panel.getByRole("button", { name: "Dictate" })).toBeVisible();
  // Escape cancels too, without closing the chat.
  await panel.getByRole("button", { name: "Dictate" }).click();
  await expect(panel.getByText(/^Listening…/u)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel.getByRole("button", { name: "Dictate" })).toBeVisible();
  await expect(panel).toBeVisible();
  await expect(box).toHaveValue("Unchanged");
  expect(transcriptions).toHaveLength(0);

  // With detection, no language is sent.
  await dictate(panel);
  await expect(box).toHaveValue("Unchanged the fake transcript.");
  expect(field(transcriptions[0].body, "language")).toBeUndefined();

  // Removing the connection stops dictation using it.
  await request.delete(`/api/ai/connections/${id}`);
  expect((await (await request.get("/api/ai/dictation")).json()).settings.source).toBeNull();
});

test("starts, ends and sends a dictation from the keyboard", async ({ page, request }) => {
  const id = await addOpenAI(request);
  await request.put("/api/ai/dictation", { data: { source: { kind: "connection", connectionId: id, model: "gpt-live-transcribe" }, language: "document" } });
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto("/");
  await page.getByRole("textbox", { name: "Manuscript" }).click();
  // From the manuscript, with the chat closed.
  await page.keyboard.press("ControlOrMeta+Alt+v");
  const panel = page.getByRole("dialog", { name: "Chat with AI" });
  const box = panel.getByRole("textbox", { name: "Message" });
  await expect(box).toHaveValue("The live");
  await expect(box).toBeFocused();
  // Enter does not send words that are still coming.
  await page.keyboard.press("Enter");
  await expect(panel.getByText(/^Listening…/u)).toBeVisible();
  await expect(box).toHaveValue("The live");
  await expect(panel.getByRole("listitem", { name: "Your message" })).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Alt+v");
  await expect(box).toHaveValue("The live words.");
  await expect(panel.getByRole("button", { name: "Dictate" })).toBeVisible();
  await expect(box).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("listitem", { name: "Your message" })).toContainText("The live words.");

  // Closed and opened again, the chat does not start listening by itself.
  await panel.getByRole("button", { name: "Close" }).click();
  await page.keyboard.press("ControlOrMeta+Alt+j");
  await expect(box).toBeFocused();
  await expect(panel.getByRole("button", { name: "Dictate" })).toBeVisible();
  expect(live).toHaveLength(1);
});

test("a chat closed while the microphone starts leaves it off", async ({ page, request }) => {
  const id = await addOpenAI(request);
  await request.put("/api/ai/dictation", { data: { source: { kind: "connection", connectionId: id, model: "whisper-1" }, language: "document" } });
  await page.addInitScript(() => {
    const devices = navigator.mediaDevices;
    const real = devices.getUserMedia.bind(devices);
    const state = window as unknown as { asked: number; allow: () => void; tracks: MediaStreamTrack[] };
    state.asked = 0;
    state.tracks = [];
    const allowed = new Promise<void>((done) => { state.allow = done; });
    devices.getUserMedia = async (constraints) => {
      state.asked++;
      await allowed;
      const stream = await real(constraints);
      state.tracks.push(...stream.getTracks());
      return stream;
    };
  });
  const panel = await openChat(page);
  // Pressed twice before the microphone is ready, it is asked for once.
  await page.keyboard.press("ControlOrMeta+Alt+v");
  await page.keyboard.press("ControlOrMeta+Alt+v");
  await expect.poll(() => page.evaluate(() => (window as unknown as { asked: number }).asked)).toBe(1);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { allow: () => void }).allow());
  await expect.poll(() => page.evaluate(() => (window as unknown as { tracks: MediaStreamTrack[] }).tracks.map(({ readyState }) => readyState))).toEqual(["ended"]);
  expect(await page.evaluate(() => (window as unknown as { asked: number }).asked)).toBe(1);
});

test("explains a microphone the page may not use", async ({ page, request }) => {
  const id = await addOpenAI(request);
  await request.put("/api/ai/dictation", { data: { source: { kind: "connection", connectionId: id, model: "whisper-1" }, language: "document" } });
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
  });
  const panel = await openChat(page);
  await panel.getByRole("button", { name: "Dictate" }).click();
  await expect(panel.getByRole("alert")).toContainText("SciDoc may not use the microphone");
  await expect(panel.getByRole("button", { name: "Dictate" })).toBeVisible();
});

test("chooses a connection and its speech model in the dictation settings", async ({ page, request }) => {
  await addOpenAI(request);
  await page.goto("/");
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "Dictation…" }).click();
  const dialog = page.getByRole("dialog", { name: "Dictation" });
  const item = dialog.getByRole("listitem", { name: "OpenAI" });
  // The choice is saved before the radio button shows it.
  await item.getByRole("radio", { name: "OpenAI" }).click();
  await expect(item.getByRole("radio", { name: "OpenAI" })).toBeChecked();
  // Only OpenAI's speech models are offered, not its voice-conversation ones; the live model is chosen first.
  await expect(item.getByLabel("Model")).toHaveValue("gpt-live-transcribe");
  await expect(item.getByLabel("Model").locator("option")).toHaveText(["whisper-1", "gpt-live-transcribe (live)", "gpt-4o-mini-transcribe"]);
  await item.getByLabel("Model").selectOption("whisper-1");
  await dialog.getByLabel("Language").selectOption("de");
  // A model that only streams is explained, if a saved setting still names it.
  const { connections } = await (await request.get("/api/ai/dictation")).json() as { connections: { id: string }[] };
  const refused = await request.post("/api/ai/transcribe", { data: { connectionId: connections[0].id, model: "gpt-realtime-whisper", language: null,
    audio: silence().toString("base64") } });
  expect(await refused.json()).toEqual({ error: "gpt-realtime-whisper cannot transcribe a recording: it is for live conversations. "
    + "Choose another model in AI → Dictation, such as gpt-live-transcribe or gpt-4o-mini-transcribe." });
  await expect.poll(async () => (await (await request.get("/api/ai/dictation")).json()).settings)
    .toMatchObject({ source: { kind: "connection", model: "whisper-1" }, language: "de" });
});

test("a page that drops a model file halfway does not stop SciDoc's server", async ({ request, baseURL }) => {
  expect((await request.post("/api/ai/dictation/install", { data: { id: "test-org/whisper-fake" } })).ok()).toBe(true);
  await expect.poll(async () => (await (await request.get("/api/ai/dictation")).json()).installed.map(({ id }: { id: string }) => id)).toContain("test-org/whisper-fake");
  const file = "/api/ai/speech/files/test-org/whisper-fake/onnx/encoder_model.onnx";
  // As a reload or a cancelled dictation would: the first bytes arrive, then the page hangs up.
  for (let attempt = 0; attempt < 3; attempt++) {
    await new Promise<void>((done, fail) => {
      get(`${baseURL}${file}`, (response) => {
        response.once("data", () => { response.destroy(); done(); });
        response.once("error", () => done());
      }).once("error", fail);
    });
  }
  await new Promise((done) => setTimeout(done, 300));
  expect((await request.get("/api/ai/dictation")).ok()).toBe(true);
});

test("downloads a speech model from Hugging Face, checks it, serves only its files, and removes it", async ({ page, request }) => {
  await page.goto("/");
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "Dictation…" }).click();
  const dialog = page.getByRole("dialog", { name: "Dictation" });
  await expect(dialog.getByRole("listitem", { name: "Whisper Base" })).toContainText("about 140 MB");

  const add = dialog.getByLabel("Add another model from Hugging Face");
  await add.fill("test-org/whisper-fake");
  await dialog.getByRole("button", { name: "Download" }).last().click();
  const item = dialog.getByRole("listitem", { name: "whisper-fake" });
  await expect(item.getByRole("status")).toHaveText("whisper-fake is ready. Audio you dictate with it stays on this computer.");
  await expect(add).toHaveValue("");
  // The 8-bit decoder rather than the full one, and nothing the model does not need.
  expect(downloads).toEqual(expect.arrayContaining(["test-org/whisper-fake/onnx/decoder_model_merged_quantized.onnx", "test-org/whisper-fake/onnx/encoder_model.onnx"]));
  expect(downloads).not.toContain("test-org/whisper-fake/onnx/decoder_model_merged.onnx");
  expect(downloads).not.toContain("test-org/whisper-fake/README.md");

  // The page's speech worker can read the model's files, and nothing else in the folder.
  const served = await request.get("/api/ai/speech/files/test-org/whisper-fake/config.json");
  expect(await served.json()).toEqual({ model_type: "whisper" });
  expect((await request.get("/api/ai/speech/files/test-org/whisper-fake/onnx/encoder_model.onnx")).headers()["content-length"]).toBe(String(16 * 1024 * 1024));
  for (const path of ["test-org/whisper-fake/manifest.json", "test-org/whisper-fake/onnx/decoder_model_merged.onnx", "test-org/whisper-fake/onnx%2F..%2Fconfig.json"]) {
    expect((await request.get(`/api/ai/speech/files/${path}`)).status()).toBe(404);
  }

  await item.getByRole("radio", { name: "whisper-fake" }).click();
  await expect(item).toContainText("In use");
  expect((await (await request.get("/api/ai/dictation")).json()).settings.source).toEqual({ kind: "local", model: "test-org/whisper-fake" });

  page.once("dialog", (confirm) => void confirm.accept());
  await item.getByRole("button", { name: "Remove" }).click();
  await expect(item).toHaveCount(0);
  expect((await (await request.get("/api/ai/dictation")).json()).settings.source).toBeNull();
  await expect(access(resolve(speechDirectory, "test-org", "whisper-fake"))).rejects.toThrow();
});

test("refuses a model whose files do not match their checksums, or that is not a speech model", async ({ page, request }) => {
  await page.goto("/");
  await page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "Dictation…" }).click();
  const dialog = page.getByRole("dialog", { name: "Dictation" });
  const add = dialog.getByLabel("Add another model from Hugging Face");

  await add.fill("test-org/tampered");
  await dialog.getByRole("button", { name: "Download" }).last().click();
  await expect(dialog.getByRole("alert")).toContainText("does not match the checksum Hugging Face lists for it. Nothing was installed.");

  await add.fill("test-org/bert-fake");
  await dialog.getByRole("button", { name: "Download" }).last().click();
  await expect(dialog.getByRole("alert")).toHaveText("test-org/bert-fake is a bert model. SciDoc runs Whisper and Moonshine speech models.");
  // Only the settings were fetched before it stopped.
  expect(downloads.filter((path) => path.startsWith("test-org/bert-fake/onnx/"))).toEqual([]);

  await add.fill("nobody/missing");
  await dialog.getByRole("button", { name: "Download" }).last().click();
  await expect(dialog.getByRole("alert")).toHaveText("Hugging Face has no public model by that name.");

  await add.fill("not a model");
  await dialog.getByRole("button", { name: "Download" }).last().click();
  await expect(dialog.getByRole("alert")).toContainText("Enter a Hugging Face model as owner/name");

  expect((await (await request.get("/api/ai/dictation")).json()).installed).toEqual([]);
  // Choosing a model that is not on this computer is refused.
  expect((await request.put("/api/ai/dictation", { data: { source: { kind: "local", model: "test-org/tampered" }, language: "document" } })).status()).toBe(502);
});
