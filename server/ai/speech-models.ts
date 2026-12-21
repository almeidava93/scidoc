import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { dirname, join, normalize, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import {
  type CatalogModel, type InstalledModel, localModelId, type ModelPrecision, modelPrecision, speechCatalog,
} from "../../shared/speech.ts";
import { configDirectory } from "./connections.ts";

/**
 * Speech-to-text models on this computer: SciDoc downloads a model from Hugging Face once, checks every file against
 * the checksum Hugging Face publishes for it, and serves it to the page, which runs it in a worker. After that,
 * dictating with it needs no network at all.
 *
 * Models live in the settings folder (speech-models/<owner>/<name>), outside every project. Each has a manifest
 * naming the files it may serve, so the route never serves anything else from the folder.
 */

export const huggingFace = () => (process.env.SCIDOC_HF_URL || "https://huggingface.co").replace(/\/+$/u, "");
export const modelsDirectory = () => process.env.SCIDOC_SPEECH_DIR || join(configDirectory(), "speech-models");

const manifest = z.object({
  id: localModelId,
  name: z.string().max(120),
  revision: z.string().max(80),
  /** The architecture from config.json, which decides the options the model takes. */
  type: z.enum(["whisper", "moonshine"]),
  encoder: modelPrecision,
  decoder: modelPrecision,
  files: z.array(z.object({ path: z.string().max(200), size: z.number().int().nonnegative() })).max(40),
  bytes: z.number().int().nonnegative(),
  installedAt: z.iso.datetime(),
});
type Manifest = z.infer<typeof manifest>;

const folderOf = (id: string) => join(modelsDirectory(), ...id.split("/"));

async function readManifest(id: string): Promise<Manifest | null> {
  try {
    const parsed = manifest.parse(JSON.parse(await readFile(join(folderOf(id), "manifest.json"), "utf8")));
    return parsed.id === id ? parsed : null;
  } catch {
    return null;
  }
}

export async function installedModels(): Promise<InstalledModel[]> {
  const found: InstalledModel[] = [];
  const owners = await readdir(modelsDirectory(), { withFileTypes: true }).catch(() => []);
  for (const owner of owners) {
    if (!owner.isDirectory() || owner.name.startsWith(".")) continue;
    for (const model of await readdir(join(modelsDirectory(), owner.name), { withFileTypes: true }).catch(() => [])) {
      if (!model.isDirectory()) continue;
      const saved = await readManifest(`${owner.name}/${model.name}`);
      if (saved) {
        const { files: _, ...shown } = saved;
        found.push(shown);
      }
    }
  }
  return found.sort((a, b) => a.bytes - b.bytes);
}

export async function isInstalled(id: string) {
  return Boolean(await readManifest(id));
}

export async function removeModel(id: string) {
  localModelId.parse(id);
  if (job?.id === id) throw new Error("That model is still downloading. Cancel the download first.");
  await rm(folderOf(id), { recursive: true, force: true });
  // The owner's folder goes too once it is empty.
  await rm(dirname(folderOf(id)), { recursive: false }).catch(() => {});
}

// Installing ---------------------------------------------------------------------------------------------

interface TreeFile {
  type: string;
  path: string;
  size: number;
  /** Git's blob hash for small files. */
  oid: string;
  /** SHA-256 for files kept in Git LFS. */
  lfs?: { oid: string; size: number };
}

/** Files a transformers.js speech model reads besides its weights. The first four are required. */
const requiredFiles = ["config.json", "preprocessor_config.json", "tokenizer.json", "tokenizer_config.json"];
const optionalFiles = ["generation_config.json", "special_tokens_map.json", "added_tokens.json", "vocab.json", "merges.txt", "normalizer.json"];
const suffixes: Record<ModelPrecision, string> = { fp32: "", fp16: "_fp16", q8: "_quantized", q4: "_q4" };
const speechModelTypes = ["whisper", "moonshine"] as const;
type SpeechModelType = (typeof speechModelTypes)[number];

/** One download at a time; the page polls its progress. */
let job: { id: string; received: number; total: number; message: string; controller: AbortController } | null = null;
let last: { id: string; ok: boolean; message: string } | null = null;

export function installStatus() {
  return {
    job: job && { id: job.id, received: job.received, total: job.total, message: job.message },
    last,
  };
}

export function cancelInstall() {
  job?.controller.abort();
}

async function hubJSON<T>(path: string, signal: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${huggingFace()}${path}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new Error("SciDoc could not reach Hugging Face. Check the internet connection, then try again.");
  }
  if (response.status === 401 || response.status === 404) throw new Error("Hugging Face has no public model by that name.");
  if (!response.ok) throw new Error(`Hugging Face answered ${response.status}. Try again later.`);
  return response.json() as Promise<T>;
}

