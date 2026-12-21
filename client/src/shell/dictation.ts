import type { UsageEntry } from "../../../shared/ai-usage.ts";
import {
  type CatalogModel, type DictationSettings, type InstalledModel, isLiveModel, liveSampleRate, maxDictationSeconds, speechSampleRate,
} from "../../../shared/speech.ts";
// A file of its own, not inlined as a data: URL, which the desktop app's content security policy refuses.
import captureWorklet from "./pcmCapture.worklet.js?url&no-inline";
import type { SpeechReply, SpeechRequest } from "./speechWorker.ts";

/**
 * Dictation in the AI chat: records the microphone and has it transcribed by a model on this computer (in a worker)
 * or by an AI connection (through SciDoc's server), live where the model allows. Nothing is kept: the audio lives in
 * memory until the text comes back.
 */

export interface DictationConnection {
  id: string;
  name: string;
  provider: "openai" | "gemini" | "openai-compatible";
  host: string;
  local: boolean;
}

export interface DictationState {
  settings: DictationSettings;
  connections: DictationConnection[];
  catalog: CatalogModel[];
  installed: InstalledModel[];
  install: {
    job: { id: string; received: number; total: number; message: string } | null;
    last: { id: string; ok: boolean; message: string } | null;
  };
}

export class DictationError extends Error {
  /** True when the author has to choose a source in the dictation settings first. */
  constructor(message: string, readonly needsSettings = false) {
    super(message);
  }
}

export async function dictationCall<T = DictationState>(path: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  const response = await fetch(path, {
    method: init?.method ?? (init?.body === undefined ? "GET" : "POST"),
    headers: init?.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    signal: init?.signal,
  });
  const result = await response.json().catch(() => ({})) as T & { error?: string; needsConnection?: boolean };
  if (!response.ok) throw new DictationError(result.error ?? `SciDoc's server answered ${response.status}.`, Boolean(result.needsConnection));
  return result;
}

// Recording -------------------------------------------------------------------------------------------------

/** Why the microphone could not be used, in words the author can act on. */
function microphoneProblem(error: unknown) {
  const name = (error as { name?: string }).name;
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "SciDoc may not use the microphone. Allow it for this page in the browser's site settings; on a Mac, also in "
      + "System Settings → Privacy & Security → Microphone.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found. Connect one, then try again.";
  if (name === "NotReadableError") return "The microphone is in use by another app, or the system blocked it.";
  if (!navigator.mediaDevices?.getUserMedia) return "This browser cannot record audio here.";
  return `The microphone could not be used: ${(error as Error).message ?? error}`;
}

/** The microphone, as mono samples at `rate`, kept in memory and handed out a tenth of a second at a time. */
class Recording {
  readonly started = performance.now();
  private readonly chunks: Float32Array[] = [];
  length = 0;
  private readonly analyser: AnalyserNode;
  private readonly levels = new Float32Array(1024);
  private stopped = false;

  private constructor(readonly rate: number, private readonly stream: MediaStream, private readonly context: AudioContext,
    capture: AudioWorkletNode, onChunk: (samples: Float32Array) => void) {
    const source = context.createMediaStreamSource(stream);
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 1024;
    source.connect(this.analyser);
    source.connect(capture);
    capture.port.onmessage = (event: MessageEvent<Float32Array>) => {
      if (this.stopped) return;
      this.chunks.push(event.data);
      this.length += event.data.length;
      onChunk(event.data);
    };
  }

  static async start(rate: number, onChunk: (samples: Float32Array) => void = () => {}) {
    // Made before waiting for the microphone, while the click still counts as the author's, so it is not suspended.
    // The browser converts the microphone to this rate.
    const context = new AudioContext({ sampleRate: rate });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (error) {
      void context.close();
      throw new DictationError(microphoneProblem(error));
    }
    try {
      await context.audioWorklet.addModule(captureWorklet);
      if (context.state === "suspended") await context.resume().catch(() => {});
      return new Recording(rate, stream, context, new AudioWorkletNode(context, "pcm-capture"), onChunk);
    } catch (error) {
      for (const track of stream.getTracks()) track.stop();
      void context.close();
      throw new DictationError(`The microphone could not be recorded: ${(error as Error).message}`);
    }
  }

  get seconds() {
    return (performance.now() - this.started) / 1000;
  }

