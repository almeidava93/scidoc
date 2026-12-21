import { z } from "zod";

/**
 * Dictation in the AI chat: the author speaks, a speech-to-text model writes it into the message box.
 *
 * The audio goes to one of two kinds of source:
 * - a model on this computer that SciDoc downloads and runs itself (Whisper, through transformers.js in a browser
 *   worker), so the audio never leaves the computer; or
 * - an AI connection whose provider transcribes speech: OpenAI, Google Gemini, or an OpenAI-compatible endpoint, which
 *   includes speech servers running on this computer (Speaches, LocalAI, whisper.cpp's server) as well as Groq and
 *   other hosted services.
 */

/** Whisper takes 16 kHz mono audio; recordings are made at that rate before they go anywhere. */
export const speechSampleRate = 16_000;
/** OpenAI's realtime transcription takes 24 kHz mono 16-bit PCM. */
export const liveSampleRate = 24_000;

/**
 * Models that stream: they transcribe as the author speaks, over a WebSocket held by SciDoc's server, and take no
 * recorded file. OpenAI's gpt-live-transcribe is one.
 */
export const isLiveModel = (provider: string, model: string) => provider === "openai" && /^gpt-live-transcribe/u.test(model);
/** Ten minutes: about 19 MB of 16-bit audio, under OpenAI's 25 MB limit for one file. */
export const maxDictationSeconds = 600;

/** A Hugging Face model repository, such as onnx-community/whisper-base. */
export const localModelId = z.string().trim().max(120).regex(/^[A-Za-z0-9][\w.-]{0,59}\/[A-Za-z0-9][\w.-]{0,59}$/u,
  "Enter a Hugging Face model as owner/name, such as onnx-community/whisper-base.").refine((id) => !id.includes(".."), "Enter a Hugging Face model as owner/name.");

export const dictationSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("local"), model: localModelId }),
  z.object({ kind: z.literal("connection"), connectionId: z.string().regex(/^[a-z0-9-]{1,40}$/u), model: z.string().trim().min(1).max(200) }),
]);
export type DictationSource = z.infer<typeof dictationSource>;

/** "document" follows the manuscript's language; "auto" lets the model detect it; otherwise an ISO 639-1 code. */
export const dictationLanguage = z.string().regex(/^(document|auto|[a-z]{2,3})$/u);

export const dictationSettings = z.object({
  source: dictationSource.nullable().default(null),
  language: dictationLanguage.default("document"),
  /** Show the words as the author speaks; models on this computer then transcribe again every few seconds. */
  live: z.boolean().default(true),
});
export type DictationSettings = z.infer<typeof dictationSettings>;

/** The weights to load for each part of the model: fp32 is full precision, q8 and q4 are smaller and faster. */
export const modelPrecision = z.enum(["fp32", "fp16", "q8", "q4"]);
export type ModelPrecision = z.infer<typeof modelPrecision>;

export interface CatalogModel {
  id: string;
  name: string;
  /** What it is good for, in a few words. */
  note: string;
  encoder: ModelPrecision;
  decoder: ModelPrecision;
  /** Megabytes to download, rounded; the exact size comes from Hugging Face when it is installed. */
  megabytes: number;
}

/**
 * Models SciDoc suggests, smallest first. All are OpenAI's Whisper, converted to ONNX by Hugging Face's
 * onnx-community. Any other Whisper or Moonshine model in that format can be added by its name.
 */
export const speechCatalog: CatalogModel[] = [
  { id: "onnx-community/whisper-tiny", name: "Whisper Tiny", note: "Fastest; fine for short, clear messages", encoder: "fp32", decoder: "q8", megabytes: 70 },
  { id: "onnx-community/whisper-base", name: "Whisper Base", note: "Fast, and better with accents and terms", encoder: "fp32", decoder: "q8", megabytes: 140 },
  { id: "onnx-community/whisper-small", name: "Whisper Small", note: "Accurate; slower without a graphics card", encoder: "fp32", decoder: "q8", megabytes: 515 },
  { id: "onnx-community/whisper-large-v3-turbo", name: "Whisper Large v3 Turbo", note: "Most accurate; best with a graphics card", encoder: "q4", decoder: "q4", megabytes: 765 },
];

/** A model installed on this computer, as the server lists it. */
export interface InstalledModel {
  id: string;
  name: string;
  revision: string;
  type: "whisper" | "moonshine";
  encoder: ModelPrecision;
  decoder: ModelPrecision;
  bytes: number;
  installedAt: string;
}

/** The language Whisper is told, from the setting and the manuscript's language tag (pt-BR → pt); null to detect it. */
export function whisperLanguage(setting: string, documentLanguage: string) {
  if (setting === "auto") return null;
  if (setting === "document") return documentLanguage.split("-")[0]?.toLowerCase() || null;
  return setting;
}

/** Languages offered in the dictation settings, besides following the document or detecting it. */
export const dictationLanguages: [code: string, name: string][] = [
  ["en", "English"], ["pt", "Portuguese"], ["es", "Spanish"], ["fr", "French"], ["de", "German"], ["it", "Italian"],
  ["nl", "Dutch"], ["pl", "Polish"], ["tr", "Turkish"], ["ru", "Russian"], ["uk", "Ukrainian"], ["sv", "Swedish"],
  ["da", "Danish"], ["no", "Norwegian"], ["fi", "Finnish"], ["cs", "Czech"], ["el", "Greek"], ["he", "Hebrew"],
  ["ar", "Arabic"], ["hi", "Hindi"], ["zh", "Chinese"], ["ja", "Japanese"], ["ko", "Korean"], ["id", "Indonesian"],
  ["vi", "Vietnamese"], ["ca", "Catalan"],
];