/** The weights for one part of the model at a precision, and their external data file if the weights are split. */
function weights(tree: Map<string, TreeFile>, part: "encoder_model" | "decoder_model_merged", precision: ModelPrecision) {
  const main = tree.get(`onnx/${part}${suffixes[precision]}.onnx`);
  if (!main) return null;
  const data = tree.get(`${main.path}_data`);
  return data ? [main, data] : [main];
}

const sizeOf = (files: TreeFile[] | null) => (files ?? []).reduce((total, file) => total + file.size, 0);

/**
 * The precision for each part. Suggested models have theirs; for others, the encoder is full precision unless that is
 * large, and the decoder is 8-bit, which keeps quality while halving the download.
 */
function choosePrecision(tree: Map<string, TreeFile>, suggested?: CatalogModel) {
  if (suggested && weights(tree, "encoder_model", suggested.encoder) && weights(tree, "decoder_model_merged", suggested.decoder)) {
    return { encoder: suggested.encoder, decoder: suggested.decoder };
  }
  const pick = (part: "encoder_model" | "decoder_model_merged", order: ModelPrecision[]) =>
    order.find((precision) => weights(tree, part, precision));
  const fullEncoder = weights(tree, "encoder_model", "fp32");
  const encoder = fullEncoder && sizeOf(fullEncoder) <= 400 * 1024 * 1024 ? "fp32" : pick("encoder_model", ["q8", "q4", "fp16", "fp32"]);
  const decoder = pick("decoder_model_merged", ["q8", "q4", "fp32", "fp16"]);
  if (!encoder || !decoder) {
    throw new Error("That model has no ONNX weights SciDoc can run (onnx/encoder_model and onnx/decoder_model_merged). "
      + "Look for a version converted for transformers.js, such as one from onnx-community.");
  }
  return { encoder, decoder };
}

/** Streams a file to disk while hashing it, then checks the hash against the one Hugging Face lists. */
async function fetchFile(id: string, revision: string, file: TreeFile, target: string, signal: AbortSignal, progress: (bytes: number) => void) {
  const response = await fetch(`${huggingFace()}/${id}/resolve/${revision}/${file.path}`, { signal });
  if (!response.ok || !response.body) throw new Error(`Downloading ${file.path} failed (HTTP ${response.status}).`);
  const hash = createHash(file.lfs ? "sha256" : "sha1");
  // Git hashes a blob with a header: "blob <size>\0".
  if (!file.lfs) hash.update(`blob ${file.size}\0`);
  let size = 0;
  await mkdir(dirname(target), { recursive: true });
  const body = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>);
  await pipeline(body, async function* (source: AsyncIterable<Buffer>) {
    for await (const chunk of source) {
      size += chunk.length;
      if (size > file.size) throw new Error(`${file.path} is larger than Hugging Face lists it. Nothing was installed.`);
      hash.update(chunk);
      progress(chunk.length);
      yield chunk;
    }
  }, createWriteStream(target), { signal });
  const expected = file.lfs ? file.lfs.oid : file.oid;
  if (size !== file.size || hash.digest("hex") !== expected) {
    throw new Error(`${file.path} does not match the checksum Hugging Face lists for it. Nothing was installed.`);
  }
}