  /** How loud the microphone is now, from 0 to 1, for the meter. */
  level() {
    if (this.stopped) return 0;
    this.analyser.getFloatTimeDomainData(this.levels);
    let sum = 0;
    for (const value of this.levels) sum += value * value;
    return Math.min(1, Math.sqrt(sum / this.levels.length) * 4);
  }

  /** A copy of the samples from `from` to `to`. */
  samples(from = 0, to = this.length) {
    const out = new Float32Array(Math.max(0, to - from));
    let offset = 0;
    for (const chunk of this.chunks) {
      const begin = Math.max(from - offset, 0);
      const finish = Math.min(to - offset, chunk.length);
      if (finish > begin) out.set(chunk.subarray(begin, finish), offset + begin - from);
      offset += chunk.length;
      if (offset >= to) break;
    }
    return out;
  }

  /** Where between `from` and `to` the author pauses most, so text is cut between words rather than inside one. */
  quietest(from: number, to: number) {
    const audio = this.samples(from, to);
    const frame = Math.round(this.rate / 20);
    let best = audio.length;
    let quietest = Number.POSITIVE_INFINITY;
    for (let i = 0; i + frame <= audio.length; i += frame) {
      let sum = 0;
      for (let j = i; j < i + frame; j++) sum += audio[j] * audio[j];
      if (sum < quietest) { quietest = sum; best = i + frame / 2; }
    }
    return from + Math.round(best);
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    for (const track of this.stream.getTracks()) track.stop();
    void this.context.close();
  }

  /** Forgets the audio. */
  discard() {
    this.stop();
    this.chunks.length = 0;
    this.length = 0;
  }
}

/** 16-bit PCM WAV, which every provider accepts. */
export function encodeWav(samples: Float32Array) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, speechSampleRate, true);
  view.setUint32(28, speechSampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  return new Blob([buffer], { type: "audio/wav" });
}

/** 16-bit little-endian PCM, as OpenAI's live transcription takes it. */
function pcm16(samples: Float32Array) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.max(-1, Math.min(1, samples[i])) * 0x7fff;
  return out.buffer;
}

function base64(blob: Blob) {
  return new Promise<string>((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result).slice(String(reader.result).indexOf(",") + 1));
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(blob);
  });
}

// Transcribing on this computer -----------------------------------------------------------------------------

let worker: Worker | null = null;
let requests = 0;

/** Transcribes on this computer. The worker stays alive, so the model loads once per session. */
function transcribeHere(model: InstalledModel, audio: Float32Array, language: string | null, onStatus: (status: string) => void, signal: AbortSignal) {
  worker ??= new Worker(new URL("./speechWorker.ts", import.meta.url), { type: "module" });
  const running = worker;
  const id = ++requests;
  return new Promise<string>((done, fail) => {
    if (signal.aborted) return fail(new DOMException("Stopped", "AbortError"));
    const stop = () => {
      // A model mid-transcription cannot be interrupted, so the worker goes, and the next dictation loads the model again.
      running.terminate();
      if (worker === running) worker = null;
      fail(new DOMException("Stopped", "AbortError"));
    };
    signal.addEventListener("abort", stop, { once: true });
    const listen = (event: MessageEvent<SpeechReply>) => {
      const reply = event.data;
      if (reply.id !== id) return;
      if (reply.kind === "loading") onStatus(reply.percent === null ? `Loading ${model.name}…` : `Loading ${model.name}… ${reply.percent}%`);
      else if (reply.kind === "transcribing") onStatus("Transcribing…");
      else {
        running.removeEventListener("message", listen);
        signal.removeEventListener("abort", stop);
        if (reply.kind === "done") done(reply.text);
        else fail(new DictationError(`${model.name} could not transcribe the recording: ${reply.message}`));
      }
    };
    running.addEventListener("message", listen);
    running.addEventListener("error", (event) => fail(new DictationError(`The speech model could not start: ${event.message}`)), { once: true });
    const request: SpeechRequest = { id, model: { id: model.id, type: model.type, encoder: model.encoder, decoder: model.decoder }, audio, language };
    running.postMessage(request, [audio.buffer]);
  });
}

const join = (...parts: string[]) => parts.map((part) => part.trim()).filter(Boolean).join(" ");

// Dictation ---------------------------------------------------------------------------------------------------

export interface DictationEvents {
  /** The words so far; while the author speaks they may still change. */
  onText: (text: string) => void;
  /** What is happening, for the line under the box. */
  onStatus: (status: string | null) => void;
  /** The recording reached its longest; the author's ✓ is pressed for them. */
  onLimit: () => void;
}

