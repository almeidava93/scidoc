import type { IncomingMessage, Server } from "node:http";
import WebSocket, { WebSocketServer } from "ws";
import { isLiveModel, liveSampleRate, maxDictationSeconds } from "../../shared/speech.ts";
import type { createWriteQueue } from "../write-queue.ts";
import { loadSettings, resolve } from "./connections.ts";
import { hostOf, newUsage, record, redact } from "./providers.ts";
import { speechCost } from "./speech.ts";
import { logUsage } from "./usage.ts";

/**
 * Live dictation: the page streams the microphone to SciDoc's server, which holds a realtime transcription session
 * with OpenAI and passes the words back as they come. The server holds it, not the page, so the API key never leaves
 * this computer's server.
 *
 * Page → server, on /api/ai/dictation/live?connectionId=&model=&language=:
 *   binary frames of 24 kHz mono 16-bit little-endian PCM; then the text frame {"type":"end"} when the author stops.
 * Server → page, as text frames:
 *   {"type":"ready"}                                   OpenAI accepted the session
 *   {"type":"text","item":"…","text":"…","final":bool} the words of one part so far, or all of them once final
 *   {"type":"done"}                                    every word is in; the socket then closes
 *   {"type":"error","message":"…"}                     something went wrong; the socket then closes
 *
 * OpenAI's protocol: https://developers.openai.com/api/docs/guides/realtime-transcription
 */

const bytesPerSecond = liveSampleRate * 2;
/** How long to wait, after the author stops, for the last words. */
const finishTimeout = 30_000;

type Send = (message: Record<string, unknown>) => void;

export function attachLiveDictation(server: Server, origin: string, authorized: (request: IncomingMessage) => boolean,
  getWorkspace: () => string, enqueue: ReturnType<typeof createWriteQueue>) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", origin);
    if (url.pathname !== "/api/ai/dictation/live") return;
    if (!authorized(request) || request.headers.origin !== origin || request.headers.host !== new URL(origin).host) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (page) => {
      void relay(page, url.searchParams, getWorkspace(), enqueue).catch(() => page.terminate());
    });
  });
}

async function relay(page: WebSocket, params: URLSearchParams, workspace: string, enqueue: ReturnType<typeof createWriteQueue>) {
  const send: Send = (message) => { if (page.readyState === WebSocket.OPEN) page.send(JSON.stringify(message)); };
  const fail = (message: string) => {
    send({ type: "error", message });
    page.close(1011, "Dictation failed");
  };
  const model = params.get("model") ?? "";
  const language = params.get("language");
  const saved = (await loadSettings()).connections.find(({ id }) => id === params.get("connectionId"));
  if (!saved) return fail("That connection no longer exists. Choose another in AI → Dictation.");
  if (!isLiveModel(saved.provider, model)) return fail(`${model} does not transcribe live.`);
  const connection = resolve(saved);
  if (!connection.secret.apiKey) return fail("Add an API key for OpenAI.");
  const host = hostOf(connection.baseUrl);

  const address = `${connection.baseUrl.replace(/^http/u, "ws")}/realtime?intent=transcription`;
  const openai = new WebSocket(address, { headers: { Authorization: `Bearer ${connection.secret.apiKey}` }, handshakeTimeout: 15_000 });
  const usage = newUsage(model);
  let ready = false;
  let ending = false;
  let finished = false;
  let bytes = 0;
  let characters = 0;
  /** The part the author's last words make, once they stop; its transcript is the end. */
  let lastItem: string | null = null;
  const completed = new Set<string>();
  /** Audio that arrives before OpenAI has accepted the session. */
  const waiting: Buffer[] = [];
  let timer: NodeJS.Timeout | undefined;

  const finish = async (ok: boolean, error?: string) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (error) send({ type: "error", message: error });
    else send({ type: "done" });
    page.close(ok ? 1000 : 1011);
    openai.close(1000, "Transcription finished");
    if (!bytes) return;
    record(usage, { model });
    const seconds = bytes / bytesPerSecond;
    await logUsage(workspace, enqueue, { kind: "dictation", connection: saved, usage, characters, ok, priced: await speechCost(saved, usage, seconds) })
      .catch(() => {});
  };
  const append = (audio: Buffer) => openai.send(JSON.stringify({ type: "input_audio_buffer.append", audio: audio.toString("base64") }));

  openai.on("open", () => {
    openai.send(JSON.stringify({
      type: "session.update",
      session: {
        type: "transcription",
        audio: { input: {
          format: { type: "audio/pcm", rate: liveSampleRate },
          transcription: { model, ...(language && /^[a-z]{2,3}$/u.test(language) && { languages: [language] }) },
          turn_detection: null,
        } },
      },
    }));
  });
  openai.on("unexpected-response", (_request, response) => {
    const status = response.statusCode ?? 0;
    void finish(false, status === 401 || status === 403 ? `${host} rejected the API key (${status}).`
      : status === 404 ? `${host} has no realtime transcription API (404).` : `${host} answered with an error (${status}).`);
  });
  openai.on("error", (error) => void finish(false, `SciDoc could not reach ${host} for live transcription. ${redact(error.message, connection)}`.trim()));
  openai.on("close", () => { if (!finished) void finish(false, "The live transcription stopped before it finished. Try again."); });
  openai.on("message", (data) => {
    let event: { type?: string; item_id?: string; delta?: string; transcript?: string; error?: { message?: string } };
    try {
      event = JSON.parse(data.toString());
    } catch {
      return;
    }
    switch (event.type) {
      case "session.updated":
        if (ready) return;
        ready = true;
        send({ type: "ready" });
        for (const audio of waiting.splice(0)) append(audio);
        if (ending) openai.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
        return;
      case "conversation.item.input_audio_transcription.delta":
        send({ type: "text", item: event.item_id, text: event.delta ?? "", final: false });
        return;
      case "input_audio_buffer.committed":
        if (ending && event.item_id) {
          lastItem = event.item_id;
          if (completed.has(lastItem)) void finish(true);
        }
        return;
      case "conversation.item.input_audio_transcription.completed":
        characters += event.transcript?.length ?? 0;
        if (event.item_id) completed.add(event.item_id);
        send({ type: "text", item: event.item_id, text: event.transcript ?? "", final: true });
        // Parts can complete out of order: the end is the part the last commit made.
        if (ending && event.item_id === lastItem) void finish(true);
        return;
      case "conversation.item.input_audio_transcription.failed":
        void finish(false, `${model} could not transcribe the recording. Try again.`);
        return;
      case "error": {
        const message = redact(event.error?.message ?? "", connection);
        // Stopping before any audio leaves nothing to commit, which is no failure.
        if (ending && /buffer.*(empty|too small)/iu.test(message)) void finish(true);
        else void finish(false, `${host}: ${message || "the live transcription failed."}`);
        return;
      }
    }
  });

  page.on("message", (data, binary) => {
    if (finished) return;
    if (binary) {
      const audio = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
      bytes += audio.length;
      if (bytes > (maxDictationSeconds + 5) * bytesPerSecond) return void finish(false, `Recordings can be up to ${maxDictationSeconds / 60} minutes long.`);
      if (ready) append(audio);
      else waiting.push(audio);
      return;
    }
    if (data.toString() !== JSON.stringify({ type: "end" }) || ending) return;
    ending = true;
    timer = setTimeout(() => void finish(false, "The last words did not arrive in time. What came is in the box."), finishTimeout);
    if (!bytes) return void finish(true);
    if (ready) openai.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
  });
  // Closing the chat, or cancelling, ends the session at OpenAI too; the audio already sent is still logged.
  page.on("close", () => void finish(false));
}
