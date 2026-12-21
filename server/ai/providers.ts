import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import type { z } from "zod";
import type { AgentMessage, ToolCall, ToolImage } from "../../shared/ai-chat.ts";
import type { ToolDefinition } from "../../shared/agent-tools.ts";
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

/**
 * Newest first: by the release (or, for Ollama, install) date where the API gives one, otherwise
 * by the version in the name, so gemini-3 comes before gemini-2.5.
 */
export function newestFirst(models: (ModelOption & { date?: number })[]): ModelOption[] {
  return models
    .sort((a, b) => (b.date ?? 0) - (a.date ?? 0) || b.id.localeCompare(a.id, "en", { numeric: true }))
    .map(({ id, name }) => ({ id, name }));
}

/** Listing models and testing are quick; a check of a few paragraphs can take a minute or two. */
const timeout = 20_000;
const checkTimeout = 180_000;

/** Raised with a message that is safe to show: it never contains the connection's secrets. */
export class ProviderError extends Error {}

function needKey(connection: ResolvedConnection) {
  if (!connection.secret.apiKey) throw new ProviderError(`Add an API key for ${providerNames[connection.provider]}.`);
  return connection.secret.apiKey;
}

const anthropicClient = (connection: ResolvedConnection, wait = timeout) => new Anthropic({
  apiKey: needKey(connection), authToken: null, profile: null, credentials: null,
  baseURL: connection.baseUrl, timeout: wait, maxRetries: 1,
});

export const openAIClient = (connection: ResolvedConnection, wait = timeout) => new OpenAI({
  // Many self-hosted endpoints take no key, but the SDK requires one.
  apiKey: connection.provider === "openai" ? needKey(connection) : connection.secret.apiKey || "no-key",
  organization: connection.organization || null, project: null, webhookSecret: null,
  baseURL: connection.baseUrl, defaultHeaders: connection.secret.headers, timeout: wait, maxRetries: 1,
});

export const geminiClient = (connection: ResolvedConnection, wait = timeout) => new GoogleGenAI({
  apiKey: needKey(connection), vertexai: false, httpOptions: { baseUrl: connection.baseUrl, timeout: wait },
});

// OpenAI lists every model it serves; these cannot proofread text.
const notForText = /embedding|tts|whisper|dall-e|image|audio|realtime|moderation|transcribe|search|computer-use|sora|babbage|davinci/u;

async function ollama<T>(connection: ResolvedConnection, path: string, init?: RequestInit, wait = timeout): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${connection.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(wait) });
  } catch {
    throw new ProviderError(`SciDoc could not reach Ollama at ${connection.baseUrl}. Is Ollama running?`);
  }
  if (!response.ok) throw Object.assign(new Error(await response.text()), { status: response.status });
  return response.json() as Promise<T>;
}

