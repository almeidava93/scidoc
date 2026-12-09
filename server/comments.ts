import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { applyCommentAction, commentAction, commentsFile, emptyComments, type CommentsFile } from "../shared/comments.ts";
import type { createWriteQueue } from "./write-queue.ts";

export const commentsName = "comments.json";

export function serializeComments(file: CommentsFile) {
  const body = `${JSON.stringify(file, null, 2)}\n`;
  return { body, etag: `"${createHash("sha256").update(body).digest("hex")}"` };
}

/** Reads comments.json, or an empty set when the workspace has no comments yet. */
export async function loadComments(workspace: string) {
  const text = await readFile(join(workspace, commentsName), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const file = text === null ? emptyComments() : commentsFile.parse(JSON.parse(text));
  return { file, exists: text !== null, ...serializeComments(file) };
}

export function commentsRoute(getWorkspace: () => string, origin: string, enqueue: ReturnType<typeof createWriteQueue>) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    const send = (status: number, body: unknown, etag?: string) => response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...(etag && { ETag: etag }),
    }).end(typeof body === "string" ? body : JSON.stringify(body));
    try {
      if (request.method === "GET") {
        const { body, etag } = await loadComments(getWorkspace());
        return send(200, body, etag);
      }
      if (request.method !== "POST") {
        response.setHeader("Allow", "GET, POST");
        return send(405, { error: "Use GET to read comments or POST to change them." });
      }
      if (request.headers.origin && request.headers.origin !== origin) return send(403, { error: "Open SciDoc locally to comment." });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 64 * 1024) { request.resume(); return send(413, { error: "The comment is too long." }); }
        chunks.push(chunk);
      }
      const parsed = commentAction.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"));
      if (!parsed.success) return send(422, { error: "Write a comment of up to 5,000 characters, with your name." });
      await enqueue(async () => {
        const workspace = getWorkspace();
        const current = await loadComments(workspace);
        let next: CommentsFile;
        try {
          next = applyCommentAction(current.file, parsed.data);
        } catch (reason) {
          return send(409, { error: reason instanceof Error ? reason.message : "This comment changed in another window." });
        }
        const { body, etag } = serializeComments(next);
        const path = join(workspace, commentsName);
        const staged = `${path}.${randomUUID()}.tmp`;
        try {
          await writeFile(staged, body, { encoding: "utf8", flag: "wx" });
          await rename(staged, path);
        } finally {
          await rm(staged, { force: true });
        }
        send(200, body, etag);
      });
    } catch (error) {
      console.error("Comments operation failed", error);
      if (!response.headersSent) send(500, { error: "Could not read or save comments in this workspace." });
    }
  };
}
