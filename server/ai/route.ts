import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { summarizeUsage } from "../../shared/ai-usage.ts";
import { dictationSettings, localModelId, speechCatalog } from "../../shared/speech.ts";
import type { createWriteQueue } from "../write-queue.ts";
import { agentRequest, chatStep } from "./chat.ts";
import {
  addConnection, changeConnection, changeModel, connectionInput, describe as describeConnection, draft, loadSettings, makeDefault, NotFound,
  removeConnection, resolve, secretStoreName, updateSettings,
} from "./connections.ts";
import { listSpeechModels, speechCost, transcribe, transcribeRequest, transcribes } from "./speech.ts";
import { cancelInstall, installedModels, installModel, installStatus, isInstalled, removeModel, serveModelFile } from "./speech-models.ts";
import { currentPriceList, listPrice, updatePriceList } from "./price-list.ts";
import { ProviderError, listModels, newUsage, testConnection } from "./providers.ts";
import { reply, replyRequest } from "./review.ts";
import { loadUsage, logUsage, priceUnpriced } from "./usage.ts";

/**
 * /api/ai/connections        GET lists connections; POST adds one.
 * /api/ai/connections/:id    PUT changes one; DELETE removes it and its key.
 * /api/ai/connections/:id/default   POST makes it the default.
 * /api/ai/connections/:id/models    GET the models it offers; /model POST { model } switches it to one.
 * /api/ai/models, /api/ai/test      POST a draft from the dialog (with connectionId when editing).
 * /api/ai/reply                     POST a comment thread and the text it is about; answers with a reply.
 * /api/ai/chat                      POST a conversation about the manuscript; answers with one step: text and
 *                                   the tools the model calls, which the editor runs. For models without tools,
 *                                   a reply and the edits it proposes.
 * /api/ai/dictation                 GET dictation's settings, the connections that transcribe, and local models; PUT settings.
 * /api/ai/dictation/models          POST a connectionId; answers with the models it can transcribe with.
 * /api/ai/dictation/install         POST { id } to download a local model from Hugging Face, or { cancel: true }.
 * /api/ai/dictation/local/:owner/:name   DELETE a local model.
 * /api/ai/speech/files/:owner/:name/:file   GET a local model's file, for the page's speech worker.
 * /api/ai/transcribe                POST a WAV recording (base64) for a connection to transcribe; answers with the text.
 * /api/ai/usage                     GET the document's request log and its totals per provider and model.
 * /api/ai/prices                    GET the price list's date and size, or with ?provider=&model= one model's price;
 *                                   POST to download the latest list (the only request SciDoc makes for prices).
 *
 * Keys only ever travel from the browser to this server. Every request must come from SciDoc's own
 * page, and writes must be JSON, so another website cannot add, change, or use a connection.
 */
const draftRequest = z.object({ connectionId: z.string().optional(), connection: connectionInput });

