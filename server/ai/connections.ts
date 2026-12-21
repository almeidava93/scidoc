import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Entry } from "@napi-rs/keyring";
import { z } from "zod";
import { dictationSettings } from "../../shared/speech.ts";

/**
 * AI connections: which provider, endpoint, and model SciDoc may send text to.
 *
 * Settings live per user, outside every workspace, so they never enter a project, its history, or
 * an export. Secrets (API keys and secret header values) never touch that file: they go to the
 * operating system's credential store, or come from environment variables.
 */

export const providers = ["anthropic", "openai", "gemini", "openai-compatible", "ollama"] as const;
export type Provider = (typeof providers)[number];

export const providerNames: Record<Provider, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  gemini: "Google Gemini",
  "openai-compatible": "OpenAI-compatible",
  ollama: "Ollama",
};

/** Where each provider's API lives unless a connection names another base URL, such as a gateway. */
export const defaultBaseUrls: Record<Provider, string> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com/v1",
  gemini: "https://generativelanguage.googleapis.com",
  "openai-compatible": "",
  ollama: "http://localhost:11434",
};

/** Environment variables that supply a key for every connection of a provider. */
const providerKeyVariables: Partial<Record<Provider, string>> = {
  anthropic: "SCIDOC_ANTHROPIC_API_KEY",
  openai: "SCIDOC_OPENAI_API_KEY",
  gemini: "SCIDOC_GEMINI_API_KEY",
};

const headerName = z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u, "Header names use letters, digits, and dashes.");
const reservedHeaders = new Set(["authorization", "x-api-key", "x-goog-api-key", "host", "content-length", "content-type"]);

const baseUrl = z.string().trim().max(500).refine((value) => {
  if (!value) return true;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}, "Enter a base URL that starts with http:// or https://.");

/** A connection as saved in the settings file: no secrets. */
export const savedConnection = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/u),
  name: z.string().trim().min(1).max(80),
  provider: z.enum(providers),
  baseUrl: baseUrl.default(""),
  model: z.string().trim().max(200).default(""),
  organization: z.string().trim().max(100).default(""),
  /** Names of extra headers; their values are secrets. */
  headers: z.array(headerName).max(10).default([]),
  /** US dollars per million tokens, when the user sets them; see pricing.ts. */
  inputPrice: z.number().nonnegative().max(10_000).nullable().default(null),
  outputPrice: z.number().nonnegative().max(10_000).nullable().default(null),
});
export type SavedConnection = z.infer<typeof savedConnection>;

const settingsFile = z.object({
  version: z.literal(1),
  defaultId: z.string().nullable().default(null),
  connections: z.array(savedConnection).default([]),
  /** Where dictation in the chat sends audio; see shared/speech.ts. Saved settings from before dictation have none. */
  dictation: dictationSettings.default({ source: null, language: "document", live: true }),
});
type Settings = z.infer<typeof settingsFile>;

/** What the dialog sends to add or change a connection. Secrets travel one way: browser to server. */
export const connectionInput = z.object({
  name: z.string().trim().min(1, "Give the connection a name.").max(80),
  provider: z.enum(providers),
  baseUrl,
  model: z.string().trim().max(200).default(""),
  organization: z.string().trim().max(100).default(""),
  /** A new key; omit to keep the saved one. */
  apiKey: z.string().trim().max(1000).optional(),
  removeKey: z.boolean().optional(),
  /** Header names with new values; a null value keeps the saved one. */
  headers: z.array(z.object({ name: headerName, value: z.string().max(2000).nullable() })).max(10).default([]),
  inputPrice: z.number().nonnegative().max(10_000).nullable().default(null),
  outputPrice: z.number().nonnegative().max(10_000).nullable().default(null),
}).superRefine((input, context) => {
  if (input.provider === "openai-compatible" && !input.baseUrl) {
    context.addIssue({ code: "custom", path: ["baseUrl"], message: "Enter the endpoint's base URL, such as https://example.org/v1." });
  }
  for (const { name } of input.headers) {
    if (reservedHeaders.has(name.toLowerCase())) {
      context.addIssue({ code: "custom", path: ["headers"], message: `SciDoc sets ${name} itself; use the API key field instead.` });
    }
  }
});
export type ConnectionInput = z.infer<typeof connectionInput>;

export interface Secret {
  apiKey?: string;
  headers?: Record<string, string>;
}

/** A connection with its resolved settings and secret, ready for a provider adapter. */
export interface ResolvedConnection extends SavedConnection {
  baseUrl: string;
  secret: Secret;
}

