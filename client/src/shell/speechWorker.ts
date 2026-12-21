import { type AutomaticSpeechRecognitionPipeline, env, pipeline } from "@huggingface/transformers";
import runtime from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import binary from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";

/**
 * Runs a speech-to-text model on this computer, off the page's main thread. The model's files come from SciDoc's own
 * server (see server/ai/speech-models.ts), and the ONNX runtime is bundled with SciDoc, so nothing here reaches the
 * network: transformers.js is told never to fetch models or the runtime from anywhere else.
 */

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = "/api/ai/speech/files/";
// The files are already on disk; a second copy in the browser's cache would only take space.
env.useBrowserCache = false;
env.useWasmCache = false;
if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = { mjs: runtime, wasm: binary };

export interface SpeechModel {
  id: string;
  type: "whisper" | "moonshine";
  encoder: string;
  decoder: string;
}

export type SpeechRequest = { id: number; model: SpeechModel; audio: Float32Array; language: string | null };
export type SpeechReply =
  | { id: number; kind: "loading"; percent: number | null }
  | { id: number; kind: "transcribing"; device: string }
  | { id: number; kind: "done"; text: string }
  | { id: number; kind: "error"; message: string };

let loaded: { key: string; device: string; run: AutomaticSpeechRecognitionPipeline } | null = null;
/** Set once the graphics card has failed, so later recordings go straight to the processor. */
let gpuFailed = false;

/** Whether a graphics card can run the model: WebGPU must exist and give an adapter, which it does not on every computer. */
async function hasGPU() {
  if (gpuFailed) return false;
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return Boolean(gpu && await gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function load(model: SpeechModel, report: (percent: number | null) => void) {
  const key = JSON.stringify(model);
  if (loaded?.key === key) return loaded;
  loaded = null;
  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (event: { status: string; file?: string; loaded?: number; total?: number }) => {
    if (event.status !== "progress" || !event.file || !event.total) return;
    files.set(event.file, { loaded: event.loaded ?? 0, total: event.total });
    const totals = [...files.values()].reduce((sum, file) => ({ loaded: sum.loaded + file.loaded, total: sum.total + file.total }), { loaded: 0, total: 0 });
    report(totals.total ? Math.floor(100 * totals.loaded / totals.total) : null);
  };
  const options = { dtype: { encoder_model: model.encoder, decoder_model_merged: model.decoder }, progress_callback } as const;
  // A graphics card makes the larger models usable; without one, or if it fails, the processor runs them.
  const devices = await hasGPU() ? ["webgpu", "wasm"] as const : ["wasm"] as const;
  let failure: unknown;
  for (const device of devices) {
    try {
      // biome-ignore lint/suspicious/noExplicitAny: transformers.js's dtype type lists every precision name it knows.
      const run = await pipeline("automatic-speech-recognition", model.id, { ...options, device } as any) as AutomaticSpeechRecognitionPipeline;
      loaded = { key, device, run };
      return loaded;
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

/** Whisper writes what it hears in silence or noise as tags such as [BLANK_AUDIO] or (music); they are not words. */
function cleanTranscript(text: string) {
  return text.replace(/\[[^\]]{0,40}\]|\((?:music|applause|laughter|silence|inaudible)[^)]{0,20}\)/giu, " ").replace(/\s+/gu, " ").trim();
}

self.addEventListener("message", async (event: MessageEvent<SpeechRequest>) => {
  const { id, model, audio, language } = event.data;
  // The page's types are the window's; in a worker, postMessage takes just the message.
  const post = (reply: SpeechReply) => (self as unknown as { postMessage(message: SpeechReply): void }).postMessage(reply);
  try {
    const options = {
      // Long recordings are transcribed thirty seconds at a time, overlapping so no word is cut.
      chunk_length_s: 30, stride_length_s: 5,
      // English-only Whisper models (named .en) and Moonshine take neither a language nor a task.
      ...(model.type === "whisper" && !/\.en$/iu.test(model.id) && { task: "transcribe", ...(language && { language }) }),
    };
    let current = await load(model, (percent) => post({ id, kind: "loading", percent }));
    post({ id, kind: "transcribing", device: current.device });
    let output: Awaited<ReturnType<AutomaticSpeechRecognitionPipeline>>;
    try {
      output = await current.run(audio, options);
    } catch (error) {
      // A graphics card can fail only once the model runs; the processor then takes over.
      if (current.device !== "webgpu") throw error;
      gpuFailed = true;
      loaded = null;
      current = await load(model, (percent) => post({ id, kind: "loading", percent }));
      post({ id, kind: "transcribing", device: current.device });
      output = await current.run(audio, options);
    }
    const text = (Array.isArray(output) ? output.map((part) => part.text).join(" ") : output.text);
    post({ id, kind: "done", text: cleanTranscript(text) });
  } catch (error) {
    loaded = null;
    post({ id, kind: "error", message: error instanceof Error ? error.message : String(error) });
  }
});