export function aiRoute(origin: string, getWorkspace: () => string, enqueue: ReturnType<typeof createWriteQueue>) {
  return async (request: IncomingMessage, response: ServerResponse, path: string) => {
    const send = (status: number, body: unknown) => response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    }).end(JSON.stringify(body));
    try {
      if (request.headers.origin && request.headers.origin !== origin) return send(403, { error: "Open SciDoc locally to manage AI connections." });
      if (request.method !== "GET" && !request.headers["content-type"]?.startsWith("application/json") && request.method !== "DELETE") {
        return send(415, { error: "Send JSON." });
      }
      const body = async (limit = 64 * 1024) => {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of request.iterator({ destroyOnReturn: false })) {
          size += chunk.length;
          if (size > limit) throw new ProviderError("The request is too large.");
          chunks.push(chunk);
        }
        return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as unknown;
      };
      /** Dictation's settings, the connections it can use, and the models on this computer. */
      const dictation = async () => {
        const settings = await loadSettings();
        return {
          settings: settings.dictation,
          connections: settings.connections.filter(({ provider }) => transcribes(provider)).map((saved) => {
            const { id, name, provider, host, local } = describeConnection(saved);
            return { id, name, provider, host, local };
          }),
          catalog: speechCatalog,
          installed: await installedModels(),
          install: installStatus(),
        };
      };
      const list = async () => {
        const settings = await loadSettings();
        return { defaultId: settings.defaultId, store: secretStoreName(), connections: settings.connections.map(describeConnection) };
      };

      if (path === "/api/ai/connections") {
        if (request.method === "GET") return send(200, await list());
        if (request.method !== "POST") return send(405, { error: "Use GET or POST." });
        const added = await addConnection(connectionInput.parse(await body()));
        return send(201, { ...(await list()), id: added.id });
      }

      const one = /^\/api\/ai\/connections\/([a-z0-9-]{1,40})(\/default|\/models|\/model)?$/u.exec(path);
      if (one) {
        const [, id, action] = one;
        if (action === "/models") {
          if (request.method !== "GET") return send(405, { error: "Use GET." });
          const saved = (await loadSettings()).connections.find((connection) => connection.id === id);
          if (!saved) throw new NotFound();
          return send(200, { models: await listModels(resolve(saved)) });
        }
        if (action === "/model") {
          if (request.method !== "POST") return send(405, { error: "Use POST." });
          await changeModel(id, z.object({ model: z.string().trim().min(1).max(200) }).parse(await body()).model);
        } else if (action) {
          if (request.method !== "POST") return send(405, { error: "Use POST." });
          await makeDefault(id);
        } else if (request.method === "PUT") {
          await changeConnection(id, connectionInput.parse(await body()));
        } else if (request.method === "DELETE") {
          await removeConnection(id);
        } else {
          return send(405, { error: "Use PUT or DELETE." });
        }
        return send(200, { ...(await list()), id });
      }

      if (path === "/api/ai/models" || path === "/api/ai/test") {
        if (request.method !== "POST") return send(405, { error: "Use POST." });
        const { connectionId, connection } = draftRequest.parse(await body());
        const existing = connectionId ? (await loadSettings()).connections.find(({ id }) => id === connectionId) : undefined;
        if (connectionId && !existing) throw new NotFound();
        const resolved = draft(connection, existing);
        if (path === "/api/ai/models") return send(200, { models: await listModels(resolved) });
        return send(200, await testConnection(resolved));
      }
      if (path === "/api/ai/reply" || path === "/api/ai/chat") {
        if (request.method !== "POST") return send(405, { error: "Use POST." });
        const raw = await body(path === "/api/ai/chat" ? 8 * 1024 * 1024 : 4 * 1024 * 1024);
        const settings = await loadSettings();
        const requested = (raw as { connectionId?: unknown }).connectionId;
        const connectionId = typeof requested === "string" ? requested : undefined;
        const saved = settings.connections.find(({ id }) => id === (connectionId ?? settings.defaultId));
        if (!saved) {
          return send(409, { error: connectionId ? "That connection no longer exists." : "Add an AI connection first: AI → AI connections.", needsConnection: true });
        }
        const { id, name, provider, model, host, local } = describeConnection(saved);
        const connection = { id, name, provider, model, host, local };
        // The log belongs to the document the text came from, even if another opens meanwhile.
        const workspace = getWorkspace();
        const usage = newUsage(saved.model);
        const kind = path.slice("/api/ai/".length);
        const run = async <T>(characters: number, ask: () => Promise<T>) => {
          let result: T;
          try {
            result = await ask();
          } catch (error) {
            // A failed request can still have cost tokens.
            if (usage.requests) await logUsage(workspace, enqueue, { kind, connection: saved, usage, characters, ok: false });
            throw error;
          }
          return { result, entry: await logUsage(workspace, enqueue, { kind, connection: saved, usage, characters, ok: true }) };
        };
        const length = (texts: string[]) => texts.reduce((total, text) => total + text.length, 0);
        if (path === "/api/ai/chat") {
          const input = agentRequest.parse(raw);
          const { result, entry } = await run(JSON.stringify(input.messages).length, () => chatStep(resolve(saved), input, usage));
          return send(200, { connection, ...result, usage: entry });
        }
        const input = replyRequest.parse(raw);
        const { result, entry } = await run(input.context.text.length + length(input.thread.map(({ body }) => body)),
          () => reply(resolve(saved), input, usage));
        return send(200, { connection, reply: result.reply, edit: result.edit, usage: entry });
      }
      if (path.startsWith("/api/ai/speech/files/") && request.method === "GET") {
        return await serveModelFile(path.slice("/api/ai/speech/files/".length), response);
      }
      if (path === "/api/ai/dictation") {
        if (request.method === "PUT") {
          const next = dictationSettings.parse(await body());
          const settings = await loadSettings();
          if (next.source?.kind === "connection") {
            const saved = settings.connections.find(({ id }) => id === (next.source as { connectionId: string }).connectionId);
            if (!saved) throw new NotFound();
            if (!transcribes(saved.provider)) throw new ProviderError(`${saved.name} cannot transcribe speech.`);
          }
          if (next.source?.kind === "local" && !(await isInstalled(next.source.model))) throw new ProviderError("Download that model first.");
          await updateSettings((current) => { current.dictation = next; });
        } else if (request.method !== "GET") {
          return send(405, { error: "Use GET or PUT." });
        }
        return send(200, await dictation());
      }
      if (path === "/api/ai/dictation/models") {
        if (request.method !== "POST") return send(405, { error: "Use POST." });
        const { connectionId } = z.object({ connectionId: z.string() }).parse(await body());
        const saved = (await loadSettings()).connections.find(({ id }) => id === connectionId);
        if (!saved) throw new NotFound();
        return send(200, { models: await listSpeechModels(resolve(saved)) });
      }
      if (path === "/api/ai/dictation/install") {
        if (request.method !== "POST") return send(405, { error: "Use POST." });
        const action = z.union([z.object({ id: z.string() }), z.object({ cancel: z.literal(true) })]).parse(await body());
        if ("cancel" in action) cancelInstall();
        else {
          try {
            installModel(action.id);
          } catch (error) {
            throw new ProviderError(error instanceof z.ZodError ? error.issues[0]?.message ?? "Check the model's name." : (error as Error).message);
          }
        }
        return send(200, await dictation());
      }
      const local = /^\/api\/ai\/dictation\/local\/(.+)$/u.exec(path);
      if (local) {
        if (request.method !== "DELETE") return send(405, { error: "Use DELETE." });
        const id = localModelId.parse(decodeURIComponent(local[1]));
        try {
          await removeModel(id);
        } catch (error) {
          throw new ProviderError((error as Error).message);
        }
        await updateSettings((current) => {
          if (current.dictation.source?.kind === "local" && current.dictation.source.model === id) current.dictation.source = null;
        });
        return send(200, await dictation());
      }
      if (path === "/api/ai/transcribe") {
        if (request.method !== "POST") return send(405, { error: "Use POST." });
        const input = transcribeRequest.parse(await body(32 * 1024 * 1024));
        const saved = (await loadSettings()).connections.find(({ id }) => id === input.connectionId);
        if (!saved) return send(409, { error: "That connection no longer exists. Choose another in Dictation settings.", needsConnection: true });
        const workspace = getWorkspace();
        const usage = newUsage(input.model);
        let seconds = 0;
        const log = async (ok: boolean, characters: number) => logUsage(workspace, enqueue, {
          kind: "dictation", connection: saved, usage, characters, ok, priced: await speechCost(saved, usage, seconds),
        });
        try {
          const result = await transcribe(resolve(saved), input, usage);
          seconds = result.seconds;
          const entry = await log(true, result.text.length);
          return send(200, { text: result.text, usage: entry });
        } catch (error) {
          if (usage.requests) await log(false, 0);
          throw error;
        }
      }
      if (path === "/api/ai/usage" && request.method === "GET") {
        const { file } = await loadUsage(getWorkspace());
        const entries = await priceUnpriced(file.entries);
        return send(200, { ...summarizeUsage({ entries }), entries: entries.slice(-200).reverse() });
      }
      if (path === "/api/ai/prices") {
        if (request.method === "POST") {
          await body();
          try {
            await updatePriceList();
          } catch (error) {
            throw new ProviderError(`SciDoc could not update the prices: ${(error as Error).message}`);
          }
        } else if (request.method !== "GET") {
          return send(405, { error: "Use GET or POST." });
        }
        const query = new URL(request.url ?? "", "http://scidoc").searchParams;
        if (request.method === "GET" && query.has("model")) {
          return send(200, { price: await listPrice(query.get("provider") ?? "", query.get("model") ?? "") });
        }
        const { list, source } = await currentPriceList();
        return send(200, { source, updated: list.updated, models: Object.keys(list.models).length });
      }
      return send(404, { error: "Unknown AI route." });
    } catch (error) {
      // A reply already under way cannot become an error reply; end it rather than bring the server down.
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof NotFound) return send(404, { error: error.message });
      if (error instanceof z.ZodError) return send(400, { error: error.issues[0]?.message ?? "Check the connection's settings." });
      if (error instanceof ProviderError) return send(502, { error: error.message });
      if (error instanceof SyntaxError) return send(400, { error: "Send valid JSON." });
      return send(500, { error: error instanceof Error ? error.message : "Something went wrong." });
    }
  };
}