/**
 * One dictation, from the microphone to text, with the source the author chose:
 * - a live model through an AI connection (OpenAI's gpt-live-transcribe): the audio streams to SciDoc's server, which
 *   holds the session with OpenAI, and the words come back as the author speaks;
 * - a model on this computer, live: the part not yet final is transcribed again every couple of seconds, and every
 *   20 seconds or so, at a pause, a stretch is transcribed once more and fixed;
 * - anything else: the recording is transcribed once the author stops.
 */
export class Dictation {
  private readonly controller = new AbortController();
  private limit = 0;
  /** Live on this computer: text fixed so far, and the sample it reaches. */
  private fixed = "";
  private fixedTo = 0;
  private tail = "";
  private previewing: Promise<void> | null = null;
  private previewTimer = 0;
  /** Live through a connection. */
  private socket: WebSocket | null = null;
  private parts = new Map<string, { text: string; final: boolean }>();
  private ended: Promise<void> | null = null;
  private failure: DictationError | null = null;

  private constructor(private readonly state: DictationState, private readonly language: string | null,
    private readonly events: DictationEvents, readonly live: boolean, private readonly model: InstalledModel | null) {}

  private recording: Recording | null = null;

  static async start(state: DictationState, language: string | null, events: DictationEvents) {
    const { source } = state.settings;
    if (!source) throw new DictationError("Choose how to turn speech into text first.", true);
    let model: InstalledModel | null = null;
    let streams = false;
    if (source.kind === "local") {
      model = state.installed.find(({ id }) => id === source.model) ?? null;
      if (!model) throw new DictationError("The chosen model is no longer on this computer. Choose another.", true);
    } else {
      const connection = state.connections.find(({ id }) => id === source.connectionId);
      if (!connection) throw new DictationError("That connection no longer exists. Choose another.", true);
      streams = isLiveModel(connection.provider, source.model);
    }
    const dictation = new Dictation(state, language, events, streams || (model !== null && state.settings.live), model);
    if (streams && source.kind === "connection") {
      dictation.recording = await Recording.start(liveSampleRate, (samples) => dictation.stream(samples));
      dictation.connect(source.connectionId, source.model);
    } else {
      dictation.recording = await Recording.start(speechSampleRate);
      if (dictation.live) dictation.schedulePreview();
    }
    dictation.limit = window.setTimeout(events.onLimit, maxDictationSeconds * 1000);
    return dictation;
  }

  get seconds() {
    return this.recording?.seconds ?? 0;
  }

  level() {
    return this.recording?.level() ?? 0;
  }

  // Live through a connection ---------------------------------------------------------------------------------

  private connect(connectionId: string, model: string) {
    const address = new URL("/api/ai/dictation/live", window.location.href);
    address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
    address.search = new URLSearchParams({ connectionId, model, ...(this.language && { language: this.language }) }).toString();
    const socket = new WebSocket(address);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    this.ended = new Promise((done) => {
      socket.addEventListener("message", (event) => {
        const message = JSON.parse(String(event.data)) as { type: string; item?: string; text?: string; final?: boolean; message?: string };
        if (message.type === "text" && message.item) {
          const part = this.parts.get(message.item) ?? { text: "", final: false };
          // Words arrive as additions, then the whole part once it is final.
          this.parts.set(message.item, message.final ? { text: message.text ?? "", final: true } : { text: part.text + (message.text ?? ""), final: false });
          this.events.onText(join(...[...this.parts.values()].map(({ text }) => text)));
        } else if (message.type === "error") {
          this.failure = new DictationError(message.message ?? "The live transcription failed.");
          // The microphone stops: nothing more would be heard.
          this.recording?.stop();
          this.events.onStatus(null);
        }
      });
      socket.addEventListener("close", () => done());
      socket.addEventListener("error", () => { this.failure ??= new DictationError("SciDoc's server closed the live transcription. Try again."); });
    });
  }

