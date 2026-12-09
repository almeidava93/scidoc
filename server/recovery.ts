import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import { readManuscript } from "../shared/manuscript.ts";
import type { createWriteQueue } from "./write-queue.ts";

const recoverySchema = z.strictObject({
  baseEtag: z.string(),
  savedAt: z.string().datetime(),
  snapshot: z.unknown(),
});

export function recoveryRoute(getWorkspace: () => string, origin: string, enqueue: ReturnType<typeof createWriteQueue>) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    const send = (status: number, body: unknown) => response.writeHead(status, {
      "Content-Type": "application/json", "Cache-Control": "no-store",
    }).end(JSON.stringify(body));
    const path = join(getWorkspace(), "recovery.json");
    try {
      if (request.method !== "GET" && request.headers.origin && request.headers.origin !== origin) {
        return send(403, { error: "Open SciDoc locally to manage recovery copies." });
      }
      if (request.method === "GET") {
        const content = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        return send(200, content ? JSON.parse(content) : null);
      }
      if (request.method === "DELETE") {
        await enqueue(() => rm(path, { force: true }));
        return send(200, { ok: true });
      }
      if (request.method !== "POST") return send(405, { error: "Use GET, POST, or DELETE for recovery." });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 5 * 1024 * 1024) { request.resume(); return send(413, { error: "The recovery copy exceeds 5 MiB." }); }
        chunks.push(chunk);
      }
      const input = recoverySchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      const recovery = { ...input, snapshot: readManuscript(input.snapshot) };
      await enqueue(async () => {
        const staged = `${path}.${randomUUID()}.tmp`;
        try {
          await writeFile(staged, `${JSON.stringify(recovery)}\n`, { flag: "wx" });
          await rename(staged, path);
        } finally { await rm(staged, { force: true }); }
      });
      return send(200, { ok: true });
    } catch (error) {
      return send(422, { error: error instanceof Error ? error.message : "Could not write the recovery copy." });
    }
  };
}