export async function listModels(connection: ResolvedConnection): Promise<ModelOption[]> {
  try {
    const models: (ModelOption & { date?: number })[] = [];
    switch (connection.provider) {
      case "anthropic":
        for await (const model of anthropicClient(connection).models.list({ limit: 100 })) {
          models.push({ id: model.id, name: model.display_name, date: Date.parse(model.created_at) || undefined });
        }
        return newestFirst(models);
      case "openai":
      case "openai-compatible":
        for await (const model of openAIClient(connection).models.list()) {
          if (connection.provider === "openai" && notForText.test(model.id)) continue;
          // Some compatible servers leave out or zero the date.
          models.push({ id: model.id, name: model.id, date: model.created ? model.created * 1000 : undefined });
        }
        return newestFirst(models);
      case "gemini":
        for await (const model of await geminiClient(connection).models.list({ config: { pageSize: 100 } })) {
          if (!model.name || !model.supportedActions?.includes("generateContent")) continue;
          const id = model.name.replace(/^models\//u, "");
          models.push({ id, name: model.displayName || id });
        }
        return newestFirst(models);
      case "ollama": {
        const { models: installed } = await ollama<{ models: { name: string; modified_at?: string }[] }>(connection, "/api/tags");
        return newestFirst(installed.map(({ name, modified_at }) => ({ id: name, name, date: modified_at ? Date.parse(modified_at) || undefined : undefined })));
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

/** Tokens across every request for one task, as the providers report them. Null when a provider reports none. */
export interface TokenUsage {
  requests: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  /** The model that answered last. */
  model: string;
}

export const newUsage = (model: string): TokenUsage => ({ requests: 0, inputTokens: null, outputTokens: null, cachedInputTokens: null, model });

export function record(usage: TokenUsage, counts: { input?: number; output?: number; cached?: number; model?: string }) {
  usage.requests += 1;
  const plus = (total: number | null, value?: number) => value === undefined ? total : (total ?? 0) + value;
  usage.inputTokens = plus(usage.inputTokens, counts.input);
  usage.outputTokens = plus(usage.outputTokens, counts.output);
  usage.cachedInputTokens = plus(usage.cachedInputTokens, counts.cached);
  if (counts.model) usage.model = counts.model;
}

export interface JSONRequest<T> {
  system: string;
  user: string;
  schema: z.ZodType<T>;
  /** The same schema as JSON Schema, for providers that take one. */
  jsonSchema: Record<string, unknown>;
  /** How long to wait for an answer; a whole-manuscript review can take several minutes. */
  timeout?: number;
  /** Earlier turns of a conversation, oldest first, before `user`. They alternate, starting with the user. */
  history?: { role: "user" | "assistant"; content: string }[];
  /**
   * Marks the system prompt and the conversation so far for caching where the provider asks for it (Anthropic),
   * so each turn of a conversation pays full price only for what is new. Other providers cache long prefixes on
   * their own.
   */
  cache?: boolean;
}

/** Claude models that accept server-side fallbacks: if one declines a request, the API retries it on another model. */
const fallbackModels = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);
const jsonOnly = "\n\nAnswer with one JSON object and nothing else, matching this JSON Schema:\n";
const status = (error: unknown) => (error as { status?: number }).status;

class Malformed extends Error {}

/** Reads a JSON answer, allowing for a code fence or text around it, and checks it against the schema. */
function parseAnswer<T>(text: string, schema: z.ZodType<T>): T {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Malformed();
  let value: unknown;
  try {
    value = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Malformed();
  }
  const result = schema.safeParse(value);
  if (!result.success) throw new Malformed();
  return result.data;
}

/** Asks the connection's model for JSON matching a schema, using the provider's structured output when it has one. */
async function answerOnce<T>(connection: ResolvedConnection, request: JSONRequest<T>, usage: TokenUsage): Promise<T> {
  // Input counts include cached tokens; Anthropic reports those apart from input_tokens.
  const fromAnthropic = (message: { model: string; usage: { input_tokens: number; output_tokens: number;
    cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } }) => record(usage, {
    input: message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0),
    output: message.usage.output_tokens, cached: message.usage.cache_read_input_tokens ?? undefined, model: message.model,
  });
  const declined = () => new ProviderError(`${connection.model} declined this request.`);
  const history = request.history ?? [];
  const wait = request.timeout ?? checkTimeout;
  const withSchema = `${request.system}${jsonOnly}${JSON.stringify(request.jsonSchema)}`;
  switch (connection.provider) {
    case "anthropic": {
      const client = anthropicClient(connection, wait);
      const breakpoint = { cache_control: { type: "ephemeral" as const } };
      // With caching, the breakpoint on the newest message lets the next turn reuse everything up to here.
      const latest = request.cache ? [{ type: "text" as const, text: request.user, ...breakpoint }] : request.user;
      const base = { model: connection.model, max_tokens: 16_000, messages: [...history, { role: "user" as const, content: latest }] };
      const official = hostOf(connection.baseUrl) === "api.anthropic.com";
      const system = (text: string) => request.cache ? [{ type: "text" as const, text, ...breakpoint }] : text;
      try {
        const message = await client.beta.messages.parse({
          ...base, system: system(request.system), output_config: { format: betaZodOutputFormat(request.schema) },
          ...(official && fallbackModels.has(connection.model) && { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
        });
        fromAnthropic(message);
        if (message.stop_reason === "refusal") throw declined();
        if (message.parsed_output) return message.parsed_output as T;
        return parseAnswer(message.content.map((block) => block.type === "text" ? block.text : "").join(""), request.schema);
      } catch (error) {
        // Older models, and some gateways, have no structured output: ask for JSON in the prompt instead.
        if (status(error) !== 400) throw error;
        const message = await client.messages.create({ ...base, system: system(withSchema) });
        fromAnthropic(message);
        if (message.stop_reason === "refusal") throw declined();
        return parseAnswer(message.content.map((block) => block.type === "text" ? block.text : "").join(""), request.schema);
      }
    }
    case "openai":
    case "openai-compatible": {
      const client = openAIClient(connection, wait);
      const messages = (system: string) => [{ role: "system" as const, content: system }, ...history, { role: "user" as const, content: request.user }];
      let completion: OpenAI.Chat.Completions.ChatCompletion;
      try {
        completion = await client.chat.completions.create({
          model: connection.model, messages: messages(request.system),
          response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: request.jsonSchema } },
        });
      } catch (error) {
        // Some endpoints take no JSON Schema: ask for JSON in the prompt instead.
        if (status(error) !== 400 && status(error) !== 422) throw error;
        completion = await client.chat.completions.create({ model: connection.model, messages: messages(withSchema) });
      }
      // Some compatible servers report no usage; the request still counts.
      record(usage, { input: completion.usage?.prompt_tokens, output: completion.usage?.completion_tokens,
        cached: completion.usage?.prompt_tokens_details?.cached_tokens, model: completion.model || undefined });
      const message = completion.choices[0]?.message;
      if (message?.refusal) throw declined();
      return parseAnswer(message?.content ?? "", request.schema);
    }
    case "gemini": {
      const response = await geminiClient(connection, wait).models.generateContent({
        model: connection.model,
        contents: [...history, { role: "user" as const, content: request.user }]
          .map(({ role, content }) => ({ role: role === "assistant" ? "model" : "user", parts: [{ text: content }] })),
        config: { systemInstruction: request.system, responseMimeType: "application/json", responseJsonSchema: request.jsonSchema },
      });
      const counts = response.usageMetadata;
      // Gemini bills its thinking tokens as output.
      record(usage, { input: counts?.promptTokenCount,
        output: counts?.candidatesTokenCount === undefined ? undefined : counts.candidatesTokenCount + (counts.thoughtsTokenCount ?? 0),
        cached: counts?.cachedContentTokenCount, model: response.modelVersion || undefined });
      return parseAnswer(response.text ?? "", request.schema);
    }
    case "ollama": {
      const { message, prompt_eval_count, eval_count } = await ollama<{ message?: { content?: string }; prompt_eval_count?: number; eval_count?: number }>(connection, "/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: connection.model, stream: false, format: request.jsonSchema,
          messages: [{ role: "system", content: request.system }, ...history, { role: "user", content: request.user }] }),
      }, wait);
      record(usage, { input: prompt_eval_count, output: eval_count });
      return parseAnswer(message?.content ?? "", request.schema);
    }
  }
}

