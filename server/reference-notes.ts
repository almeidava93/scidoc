import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { applyNoteAction, emptyNotes, noteAction, NoteConflict, notesFile } from "../shared/reference-notes.ts";
import type { createWriteQueue } from "./write-queue.ts";

export const notesName = "reference-notes.json";
const maxBytes = 8 * 1024 * 1024;

/** Reads reference-notes.json, or an empty set when the workspace has no notes yet. */
export async function loadNotes(workspace: string) {
  const text = await readFile(join(workspace, notesName), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const file = text === null ? emptyNotes() : notesFile.parse(JSON.parse(text));
  return { file, exists: text !== null, body: `${JSON.stringify(file, null, 2)}\n` };
}

/**
 * GET   /api/reference-notes  Every note.
 * POST  /api/reference-notes  Applies one change (see noteAction). Saving a note answers with that note alone;
 *                             any other change answers with every note.
 */
export function notesRoute(getWorkspace: () => string, origin: string, enqueue: ReturnType<typeof createWriteQueue>) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    const send = (status: number, body: unknown) => response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    }).end(JSON.stringify(body));
    try {
      if (request.method === "GET") return send(200, (await loadNotes(getWorkspace())).file);
      if (request.method !== "POST") {
        response.setHeader("Allow", "GET, POST");
        return send(405, { error: "Use GET to read reference notes or POST to change them." });
      }
      if (request.headers.origin && request.headers.origin !== origin) return send(403, { error: "Open SciDoc locally to write notes." });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxBytes) { request.resume(); return send(413, { error: "This note is too long to save." }); }
        chunks.push(chunk);
      }
      let value: unknown = null;
      try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* refused below */ }
      const parsed = noteAction.safeParse(value);
      if (!parsed.success) return send(422, { error: "This note could not be read." });
      const action = parsed.data;
      await enqueue(async () => {
        const workspace = getWorkspace();
        const { file } = await loadNotes(workspace);
        let next: typeof file;
        try {
          next = applyNoteAction(file, action);
        } catch (reason) {
          if (reason instanceof NoteConflict) return send(409, { error: reason.message, reason: reason.reason });
          throw reason;
        }
        if (next !== file) {
          const path = join(workspace, notesName);
          const staged = `${path}.${randomUUID()}.tmp`;
          try {
            await writeFile(staged, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
            await rename(staged, path);
          } finally {
            await rm(staged, { force: true });
          }
        }
        send(200, action.action === "save" ? next.notes.find(({ id }) => id === action.id) : next);
      });
    } catch (error) {
      console.error("Reference notes operation failed", error);
      if (!response.headersSent) send(500, { error: "Could not read or save reference notes in this workspace." });
    }
  };
}