  private stream(samples: Float32Array) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(pcm16(samples));
    else if (this.socket?.readyState === WebSocket.CONNECTING) {
      const socket = this.socket;
      socket.addEventListener("open", () => socket.send(pcm16(samples)), { once: true });
    }
  }

  // Live on this computer ---------------------------------------------------------------------------------------

  private schedulePreview() {
    this.previewTimer = window.setTimeout(() => {
      this.previewing = this.preview().finally(() => {
        this.previewing = null;
        if (!this.controller.signal.aborted && this.recording && !this.stopping) this.schedulePreview();
      });
    }, 1500);
  }

  private stopping = false;

  /** Transcribes what is not fixed yet; past about 20 seconds, fixes the stretch up to a pause. */
  private async preview() {
    const recording = this.recording;
    const model = this.model;
    if (!recording || !model) return;
    const rate = recording.rate;
    const now = recording.length;
    if (now - this.fixedTo < rate) return;
    const status = (text: string) => { if (!this.stopping && /^Loading/u.test(text)) this.events.onStatus(text); };
    try {
      if (now - this.fixedTo > 20 * rate) {
        const cut = recording.quietest(now - 6 * rate, now - rate);
        const text = await transcribeHere(model, recording.samples(this.fixedTo, cut), this.language, status, this.controller.signal);
        this.fixed = join(this.fixed, text);
        this.fixedTo = cut;
        this.tail = "";
      } else {
        this.tail = await transcribeHere(model, recording.samples(this.fixedTo, now), this.language, status, this.controller.signal);
      }
      this.events.onStatus(null);
      if (!this.stopping) this.events.onText(join(this.fixed, this.tail));
    } catch (error) {
      if ((error as Error).name === "AbortError") return;
      // A failed preview leaves the words as they were; the transcription after ✓ says what went wrong.
    }
  }

  // Ending ----------------------------------------------------------------------------------------------------

  /** Stops listening and returns all the words. */
  async finish(): Promise<string> {
    const recording = this.recording;
    if (!recording) return "";
    this.stopping = true;
    window.clearTimeout(this.limit);
    window.clearTimeout(this.previewTimer);
    recording.stop();
    const signal = this.controller.signal;
    const status = (text: string | null) => { if (!signal.aborted) this.events.onStatus(text); };
    try {
      if (this.socket) {
        status("Finishing the transcription…");
        if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: "end" }));
        else if (this.socket.readyState === WebSocket.CONNECTING) this.socket.addEventListener("open", () => this.socket?.send(JSON.stringify({ type: "end" })), { once: true });
        await Promise.race([this.ended, new Promise((_, fail) => signal.addEventListener("abort", () => fail(new DOMException("Stopped", "AbortError")), { once: true }))]);
        const text = join(...[...this.parts.values()].map(({ text }) => text));
        if (this.failure && !text) throw this.failure;
        if (this.failure) this.events.onText(text);
        return text;
      }
      if (recording.length - this.fixedTo < recording.rate / 2 && !this.fixed) {
        throw new DictationError("The recording was too short. Press the microphone, speak, then press ✓.");
      }
      // A transcription that is running finishes before the last one starts: the model runs one at a time.
      await this.previewing;
      if (this.model) {
        status(this.tail || this.fixed ? "Finishing the transcription…" : `Transcribing with ${this.model.name}…`);
        const rest = recording.length - this.fixedTo >= recording.rate / 4
          ? await transcribeHere(this.model, recording.samples(this.fixedTo), this.language, (text) => status(text), signal) : "";
        return join(this.fixed, rest);
      }
      const { source } = this.state.settings;
      if (source?.kind !== "connection") return "";
      const connection = this.state.connections.find(({ id }) => id === source.connectionId);
      status(`Transcribing with ${connection?.name ?? "the connection"}…`);
      const { text } = await dictationCall<{ text: string; usage: UsageEntry }>("/api/ai/transcribe", {
        body: { connectionId: source.connectionId, model: source.model, language: this.language, audio: await base64(encodeWav(recording.samples())) }, signal,
      });
      return text;
    } finally {
      this.recording = null;
      recording.discard();
      this.socket?.close();
    }
  }

  /** Stops listening and forgets what was said. */
  cancel() {
    this.stopping = true;
    window.clearTimeout(this.limit);
    window.clearTimeout(this.previewTimer);
    this.controller.abort();
    this.recording?.discard();
    this.recording = null;
    this.socket?.close();
  }
}

/** Puts dictated text into the box at the cursor, with a space on either side where the words need one. */
export function insertDictation(value: string, start: number, end: number, text: string) {
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before && !/\s$/u.test(before) ? " " : "";
  const trail = after && !/^[\s.,;:!?)]/u.test(after) ? " " : "";
  const inserted = `${lead}${text}${trail}`;
  return { value: before + inserted + after, caret: before.length + lead.length + text.length };
}

export const formatSeconds = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