export function configDirectory() {
  if (process.env.SCIDOC_AI_CONFIG_DIR) return process.env.SCIDOC_AI_CONFIG_DIR;
  if (process.platform === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "SciDoc");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "SciDoc");
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "scidoc");
}

const settingsPath = () => join(configDirectory(), "ai-connections.json");

export async function loadSettings(): Promise<Settings> {
  try {
    return settingsFile.parse(JSON.parse(await readFile(settingsPath(), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, defaultId: null, connections: [], dictation: { source: null, language: "document", live: true } };
    throw new Error(`SciDoc could not read ${settingsPath()}: ${error instanceof Error ? error.message : error}`);
  }
}

let writing = Promise.resolve();

/** Changes the settings one writer at a time, replacing the file whole so a crash never leaves half of it. */
export function updateSettings<T>(change: (settings: Settings) => T | Promise<T>): Promise<T> {
  const result = writing.then(async () => {
    const settings = await loadSettings();
    const value = await change(settings);
    await mkdir(configDirectory(), { recursive: true });
    const temporary = `${settingsPath()}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, settingsPath());
    return value;
  });
  writing = result.then(() => undefined, () => undefined);
  return result;
}

// Secrets -------------------------------------------------------------------------------------------

interface SecretStore {
  name: string;
  get(id: string): Secret | null;
  set(id: string, secret: Secret): void;
  delete(id: string): void;
}

const service = "SciDoc AI";

const systemStore: SecretStore = {
  name: process.platform === "win32" ? "Windows Credential Manager" : process.platform === "darwin" ? "macOS Keychain" : "the Secret Service keyring",
  get(id) {
    const value = new Entry(service, id).getPassword();
    return value ? JSON.parse(value) as Secret : null;
  },
  set(id, secret) {
    new Entry(service, id).setPassword(JSON.stringify(secret));
  },
  delete(id) {
    new Entry(service, id).deletePassword();
  },
};

// Tests use a store in memory so they never write to the real credential store.
const memory = new Map<string, Secret>();
const memoryStore: SecretStore = {
  name: "test memory store",
  get: (id) => memory.get(id) ?? null,
  set: (id, secret) => { memory.set(id, secret); },
  delete: (id) => { memory.delete(id); },
};

const secretStore = process.env.SCIDOC_AI_SECRET_STORE === "memory" ? memoryStore : systemStore;

export function secretStoreName() {
  return secretStore.name;
}

function readStored(id: string): Secret {
  try {
    return secretStore.get(id) ?? {};
  } catch {
    return {};
  }
}

function writeStored(id: string, secret: Secret) {
  const empty = !secret.apiKey && !Object.keys(secret.headers ?? {}).length;
  try {
    if (empty) secretStore.delete(id);
    else secretStore.set(id, secret);
  } catch (error) {
    if (empty) return;
    throw new Error(`SciDoc could not save the key in ${secretStore.name} (${error instanceof Error ? error.message : error}). `
      + `Set ${keyVariable(id)} before starting SciDoc instead.`);
  }
}

export function forgetSecret(id: string) {
  writeStored(id, {});
}

/** The environment variable that gives one connection its key, such as SCIDOC_AI_MY_GATEWAY_API_KEY. */
export function keyVariable(id: string) {
  return `SCIDOC_AI_${id.toUpperCase().replaceAll("-", "_")}_API_KEY`;
}

/** Where a connection's key comes from: environment variables win over the credential store. */
function environmentKey(connection: SavedConnection) {
  const own = process.env[keyVariable(connection.id)];
  if (own) return { key: own, variable: keyVariable(connection.id) };
  const shared = providerKeyVariables[connection.provider];
  if (shared && process.env[shared]) return { key: process.env[shared] as string, variable: shared };
  return null;
}

export function resolve(connection: SavedConnection): ResolvedConnection {
  const stored = readStored(connection.id);
  const environment = environmentKey(connection);
  return {
    ...connection,
    baseUrl: (connection.baseUrl || defaultBaseUrls[connection.provider]).replace(/\/+$/u, ""),
    secret: { apiKey: environment?.key ?? stored.apiKey, headers: stored.headers },
  };
}

/** True when the endpoint is on this computer, so text sent to it never leaves it. */
export function isLocal(connection: Pick<SavedConnection, "provider" | "baseUrl">) {
  const url = connection.baseUrl || defaultBaseUrls[connection.provider];
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/gu, "");
    return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\./u.test(host);
  } catch {
    return false;
  }
}

/** A connection as the browser sees it: where it points and whether it has a key, never the key. */
export function describe(connection: SavedConnection) {
  const stored = readStored(connection.id);
  const environment = environmentKey(connection);
  const key = environment?.key ?? stored.apiKey;
  const url = connection.baseUrl || defaultBaseUrls[connection.provider];
  let host = "";
  try {
    host = new URL(url).host;
  } catch { /* Shown without a host. */ }
  return {
    ...connection,
    host,
    local: isLocal(connection),
    key: key ? { hint: key.length > 8 ? key.slice(-4) : "", source: environment ? environment.variable : "store" } : null,
    keyVariable: keyVariable(connection.id),
  };
}

function slug(name: string, taken: Set<string>) {
  const base = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 32) || "connection";
  let id = base;
  for (let number = 2; taken.has(id); number++) id = `${base}-${number}`;
  return id;
}

/** Merges new secrets into the saved ones: a missing key keeps the old key, removeKey clears it. */
function mergeSecret(previous: Secret, input: ConnectionInput): Secret {
  const headers: Record<string, string> = {};
  for (const { name, value } of input.headers) {
    const kept = value ?? previous.headers?.[name];
    if (kept !== undefined) headers[name] = kept;
  }
  const apiKey = input.removeKey ? undefined : input.apiKey || previous.apiKey;
  return { ...(apiKey && { apiKey }), ...(Object.keys(headers).length && { headers }) };
}

function settingsOf(id: string, input: ConnectionInput): SavedConnection {
  return savedConnection.parse({
    id,
    name: input.name,
    provider: input.provider,
    baseUrl: input.baseUrl,
    model: input.model,
    organization: input.provider === "openai" ? input.organization : "",
    headers: input.provider === "openai-compatible" ? input.headers.map(({ name }) => name) : [],
    // A price needs both halves to be used.
    inputPrice: input.inputPrice !== null && input.outputPrice !== null ? input.inputPrice : null,
    outputPrice: input.inputPrice !== null && input.outputPrice !== null ? input.outputPrice : null,
  });
}

export async function addConnection(input: ConnectionInput) {
  return updateSettings((settings) => {
    const id = slug(input.name, new Set(settings.connections.map((connection) => connection.id)));
    const connection = settingsOf(id, input);
    writeStored(id, mergeSecret({}, { ...input, headers: input.provider === "openai-compatible" ? input.headers : [] }));
    settings.connections.push(connection);
    settings.defaultId ??= id;
    return connection;
  });
}

export async function changeConnection(id: string, input: ConnectionInput) {
  return updateSettings((settings) => {
    const index = settings.connections.findIndex((connection) => connection.id === id);
    if (index < 0) throw new NotFound();
    const connection = settingsOf(id, input);
    writeStored(id, mergeSecret(readStored(id), { ...input, headers: input.provider === "openai-compatible" ? input.headers : [] }));
    settings.connections[index] = connection;
    return connection;
  });
}

export async function removeConnection(id: string) {
  return updateSettings((settings) => {
    const before = settings.connections.length;
    settings.connections = settings.connections.filter((connection) => connection.id !== id);
    if (settings.connections.length === before) throw new NotFound();
    forgetSecret(id);
    if (settings.defaultId === id) settings.defaultId = settings.connections[0]?.id ?? null;
    // Dictation stops using it too.
    if (settings.dictation.source?.kind === "connection" && settings.dictation.source.connectionId === id) settings.dictation.source = null;
  });
}

/**
 * Switches a connection to another of its provider's models, as the chat's model menu does. A price set on the
 * connection was for the old model, so it goes; the price list's price for the new one applies.
 */
export async function changeModel(id: string, model: string) {
  return updateSettings((settings) => {
    const connection = settings.connections.find((entry) => entry.id === id);
    if (!connection) throw new NotFound();
    if (connection.model === model) return;
    connection.model = model;
    connection.inputPrice = null;
    connection.outputPrice = null;
  });
}

export async function makeDefault(id: string) {
  return updateSettings((settings) => {
    if (!settings.connections.some((connection) => connection.id === id)) throw new NotFound();
    settings.defaultId = id;
  });
}

/**
 * The connection a draft in the dialog describes, for listing models or testing before it is saved.
 * Secrets the draft leaves out come from the saved connection it edits, if any.
 */
export function draft(input: ConnectionInput, existing?: SavedConnection): ResolvedConnection {
  const settings = settingsOf(existing?.id ?? "draft", input);
  const saved = existing ? resolve(existing).secret : {};
  const environment = existing ? null : environmentKey(settings);
  const secret = mergeSecret({ apiKey: environment?.key ?? saved.apiKey, headers: saved.headers }, input);
  return { ...settings, baseUrl: (settings.baseUrl || defaultBaseUrls[settings.provider]).replace(/\/+$/u, ""), secret };
}

export class NotFound extends Error {
  constructor() {
    super("That connection no longer exists.");
  }
}
