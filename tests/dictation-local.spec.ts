import { rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

/**
 * Dictation with a real Whisper model on this computer, end to end: SciDoc downloads whisper-tiny from Hugging Face
 * (about 65 MB), and the page transcribes a recording with it in its worker.
 *
 * It needs the network and a recording of speech, so it runs only when asked:
 *   SCIDOC_TEST_SPEECH_WAV=<a WAV of someone saying the sentence below> npx playwright test dictation-local
 */
const recording = process.env.SCIDOC_TEST_SPEECH_WAV;
const spoken = "The results were consistent across all three sites. Please make the discussion shorter.";
test.skip(!recording, "Set SCIDOC_TEST_SPEECH_WAV to a recording of the sentence to run it.");
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${recording}`] } });
test.setTimeout(600_000);

const model = "onnx-community/whisper-tiny";
let proxy: Server;

// The dev server looks for Hugging Face at 127.0.0.1:4398/hf (playwright.config.ts); this passes it on to the real one.
test.beforeAll(async () => {
  proxy = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://proxy");
    const upstream = await fetch(`https://huggingface.co${url.pathname.replace(/^\/hf/u, "")}${url.search}`);
    response.writeHead(upstream.status, { "Content-Type": upstream.headers.get("content-type") ?? "application/octet-stream" });
    if (upstream.body) for await (const chunk of upstream.body) response.write(chunk);
    response.end();
  });
  await new Promise<void>((done) => proxy.listen(4398, "127.0.0.1", done));
});
test.afterAll(async ({ request }) => {
  await request.put("/api/ai/dictation", { data: { source: null, language: "document" } });
  await rm(resolve(".scidoc/test-ai-config/speech-models"), { recursive: true, force: true });
  await new Promise<void>((done) => proxy.close(() => done()));
});

test("transcribes on this computer with Whisper, without the page reaching the network", async ({ page, request }) => {
  expect((await request.post("/api/ai/dictation/install", { data: { id: model } })).ok()).toBe(true);
  await expect.poll(async () => {
    const { install, installed } = await (await request.get("/api/ai/dictation")).json() as { install: { last: { ok: boolean; message: string } | null }; installed: { id: string }[] };
    if (install.last && !install.last.ok) throw new Error(install.last.message);
    return installed.map(({ id }) => id);
  }, { timeout: 300_000, intervals: [1000] }).toContain(model);
  expect((await request.put("/api/ai/dictation", { data: { source: { kind: "local", model }, language: "document" } })).ok()).toBe(true);

  const elsewhere: string[] = [];
  page.on("request", (sent) => { if (!/^(https?:\/\/127\.0\.0\.1:\d+|blob:|data:)/u.test(sent.url())) elsewhere.push(sent.url()); });
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto("/");
  await page.getByRole("textbox", { name: "Manuscript" }).click();
  await page.keyboard.press("ControlOrMeta+Alt+j");
  const panel = page.getByRole("dialog", { name: "Chat with AI" });
  await panel.getByRole("button", { name: "Dictate" }).click();
  await expect(panel.getByText(/Listening…|Loading/u)).toBeVisible();
  // Live: the words appear while the microphone is still on, once the model has loaded.
  const box = panel.getByRole("textbox", { name: "Message" });
  await expect(box).not.toHaveValue("", { timeout: 120_000 });
  await expect(panel.getByRole("button", { name: "Stop and transcribe" })).toBeVisible();
  // The fake microphone plays the recording in a loop; this catches it once whole.
  await page.waitForTimeout(9000);
  await panel.getByRole("button", { name: "Stop and transcribe" }).click();
  await expect(panel.getByRole("button", { name: "Dictate" })).toBeVisible({ timeout: 240_000 });
  await expect(panel.getByRole("alert")).toHaveCount(0);
  const words = (text: string) => text.toLowerCase().replace(/[^a-z ]/gu, "").split(/\s+/u).filter(Boolean);
  const heard = new Set(words(await box.inputValue()));
  const matched = words(spoken).filter((word) => heard.has(word));
  // whisper-tiny gets most of a clear sentence; the loop may also catch part of it again.
  expect(matched.length / words(spoken).length).toBeGreaterThan(0.7);
  expect(elsewhere).toEqual([]);
});
