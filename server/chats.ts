import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { type ChatSummary, savedChat, type SavedChat } from "../shared/chats.ts";
import type { createWriteQueue } from "./write-queue.ts";

/**
 * Saved AI chats: one JSON file per conversation in the workspace's chats folder. They stay on this computer:
 * named versions, .scidoc projects, live drafts and exports never include them.
 *
 * GET    /api/chats       The saved chats, most recent first: id, title, when, and how many messages.
 * GET    /api/chats/<id>  One chat, whole.
 * PUT    /api/chats/<id>  Saves a chat, replacing the one with that id.
 * DELETE /api/chats/<id>  Deletes a chat.
 */

export const chatsFolder = "chats";
/** A chat with long tool results can be large, but the conversation the server accepts is capped well below this. */
const maxChatBytes = 12 * 1024 * 1024;
const chatId = /^[A-Za-z0-9_-]{6,64}$/u;

async function readChat(workspace: string, id: string): Promise<SavedChat | null> {
  const text = await readFile(join(workspace, chatsFolder, `${id}.json`), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (text === null) return null;
  const parsed = savedChat.safeParse(JSON.parse(text));
  return parsed.success && parsed.data.id === id ? parsed.data : null;
}

export async function listChats(workspace: string) {
  const names = await readdir(join(workspace, chatsFolder)).catch(() => [] as string[]);
  const chats: ChatSummary[] = [];
  for (const name of names) {
    const id = name.replace(/\.json$/u, "");
    if (!name.endsWith(".json") || !chatId.test(id)) continue;
    // A damaged file is left out of the list rather than breaking it.
    const chat = await readChat(workspace, id).catch(() => null);
    if (chat) chats.push({ id: chat.id, title: chat.title, updated: chat.updated, messages: chat.messages.length });
  }
  return chats.sort((a, b) => b.updated.localeCompare(a.updated));
}

export function chatsRoute(getWorkspace: () => string, origin: string, enqueue: ReturnType<typeof createWriteQueue>) {
  return async (request: IncomingMessage, response: ServerResponse, path: string) => {
    const send = (status: number, body: unknown) => response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    }).end(JSON.stringify(body));
    try {
      if (path === "/api/chats") {
        if (request.method !== "GET") {
          response.setHeader("Allow", "GET");
          return send(405, { error: "Use GET to list the saved chats." });
        }
        return send(200, { chats: await listChats(getWorkspace()) });
      }
      const id = path.slice("/api/chats/".length);
      if (!chatId.test(id)) return send(404, { error: "There is no such chat." });
      if (request.method === "GET") {
        const chat = await readChat(getWorkspace(), id);
        return chat ? send(200, chat) : send(404, { error: "That chat was deleted or could not be read." });
      }
      if (request.method !== "PUT" && request.method !== "DELETE") {
        response.setHeader("Allow", "GET, PUT, DELETE");
        return send(405, { error: "Use GET, PUT or DELETE." });
      }
      if (request.headers.origin && request.headers.origin !== origin) return send(403, { error: "Open SciDoc locally to save chats." });
      if (request.method === "DELETE") {
        await enqueue(async () => {
          await rm(join(getWorkspace(), chatsFolder, `${id}.json`), { force: true });
          send(200, { deleted: id });
        });
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxChatBytes) { request.resume(); return send(413, { error: "This chat is too long to save. Start a new chat." }); }
        chunks.push(chunk);
      }
      const parsed = savedChat.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"));
      if (!parsed.success || parsed.data.id !== id) return send(422, { error: "That is not a chat SciDoc can save." });
      await enqueue(async () => {
        const folder = join(getWorkspace(), chatsFolder);
        await mkdir(folder, { recursive: true });
        const target = join(folder, `${id}.json`);
        const staged = `${target}.${randomUUID()}.tmp`;
        try {
          await writeFile(staged, `${JSON.stringify(parsed.data)}\n`, { encoding: "utf8", flag: "wx" });
          await rename(staged, target);
        } finally {
          await rm(staged, { force: true });
        }
        send(200, { id, updated: parsed.data.updated });
      });
    } catch (error) {
      console.error("Chat history operation failed", error);
      if (!response.headersSent) send(500, { error: "Could not read or save chats in this workspace." });
    }
  };
}
