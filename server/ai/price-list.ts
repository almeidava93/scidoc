import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { configDirectory } from "./connections.ts";

/**
 * Model prices from LiteLLM's community-maintained list (MIT licence):
 * https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json
 *
 * SciDoc ships a trimmed copy (prices.json beside this file, refreshed with `npm run prices`) so costs
 * work offline. AI → AI connections → Update prices downloads the latest list into the settings
 * folder; that download is the only network request this module makes, and it sends nothing about the
 * user or the document.
 */

export const priceListUrl = process.env.SCIDOC_PRICE_LIST_URL
  || "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

const perMillion = z.number().nonnegative().max(100_000);
/** US dollars per million tokens: input, output, and cached input when the list gives it. */
const prices = z.tuple([perMillion, perMillion, perMillion.nullable()]);
export const priceList = z.strictObject({
  version: z.literal(1),
  /** When the list was downloaded from LiteLLM. */
  updated: z.iso.datetime(),
  models: z.record(z.string().min(1).max(200), prices),
  /**
   * Speech-to-text models, for dictation: US dollars per minute of audio, or per million audio input tokens and
   * per million output tokens. Lists saved before dictation have none.
   */
  speech: z.record(z.string().min(1).max(200), z.tuple([perMillion.nullable(), perMillion.nullable(), perMillion.nullable()])).optional(),
});
export type PriceList = z.infer<typeof priceList>;

const rawEntry = z.looseObject({
  mode: z.string().optional(),
  input_cost_per_token: z.number().nonnegative().optional(),
  output_cost_per_token: z.number().nonnegative().optional(),
  cache_read_input_token_cost: z.number().nonnegative().nullable().optional(),
  input_cost_per_second: z.number().nonnegative().optional(),
  input_cost_per_audio_token: z.number().nonnegative().optional(),
});
/** Text models; images, audio, embeddings and the like are priced differently (speech is kept apart). */
const textModes = new Set(["chat", "completion", "responses"]);

/** Keeps the text models' token prices from LiteLLM's full list, per million tokens. */
export function trimPriceList(raw: unknown, updated = new Date()): PriceList {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("The price list is not a JSON object.");
  const models: PriceList["models"] = {};
  const speech: NonNullable<PriceList["speech"]> = {};
  // Rounding to a millionth of a dollar removes floating-point noise such as 2.0000000000000003.
  const million = (perToken: number) => Math.round(perToken * 1e12) / 1e6;
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    const entry = rawEntry.safeParse(value);
    if (!entry.success || name.length > 200) continue;
    // Transcription models priced by the second, and models that take audio priced by the audio token.
    const { input_cost_per_second: perSecond, input_cost_per_audio_token: perAudioToken } = entry.data;
    if (entry.data.mode === "audio_transcription" && perSecond !== undefined) {
      speech[name] = [Math.round(perSecond * 60 * 1e6) / 1e6, null, null];
    } else if (perAudioToken !== undefined && ["audio_transcription", ...textModes].includes(entry.data.mode ?? "")) {
      speech[name] = [null, million(perAudioToken), entry.data.output_cost_per_token === undefined ? null : million(entry.data.output_cost_per_token)];
    }
    if (!textModes.has(entry.data.mode ?? "")) continue;
    const { input_cost_per_token: input, output_cost_per_token: output, cache_read_input_token_cost: cached } = entry.data;
    if (input === undefined || output === undefined) continue;
    models[name] = [million(input), million(output), cached === undefined || cached === null ? null : million(cached)];
  }
  if (!Object.keys(models).length) throw new Error("The price list has no text models.");
  return priceList.parse({ version: 1, updated: updated.toISOString(), models, speech });
}

const bundledFile = new URL("./prices.json", import.meta.url);
const downloadedPath = () => join(configDirectory(), "prices.json");

async function readList(path: string | URL) {
  const text = await readFile(path, "utf8").catch(() => null);
  if (text === null) return null;
  const parsed = priceList.safeParse(JSON.parse(text));
  return parsed.success ? parsed.data : null;
}

let cached: { list: PriceList; source: "bundled" | "downloaded"; stamp: number } | null = null;

/** The newer of the bundled list and the one downloaded with Update prices, reread when the download changes. */
export async function currentPriceList() {
  const stamp = (await stat(downloadedPath()).catch(() => null))?.mtimeMs ?? -1;
  if (cached?.stamp === stamp) return cached;
  const bundled = await readList(bundledFile);
  const downloaded = await readList(downloadedPath()).catch(() => null);
  if (downloaded && (!bundled || downloaded.updated >= bundled.updated)) cached = { list: downloaded, source: "downloaded", stamp };
  else if (bundled) cached = { list: bundled, source: "bundled", stamp };
  else throw new Error("SciDoc's bundled price list is missing.");
  return cached;
}

/** Downloads LiteLLM's latest list, keeps the text models, and saves it in the settings folder. */
export async function updatePriceList() {
  const response = await fetch(priceListUrl, { signal: AbortSignal.timeout(60_000), redirect: "error" });
  if (!response.ok) throw new Error(`The price list could not be downloaded (HTTP ${response.status}).`);
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > 50 * 1024 * 1024) throw new Error("The price list is unexpectedly large.");
  const text = await response.text();
  if (text.length > 50 * 1024 * 1024) throw new Error("The price list is unexpectedly large.");
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("The downloaded price list is not valid JSON."); }
  const list = trimPriceList(raw);
  const path = downloadedPath();
  // The settings folder exists only once a connection has been saved.
  await mkdir(configDirectory(), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(list)}\n`);
  await rename(temporary, path);
  cached = null;
  return currentPriceList();
}

/**
 * The list's price for a model. Names are tried as given, then with the provider's prefix in the
 * list (gemini/…), then, for gateway names such as anthropic/claude-opus-5-5, without the vendor.
 */
export async function listPrice(provider: string, model: string) {
  const { list } = await currentPriceList();
  const bare = model.replace(/^models\//u, "");
  const names = [bare, ...(provider === "gemini" ? [`gemini/${bare}`] : []), ...(bare.includes("/") ? [bare.slice(bare.lastIndexOf("/") + 1)] : [])];
  for (const name of names) {
    const found = list.models[name];
    if (found) return { name, input: found[0], output: found[1], cachedInput: found[2] };
  }
  return null;
}

/**
 * The list's price for a speech-to-text model: per minute of audio, or per million audio input tokens and per million
 * output tokens. Names are tried as listPrice tries them.
 */
export async function listSpeechPrice(provider: string, model: string) {
  const { list } = await currentPriceList();
  // A list downloaded by an earlier SciDoc has no speech prices; the bundled one does.
  const speech = list.speech ?? (await readList(bundledFile))?.speech;
  const bare = model.replace(/^models\//u, "");
  const names = [bare, ...(provider === "gemini" ? [`gemini/${bare}`] : []), ...(bare.includes("/") ? [bare.slice(bare.lastIndexOf("/") + 1)] : [])];
  for (const name of names) {
    const found = speech?.[name];
    if (found) return { name, perMinute: found[0], audioInput: found[1], output: found[2] };
  }
  return null;
}
