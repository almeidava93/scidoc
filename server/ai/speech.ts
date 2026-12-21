import { toFile } from "openai";
import { z } from "zod";
import { isLiveModel, maxDictationSeconds, speechSampleRate } from "../../shared/speech.ts";
import { isLocal, type Provider, providerNames, type ResolvedConnection, type SavedConnection } from "./connections.ts";
import { listSpeechPrice } from "./price-list.ts";
import { explain, geminiClient, listModels, type ModelOption, newestFirst, openAIClient, ProviderError, record, type TokenUsage } from "./providers.ts";
import type { PriceSource } from "./pricing.ts";

/**
 * Dictation through an AI connection: the page records the author, converts the audio to 16 kHz mono WAV, and sends
 * it here; the connection's provider returns the text. Local models run in the page instead and never come here.
 */

/** Providers with a speech-to-text API. Anthropic and Ollama have none. */
export const speechProviders: Provider[] = ["openai", "gemini", "openai-compatible"];
export const transcribes = (provider: Provider) => speechProviders.includes(provider);

export const transcribeRequest = z.object({
  connectionId: z.string().regex(/^[a-z0-9-]{1,40}$/u),
  model: z.string().trim().min(1).max(200),
  /** ISO 639-1, or null to let the model detect the language. */
  language: z.string().regex(/^[a-z]{2,3}$/u).nullable(),
  /** A WAV file, base64-encoded. */
  audio: z.string().min(1).max(Math.ceil((maxDictationSeconds * speechSampleRate * 2 + 1024) * 4 / 3) + 16),
});
export type TranscribeRequest = z.infer<typeof transcribeRequest>;

/** Checks the WAV header and returns the audio's length in seconds. */
export function wavSeconds(wav: Buffer) {
  if (wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    throw new ProviderError("The recording is not a WAV file.");
  }
  const byteRate = wav.readUInt32LE(28);
  if (!byteRate) throw new ProviderError("The recording is not a WAV file.");
  return Math.max(0, (wav.length - 44) / byteRate);
}

const transcribeTimeout = 120_000;
/** OpenAI's streaming speech models, such as gpt-live-transcribe and gpt-realtime-whisper, which take no recorded file. */
const streamingOnly = /realtime|live/u;
const geminiPrompt = "Transcribe this recording exactly as spoken, in the language spoken. Answer with the transcript only: "
  + "no quotation marks, notes, timestamps or speaker labels. If nothing is said, answer with nothing.";

/** Models that can transcribe, for the dictation settings. */
export async function listSpeechModels(connection: ResolvedConnection): Promise<ModelOption[]> {
  if (!transcribes(connection.provider)) throw new ProviderError(`${providerNames[connection.provider]} has no speech-to-text API.`);
  try {
    if (connection.provider === "openai") {
      const models: (ModelOption & { date?: number })[] = [];
      for await (const model of openAIClient(connection).models.list()) {
        // Realtime and live models stream over a WebSocket; the file transcription API refuses them.
        // Live models stream through SciDoc's server (speech-live.ts); other realtime models are for voice conversations.
        if (!/whisper|transcribe/u.test(model.id) || (streamingOnly.test(model.id) && !isLiveModel("openai", model.id))) continue;
        models.push({ id: model.id, name: isLiveModel("openai", model.id) ? `${model.id} (live)` : model.id, date: model.created * 1000 });
      }
      return newestFirst(models);
    }
    if (connection.provider === "openai-compatible") {
      // Speech servers list their models under many names; those that sound like speech models come first.
      const models = await listModels(connection).catch((error: { status?: number }) => {
        if (error.status === 404 || error.status === 405 || error.status === 501) return [];
        throw error;
      });
      const speech = /whisper|transcri|speech|stt|asr|parakeet|canary|moonshine|voxtral/iu;
      return [...models.filter(({ id }) => speech.test(id)), ...models.filter(({ id }) => !speech.test(id))];
    }
    // Gemini models take audio in the same requests as text.
    return (await listModels(connection)).filter(({ id }) => !/embedding|imagen|veo|tts|image/u.test(id));
  } catch (error) {
    throw explain(error, connection);
  }
}

/** Sends the recording to the connection's provider and returns what was said. */
export async function transcribe(connection: ResolvedConnection, request: TranscribeRequest, usage: TokenUsage) {
  const wav = Buffer.from(request.audio, "base64");
  const seconds = wavSeconds(wav);
  if (seconds > maxDictationSeconds + 5) throw new ProviderError(`Recordings can be up to ${maxDictationSeconds / 60} minutes long.`);
  try {
    if (connection.provider === "openai" || connection.provider === "openai-compatible") {
      const result = await openAIClient(connection, transcribeTimeout).audio.transcriptions.create({
        file: await toFile(wav, "dictation.wav", { type: "audio/wav" }),
        model: request.model,
        ...(request.language && { language: request.language }),
        response_format: "json",
      });
      const reported = (result as { usage?: { type?: string; input_tokens?: number; output_tokens?: number;
        input_token_details?: { audio_tokens?: number } } }).usage;
      record(usage, reported?.type === "tokens"
        ? { input: reported.input_token_details?.audio_tokens ?? reported.input_tokens, output: reported.output_tokens, model: request.model }
        : { model: request.model });
      return { text: result.text.trim(), seconds };
    }
    if (connection.provider === "gemini") {
      const language = request.language ? ` The speaker is speaking the language with ISO code “${request.language}”.` : "";
      const response = await geminiClient(connection, transcribeTimeout).models.generateContent({
        model: request.model,
        contents: [{ role: "user", parts: [{ inlineData: { mimeType: "audio/wav", data: request.audio } }, { text: geminiPrompt + language }] }],
      });
      const audioTokens = response.usageMetadata?.promptTokensDetails?.find(({ modality }) => modality === "AUDIO")?.tokenCount;
      record(usage, {
        input: audioTokens ?? response.usageMetadata?.promptTokenCount, output: response.usageMetadata?.candidatesTokenCount,
        model: response.modelVersion || request.model,
      });
      return { text: (response.text ?? "").trim(), seconds };
    }
  } catch (error) {
    // OpenAI answers 404 for a model its transcription API does not serve, rather than saying so.
    if ((error as { status?: number }).status === 404 && connection.provider === "openai") {
      throw new ProviderError(`${request.model} cannot transcribe a recording${streamingOnly.test(request.model) ? ": it is for live conversations" : ""}. `
        + "Choose another model in AI → Dictation, such as gpt-live-transcribe or gpt-4o-mini-transcribe.");
    }
    throw explain(error, connection);
  }
  throw new ProviderError(`${providerNames[connection.provider]} has no speech-to-text API.`);
}

/**
 * What a transcription cost: per minute for models priced by the second, per audio token for the rest. Free on this
 * computer; null when the price is unknown. A connection's own prices are for text tokens, so they are not used.
 */
export async function speechCost(connection: SavedConnection, usage: TokenUsage, seconds: number): Promise<{ cost: number | null; source: PriceSource | null }> {
  const listed = await listSpeechPrice(connection.provider, usage.model || connection.model);
  if (listed?.perMinute !== null && listed?.perMinute !== undefined) return { cost: listed.perMinute * seconds / 60, source: "list" };
  if (listed?.audioInput !== null && listed?.audioInput !== undefined && usage.inputTokens !== null) {
    return { cost: (usage.inputTokens * listed.audioInput + (usage.outputTokens ?? 0) * (listed.output ?? 0)) / 1_000_000, source: "list" };
  }
  if (isLocal(connection)) return { cost: 0, source: "local" };
  return { cost: null, source: null };
}