/** Starts downloading a model in the background; installStatus() reports how it goes. */
export function installModel(id: string) {
  last = null;
  localModelId.parse(id);
  if (job) throw new Error(`SciDoc is already downloading ${job.id}. Wait for it to finish, or cancel it.`);
  const controller = new AbortController();
  const current = { id, received: 0, total: 0, message: "Looking up the model…", controller };
  job = current;
  last = null;
  const { signal } = controller;
  const staging = join(modelsDirectory(), `.download-${randomBytes(6).toString("hex")}`);
  void (async () => {
    const { sha: revision } = await hubJSON<{ sha: string }>(`/api/models/${id}`, signal);
    if (!/^[0-9a-f]{40}$/u.test(revision)) throw new Error("Hugging Face did not give the model's revision.");
    const listing = await hubJSON<TreeFile[]>(`/api/models/${id}/tree/${revision}?recursive=true`, signal);
    const tree = new Map(listing.filter((file) => file.type === "file").map((file) => [file.path, { ...file, size: file.lfs?.size ?? file.size }]));
    const missing = requiredFiles.filter((path) => !tree.has(path));
    if (missing.length) throw new Error(`That model is missing ${missing.join(", ")}, so SciDoc cannot run it.`);
    const suggested = speechCatalog.find((model) => model.id === id);
    const { encoder, decoder } = choosePrecision(tree, suggested);
    const files = [
      ...[...requiredFiles, ...optionalFiles].flatMap((path) => tree.get(path) ?? []),
      ...(weights(tree, "encoder_model", encoder) ?? []),
      ...(weights(tree, "decoder_model_merged", decoder) ?? []),
    ];
    current.total = sizeOf(files);
    await mkdir(staging, { recursive: true });
    let type: SpeechModelType = "whisper";
    // The small files come first, so a model that is not a speech model stops before the large download.
    for (const file of files) {
      current.message = file.lfs ? `Downloading ${file.path.replace(/^onnx\//u, "")}…` : "Downloading settings…";
      await fetchFile(id, revision, file, join(staging, ...file.path.split("/")), signal, (bytes) => { current.received += bytes; });
      if (file.path === "config.json") {
        const config = JSON.parse(await readFile(join(staging, "config.json"), "utf8")) as { model_type?: string };
        const found = speechModelTypes.find((name) => name === config.model_type);
        if (!found) throw new Error(`${id} is a ${config.model_type ?? "unknown"} model. SciDoc runs Whisper and Moonshine speech models.`);
        type = found;
      }
    }
    const saved: Manifest = {
      id, name: suggested?.name ?? id.split("/")[1], revision, type, encoder, decoder,
      files: files.map(({ path, size }) => ({ path, size })), bytes: current.total, installedAt: new Date().toISOString(),
    };
    await writeFile(join(staging, "manifest.json"), `${JSON.stringify(saved, null, 2)}\n`);
    const folder = folderOf(id);
    await rm(folder, { recursive: true, force: true });
    await mkdir(dirname(folder), { recursive: true });
    await rename(staging, folder);
    last = { id, ok: true, message: `${saved.name} is ready. Audio you dictate with it stays on this computer.` };
  })().catch(async (error: unknown) => {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    last = { id, ok: false, message: signal.aborted ? "Download cancelled." : error instanceof Error ? error.message : String(error) };
  }).finally(() => {
    if (job === current) job = null;
  });
}

// Serving --------------------------------------------------------------------------------------------------

const types: Record<string, string> = { ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8" };

/**
 * Serves one file of an installed model, for the page's speech worker. The path is owner/name/file; only files the
 * manifest lists are served.
 */
export async function serveModelFile(path: string, response: ServerResponse) {
  const parts = path.split("/");
  const id = parts.slice(0, 2).join("/");
  const file = parts.slice(2).join("/");
  const saved = localModelId.safeParse(id).success ? await readManifest(id) : null;
  const listed = saved?.files.find((entry) => entry.path === file);
  if (!saved || !listed) {
    response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
    return;
  }
  const folder = folderOf(id);
  const target = normalize(join(folder, ...file.split("/")));
  if (!target.startsWith(folder + sep)) {
    response.writeHead(404).end();
    return;
  }
  const { size } = await stat(target);
  const extension = file.slice(file.lastIndexOf("."));
  response.writeHead(200, {
    "Content-Type": types[extension] ?? "application/octet-stream",
    "Content-Length": size,
    // The revision is fixed for an installed model, but it may be replaced by reinstalling.
    "Cache-Control": "no-cache",
  });
  try {
    await pipeline(createReadStream(target), response);
  } catch {
    // The page went away mid-file (a reload, or a dictation cancelled while the model loads): nothing to answer.
    response.destroy();
  }
}