/** Asks for JSON, adding every request's tokens to `usage`, also when the task fails. */
export async function askForJSON<T>(connection: ResolvedConnection, request: JSONRequest<T>, usage = newUsage(connection.model)): Promise<T> {
  if (!connection.model) throw new ProviderError(`Choose a model for ${connection.name} in AI → AI connections.`);
  try {
    try {
      return await answerOnce(connection, request, usage);
    } catch (error) {
      // A malformed answer is usually a one-off: ask once more.
      if (!(error instanceof Malformed)) throw error;
      return await answerOnce(connection, request, usage);
    }
  } catch (error) {
    if (error instanceof Malformed) {
      throw new ProviderError(`${connection.model} did not answer in the expected form. Try again, or choose another model.`);
    }
    throw explain(error, connection);
  }
}

export type { ToolDefinition };

const dataUrl = ({ mediaType, data }: ToolImage) => `data:${mediaType};base64,${data}`;
/** Said with images that go in a message of their own, for APIs whose tool results take only text. */
const imagesNote = "The images from the tool results above:";

export interface ToolsRequest {
  system: string;
  messages: AgentMessage[];
  tools: ToolDefinition[];
  /** False for the last step, so the model answers instead of calling another tool. */
  allowTools: boolean;
  timeout?: number;
  /** Marks the system prompt and the conversation so far for caching (Anthropic). */
  cache?: boolean;
}

