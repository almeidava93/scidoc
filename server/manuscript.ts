import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, join } from "node:path";
import { newManuscript, readManuscript } from "../shared/manuscript.ts";
import type { Workspace } from "../shared/workspace.ts";
import type { createWriteQueue } from "./write-queue.ts";

function send(response: ServerResponse, status: number, body: string, etag?: string, workspaceId?: string) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(etag ? { ETag: etag } : {}),
    ...(workspaceId ? { "X-SciDoc-Workspace-Id": workspaceId } : {}),
  }).end(body);
}

export function serialize(snapshot: ReturnType<typeof readManuscript>) {
  const body = `${JSON.stringify(snapshot, null, 2)}\n`;
  const etag = `"${createHash("sha256").update(body).digest("hex")}"`;
  return { body, etag };
}

export async function loadManuscript(workspacePath: string) {
  const text = await readFile(join(workspacePath, "manuscript.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const snapshot = text === null ? newManuscript() : readManuscript(JSON.parse(text));
  return { snapshot, ...serialize(snapshot) };
}

export function manuscriptRoute(workspacePath: string, enqueue: ReturnType<typeof createWriteQueue>, generation?: () => number) {
  const path = join(workspacePath, "manuscript.json");

  return async (request: IncomingMessage, response: ServerResponse) => {
    try {
      if (request.method === "GET") {
        const current = await loadManuscript(workspacePath);
        if (request.url === "/api/workspace") {
          const workspace: Workspace = { manuscriptTitle: current.snapshot.metadata.title || "Untitled manuscript" };
          send(response, 200, JSON.stringify(workspace));
          return;
        }
        send(response, 200, current.body, current.etag, basename(workspacePath));
        return;
      }
      if (request.method !== "PUT") {
        response.setHeader("Allow", "GET, PUT");
        send(response, 405, '{"error":"Use GET or PUT to access the manuscript."}');
        return;
      }
      if (!request.headers["if-match"]) {
        send(response, 428, '{"error":"Load the manuscript before saving it."}');
        return;
      }

      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > 5 * 1024 * 1024) {
          request.resume();
          send(response, 413, '{"error":"The manuscript exceeds the 5 MiB snapshot limit."}');
          return;
        }
        chunks.push(chunk);
      }

      let next: ReturnType<typeof serialize>;
      try {
        next = serialize(readManuscript(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
      } catch {
        send(response, 422, '{"error":"The manuscript does not match snapshot schema version 3."}');
        return;
      }

      await enqueue(async () => {
        const supplied = request.headers["x-scidoc-draft-generation"];
        if (supplied !== undefined && String(generation?.()) !== supplied) {
          send(response, 409, '{"error":"This live draft was replaced. Reload the page before saving."}');
          return;
        }
        const current = await loadManuscript(workspacePath);
        if (current.etag === next.etag) {
          send(response, 200, current.body, current.etag);
          return;
        }
        if (request.headers["if-match"] !== current.etag) {
          send(response, 412, '{"error":"Another window saved a newer version. Copy any unsaved edits before reopening."}');
          return;
        }
        const staged = `${path}.${randomUUID()}.tmp`;
        try {
          await writeFile(staged, next.body, { encoding: "utf8", flag: "wx" });
          await rename(staged, path);
        } finally {
          await rm(staged, { force: true });
        }
        send(response, 200, next.body, next.etag);
      });
    } catch (error) {
      console.error("Manuscript workspace operation failed", error);
      if (!response.headersSent) {
        send(response, 500, '{"error":"Could not read or save the manuscript in this workspace."}');
      }
    }
  };
}
