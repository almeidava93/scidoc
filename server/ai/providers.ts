import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import { providerNames, type ResolvedConnection } from "./connections.ts";

/**
 * One adapter per kind of provider, each over the provider's own SDK (or Ollama's local REST API).
 *
 * Every client gets its key and base URL explicitly. The SDKs otherwise fall back to variables such
 * as ANTHROPIC_API_KEY or OPENAI_BASE_URL, which would silently send text with someone else's
 * credentials or to another endpoint.
 */

export interface ModelOption {
  id: string;
  name: string;
}

const timeout = 20_000;

/** Raised with a message that is safe to show: it never contains the connection's secrets. */
export class ProviderError extends Error {}

function needKey(connection: ResolvedConnection) {
  if (!connection.secret.apiKey) throw new ProviderError(`Add an API key for ${providerNames[connection.provider]}.`);
  return connection.secret.apiKey;
}

const anthropicClient = (connection: ResolvedConnection) => new Anthropic({
  apiKey: needKey(connection), authToken: null, profile: null, credentials: null,
  baseURL: connection.baseUrl, timeout, maxRetries: 1,
});

const openAIClient = (connection: ResolvedConnection) => new OpenAI({
  // Many self-hosted endpoints take no key, but the SDK requires one.
  apiKey: connection.provider === "openai" ? needKey(connection) : connection.secret.apiKey || "no-key",
  organization: connection.organization || null, project: null, webhookSecret: null,
  baseURL: connection.baseUrl, defaultHeaders: connection.secret.headers, timeout, maxRetries: 1,
});

const geminiClient = (connection: ResolvedConnection) => new GoogleGenAI({
  apiKey: needKey(connection), vertexai: false, httpOptions: { baseUrl: connection.baseUrl, timeout },
});

// OpenAI lists every model it serves; these cannot proofread text.
const notForText = /embedding|tts|whisper|dall-e|image|audio|realtime|moderation|transcribe|search|computer-use|sora|babbage|davinci/u;

async function ollama<T>(connection: ResolvedConnection, path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${connection.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(timeout) });
  } catch {
    throw new ProviderError(`SciDoc could not reach Ollama at ${connection.baseUrl}. Is Ollama running?`);
  }
  if (!response.ok) throw Object.assign(new Error(await response.text()), { status: response.status });
  return response.json() as Promise<T>;
}

export async function listModels(connection: ResolvedConnection): Promise<ModelOption[]> {
  try {
    const models: ModelOption[] = [];
    switch (connection.provider) {
      case "anthropic":
        for await (const model of anthropicClient(connection).models.list({ limit: 100 })) {
          models.push({ id: model.id, name: model.display_name });
        }
        return models;
      case "openai":
      case "openai-compatible":
        for await (const model of openAIClient(connection).models.list()) {
          if (connection.provider === "openai" && notForText.test(model.id)) continue;
          models.push({ id: model.id, name: model.id });
        }
        return models.sort((a, b) => a.id.localeCompare(b.id));
      case "gemini":
        for await (const model of await geminiClient(connection).models.list({ config: { pageSize: 100 } })) {
          if (!model.name || !model.supportedActions?.includes("generateContent")) continue;
          const id = model.name.replace(/^models\//u, "");
          models.push({ id, name: model.displayName || id });
        }
        return models;
      case "ollama": {
        const { models: installed } = await ollama<{ models: { name: string }[] }>(connection, "/api/tags");
        return installed.map(({ name }) => ({ id: name, name }));
      }
    }
  } catch (error) {
    throw explain(error, connection);
  }
}

/**
 * Checks the key, the endpoint, and the model without spending tokens where possible: listing
 * models proves the key works. Endpoints that list no models get one tiny request instead.
 */
export async function testConnection(connection: ResolvedConnection) {
  const where = `${providerNames[connection.provider]} at ${hostOf(connection.baseUrl)}`;
  let models: ModelOption[];
  try {
    models = await listModels(connection);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (connection.provider !== "openai-compatible" || !(status === 404 || status === 405 || status === 501)) throw error;
    if (!connection.model) throw new ProviderError("This endpoint does not list its models. Type the model's name, then test again.");
    await tinyRequest(connection);
    return { message: `Connected to ${where}. ${connection.model} answered.`, models: [] };
  }
  if (connection.model && models.length && !models.some((model) => model.id === connection.model)) {
    throw new ProviderError(`Connected to ${where}, but it has no model called “${connection.model}”. Choose one from the list.`);
  }
  const count = `${models.length} model${models.length === 1 ? "" : "s"} available`;
  return { message: `Connected to ${where}. ${count}.`, models };
}

async function tinyRequest(connection: ResolvedConnection) {
  try {
    await openAIClient(connection).chat.completions.create({
      model: connection.model, max_tokens: 5, messages: [{ role: "user", content: "Reply with OK." }],
    });
  } catch (error) {
    throw explain(error, connection);
  }
}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Removes the connection's secrets, and anything shaped like an API key, from provider messages. */
export function redact(text: string, connection: ResolvedConnection) {
  let clean = text;
  for (const secret of [connection.secret.apiKey, ...Object.values(connection.secret.headers ?? {})]) {
    if (secret && secret.length >= 4) clean = clean.split(secret).join("••••");
  }
  return clean
    .replace(/\b(sk-[A-Za-z0-9_-]{6})[A-Za-z0-9_-]{6,}/gu, "$1••••")
    .replace(/\bAIza[0-9A-Za-z_-]{10,}/gu, "AIza••••")
    .replace(/(Bearer\s+)\S+/giu, "$1••••");
}

/** Turns an SDK or network error into a short message for the dialog, with secrets removed. */
function explain(error: unknown, connection: ResolvedConnection) {
  if (error instanceof ProviderError) return error;
  const status = (error as { status?: number }).status;
  const host = hostOf(connection.baseUrl);
  const detail = redact(error instanceof Error ? error.message : String(error), connection).replace(/\s+/gu, " ").slice(0, 240);
  let message: string;
  if (error instanceof Anthropic.APIConnectionError || error instanceof OpenAI.APIConnectionError || status === undefined) {
    message = `SciDoc could not reach ${host}. Check the base URL and your network.`;
  } else if (status === 401 || status === 403) {
    message = `${host} rejected the API key (${status}).`;
  } else if (status === 404) {
    message = `${host} has no such API or model (404). Check the base URL and model.`;
  } else if (status === 429) {
    message = `${host} is rate-limiting this key or it is out of credit (429).`;
  } else {
    message = `${host} answered with an error (${status}).`;
  }
  return Object.assign(new ProviderError(detail ? `${message} ${detail}` : message), { status });
}
