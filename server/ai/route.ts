import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { summarizeUsage } from "../../shared/ai-usage.ts";
import type { createWriteQueue } from "../write-queue.ts";
import { check, checkRequest } from "./check.ts";
import {
  addConnection, changeConnection, connectionInput, describe as describeConnection, draft, loadSettings, makeDefault, NotFound,
  removeConnection, resolve, secretStoreName,
} from "./connections.ts";
import { currentPriceList, listPrice, updatePriceList } from "./price-list.ts";
import { ProviderError, listModels, newUsage, testConnection } from "./providers.ts";
import { loadUsage, logUsage, priceUnpriced } from "./usage.ts";

/**
 * /api/ai/connections        GET lists connections; POST adds one.
 * /api/ai/connections/:id    PUT changes one; DELETE removes it and its key.
 * /api/ai/connections/:id/default   POST makes it the default.
 * /api/ai/models, /api/ai/test      POST a draft from the dialog (with connectionId when editing).
 * /api/ai/check                     POST paragraphs to check with a connection (the default unless named).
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

      const one = /^\/api\/ai\/connections\/([a-z0-9-]{1,40})(\/default)?$/u.exec(path);
      if (one) {
        const [, id, isDefault] = one;
        if (isDefault) {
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
      if (path === "/api/ai/check") {
        if (request.method !== "POST") return send(405, { error: "Use POST." });
        const input = checkRequest.parse(await body(1024 * 1024));
        const settings = await loadSettings();
        const saved = settings.connections.find(({ id }) => id === (input.connectionId ?? settings.defaultId));
        if (!saved) {
          return send(409, { error: input.connectionId ? "That connection no longer exists." : "Add an AI connection first: Tools → AI connections.", needsConnection: true });
        }
        const { id, name, provider, model, host, local } = describeConnection(saved);
        // The log belongs to the document the text came from, even if another opens meanwhile.
        const workspace = getWorkspace();
        const usage = newUsage(saved.model);
        const characters = input.paragraphs.reduce((total, { text }) => total + text.length, 0);
        let suggestions: Awaited<ReturnType<typeof check>>;
        try {
          suggestions = await check(resolve(saved), input, usage);
        } catch (error) {
          // A failed check can still have cost tokens.
          if (usage.requests) await logUsage(workspace, enqueue, { kind: "check", connection: saved, usage, characters, ok: false });
          throw error;
        }
        const entry = await logUsage(workspace, enqueue, { kind: "check", connection: saved, usage, characters, ok: true });
        return send(200, { connection: { id, name, provider, model, host, local }, suggestions, usage: entry });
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
      if (error instanceof NotFound) return send(404, { error: error.message });
      if (error instanceof z.ZodError) return send(400, { error: error.issues[0]?.message ?? "Check the connection's settings." });
      if (error instanceof ProviderError) return send(502, { error: error.message });
      if (error instanceof SyntaxError) return send(400, { error: "Send valid JSON." });
      return send(500, { error: error instanceof Error ? error.message : "Something went wrong." });
    }
  };
}