export interface ToolsAnswer {
  text: string;
  toolCalls: ToolCall[];
}

/** The model or endpoint cannot call tools; the caller can ask without them. */
export class ToolsUnsupported extends ProviderError {}

const parseArguments = (raw: string | undefined) => {
  try {
    const value = JSON.parse(raw || "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : { invalid: raw };
  } catch {
    return { invalid: raw };
  }
};

/** One step of a conversation with tools: the model answers in text, calls tools, or both. */
async function stepOnce(connection: ResolvedConnection, request: ToolsRequest, usage: TokenUsage): Promise<ToolsAnswer> {
  const wait = request.timeout ?? checkTimeout;
  let counter = 0;
  const newId = () => `call_${Date.now().toString(36)}_${counter++}`;
  switch (connection.provider) {
    case "anthropic": {
      type Block = Anthropic.Messages.ContentBlockParam;
      const messages: Anthropic.Messages.MessageParam[] = request.messages.map((message) => {
        if (message.role === "user") return { role: "user", content: [{ type: "text", text: message.content }] as Block[] };
        if (message.role === "tool") {
          return { role: "user", content: message.results.map(({ id, content, images }) => ({ type: "tool_result" as const, tool_use_id: id,
            content: images?.length ? [{ type: "text" as const, text: content }, ...images.map(({ mediaType, data }) => ({ type: "image" as const,
              source: { type: "base64" as const, media_type: mediaType, data } }))] : content })) };
        }
        return { role: "assistant", content: [
          ...(message.content.trim() ? [{ type: "text" as const, text: message.content }] : []),
          ...(message.toolCalls ?? []).map(({ id, name, input }) => ({ type: "tool_use" as const, id, name, input })),
        ] };
      });
      const breakpoint = { cache_control: { type: "ephemeral" as const } };
      const last = messages.at(-1);
      if (request.cache && last && Array.isArray(last.content) && last.content.length) {
        last.content = [...last.content.slice(0, -1), { ...last.content[last.content.length - 1], ...breakpoint } as Block];
      }
      const message = await anthropicClient(connection, wait).messages.create({
        model: connection.model, max_tokens: 16_000, messages,
        system: request.cache ? [{ type: "text", text: request.system, ...breakpoint }] : request.system,
        tools: request.tools.map(({ name, description, parameters }) => ({ name, description,
          input_schema: parameters as Anthropic.Messages.Tool.InputSchema })),
        tool_choice: request.allowTools ? { type: "auto" } : { type: "none" },
      });
      record(usage, {
        input: message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0),
        output: message.usage.output_tokens, cached: message.usage.cache_read_input_tokens ?? undefined, model: message.model,
      });
      if (message.stop_reason === "refusal") throw new ProviderError(`${connection.model} declined this request.`);
      return {
        text: message.content.map((block) => block.type === "text" ? block.text : "").join(""),
        toolCalls: message.content.flatMap((block) => block.type === "tool_use"
          ? [{ id: block.id, name: block.name, input: (block.input ?? {}) as Record<string, unknown> }] : []),
      };
    }
    case "openai": {
      // OpenAI's reasoning models take tools only through the Responses API. Nothing is stored at OpenAI: the
      // model's reasoning comes back encrypted, travels with its tool calls, and goes back with them.
      const input: OpenAI.Responses.ResponseInputItem[] = [];
      for (const message of request.messages) {
        if (message.role === "user") input.push({ role: "user", content: message.content });
        else if (message.role === "tool") {
          for (const { id, content, images } of message.results) {
            input.push({ type: "function_call_output", call_id: id, output: images?.length
              ? [{ type: "input_text", text: content }, ...images.map((image) => ({ type: "input_image" as const, image_url: dataUrl(image), detail: "auto" as const }))]
              : content });
          }
        } else {
          const calls = message.toolCalls ?? [];
          const reasoning = calls[0]?.signature;
          if (reasoning) {
            try {
              input.push(...JSON.parse(reasoning) as OpenAI.Responses.ResponseReasoningItem[]);
            } catch {
              // Not ours: leave the reasoning out.
            }
          }
          if (message.content.trim()) input.push({ role: "assistant", content: message.content });
          for (const { id, name, input: args } of calls) input.push({ type: "function_call", call_id: id, name, arguments: JSON.stringify(args) });
        }
      }
      const response = await openAIClient(connection, wait).responses.create({
        model: connection.model, instructions: request.system, input, store: false, include: ["reasoning.encrypted_content"],
        tools: request.tools.map(({ name, description, parameters }) => ({ type: "function", name, description, parameters, strict: false })),
        tool_choice: request.allowTools ? "auto" : "none",
      });
      record(usage, { input: response.usage?.input_tokens, output: response.usage?.output_tokens,
        cached: response.usage?.input_tokens_details?.cached_tokens, model: response.model || undefined });
      if (response.output.some((item) => item.type === "message" && item.content.some((part) => part.type === "refusal"))) {
        throw new ProviderError(`${connection.model} declined this request.`);
      }
      const reasoning = response.output.filter((item) => item.type === "reasoning");
      const signature = reasoning.length ? JSON.stringify(reasoning) : "";
      const calls = response.output.flatMap((item) => item.type === "function_call"
        ? [{ id: item.call_id || newId(), name: item.name, input: parseArguments(item.arguments) }] : []);
      return {
        text: response.output_text ?? "",
        toolCalls: calls.map((call, index) => index === 0 && signature && signature.length <= 400_000 ? { ...call, signature } : call),
      };
    }
    case "openai-compatible": {
      const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [{ role: "system", content: request.system }];
      for (const message of request.messages) {
        if (message.role === "user") messages.push({ role: "user", content: message.content });
        else if (message.role === "tool") {
          for (const { id, content } of message.results) messages.push({ role: "tool", tool_call_id: id, content });
          const images = message.results.flatMap((result) => result.images ?? []);
          if (images.length) {
            messages.push({ role: "user", content: [{ type: "text", text: imagesNote },
              ...images.map((image) => ({ type: "image_url" as const, image_url: { url: dataUrl(image) } }))] });
          }
        } else {
          const calls = message.toolCalls ?? [];
          messages.push({ role: "assistant", content: message.content || null,
            ...(calls.length && { tool_calls: calls.map(({ id, name, input }) => ({ id, type: "function" as const,
              function: { name, arguments: JSON.stringify(input) } })) }) });
        }
      }
      const completion = await openAIClient(connection, wait).chat.completions.create({
        model: connection.model, messages,
        tools: request.tools.map(({ name, description, parameters }) => ({ type: "function", function: { name, description, parameters } })),
        tool_choice: request.allowTools ? "auto" : "none",
      });
      record(usage, { input: completion.usage?.prompt_tokens, output: completion.usage?.completion_tokens,
        cached: completion.usage?.prompt_tokens_details?.cached_tokens, model: completion.model || undefined });
      const message = completion.choices[0]?.message;
      if (message?.refusal) throw new ProviderError(`${connection.model} declined this request.`);
      return {
        text: message?.content ?? "",
        toolCalls: (message?.tool_calls ?? []).flatMap((call) => call.type === "function"
          ? [{ id: call.id || newId(), name: call.function.name, input: parseArguments(call.function.arguments) }] : []),
      };
    }
    case "gemini": {
      const contents = request.messages.map((message) => {
        if (message.role === "user") return { role: "user", parts: [{ text: message.content }] };
        if (message.role === "tool") {
          return { role: "user", parts: message.results.map(({ id, name, content, images }) => ({ functionResponse: { id, name, response: { result: content },
            ...(images?.length && { parts: images.map(({ mediaType, data }) => ({ inlineData: { mimeType: mediaType, data } })) }) } })) };
        }
        return { role: "model", parts: [
          ...(message.content.trim() ? [{ text: message.content }] : []),
          ...(message.toolCalls ?? []).map(({ id, name, input, signature }) => ({ functionCall: { id, name, args: input },
            ...(signature && { thoughtSignature: signature }) })),
        ] };
      });
      const response = await geminiClient(connection, wait).models.generateContent({
        model: connection.model, contents,
        config: {
          systemInstruction: request.system,
          tools: [{ functionDeclarations: request.tools.map(({ name, description, parameters }) => ({ name, description, parametersJsonSchema: parameters })) }],
          toolConfig: { functionCallingConfig: { mode: (request.allowTools ? "AUTO" : "NONE") as never } },
        },
      });
      const counts = response.usageMetadata;
      record(usage, { input: counts?.promptTokenCount,
        output: counts?.candidatesTokenCount === undefined ? undefined : counts.candidatesTokenCount + (counts.thoughtsTokenCount ?? 0),
        cached: counts?.cachedContentTokenCount, model: response.modelVersion || undefined });
      const parts = response.candidates?.[0]?.content?.parts ?? [];
      return {
        text: parts.map((part) => part.text && !part.thought ? part.text : "").join(""),
        toolCalls: parts.flatMap((part) => part.functionCall?.name ? [{ id: part.functionCall.id || newId(), name: part.functionCall.name,
          input: (part.functionCall.args ?? {}) as Record<string, unknown>, ...(part.thoughtSignature && { signature: part.thoughtSignature }) }] : []),
      };
    }
    case "ollama": {
      const messages: Record<string, unknown>[] = [{ role: "system", content: request.system }];
      for (const message of request.messages) {
        if (message.role === "user") messages.push({ role: "user", content: message.content });
        else if (message.role === "tool") {
          for (const { name, content } of message.results) messages.push({ role: "tool", tool_name: name, content });
          const images = message.results.flatMap((result) => result.images ?? []);
          if (images.length) messages.push({ role: "user", content: imagesNote, images: images.map(({ data }) => data) });
        } else {
          messages.push({ role: "assistant", content: message.content,
            ...(message.toolCalls?.length && { tool_calls: message.toolCalls.map(({ name, input }) => ({ function: { name, arguments: input } })) }) });
        }
      }
      const { message, prompt_eval_count, eval_count } = await ollama<{
        message?: { content?: string; tool_calls?: { function?: { name?: string; arguments?: Record<string, unknown> | string } }[] };
        prompt_eval_count?: number; eval_count?: number;
      }>(connection, "/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: connection.model, stream: false, messages,
          ...(request.allowTools && { tools: request.tools.map((tool) => ({ type: "function", function: tool })) }) }),
      }, wait);
      record(usage, { input: prompt_eval_count, output: eval_count });
      return {
        text: message?.content ?? "",
        toolCalls: (message?.tool_calls ?? []).flatMap(({ function: call }) => call?.name ? [{ id: newId(), name: call.name,
          input: typeof call.arguments === "string" ? parseArguments(call.arguments) : call.arguments ?? {} }] : []),
      };
    }
  }
}

/**
 * Takes one step of a conversation with tools, adding the tokens to `usage`. Endpoints that reject tools raise
 * ToolsUnsupported, so the caller can ask in the plain way instead.
 */
export async function askWithTools(connection: ResolvedConnection, request: ToolsRequest, usage = newUsage(connection.model)): Promise<ToolsAnswer> {
  if (!connection.model) throw new ProviderError(`Choose a model for ${connection.name} in AI → AI connections.`);
  try {
    return await stepOnce(connection, request, usage);
  } catch (error) {
    const code = status(error);
    const text = error instanceof Error ? error.message : String(error);
    if ((code === 400 || code === 422 || code === 501) && /tool|function/iu.test(text)) {
      throw new ToolsUnsupported(`${connection.model} could not use tools: ${explain(error, connection).message}`);
    }
    throw explain(error, connection);
  }
}

export function hostOf(url: string) {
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
export function explain(error: unknown, connection: ResolvedConnection) {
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
