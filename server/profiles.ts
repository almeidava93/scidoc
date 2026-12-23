import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { unzipSync } from "fflate";
import { inspectStyleFiles, packStyleFiles, readStyleFiles } from "./latex-style.ts";
import { keepsDefault, loadProfiles, profileFile, profileFileTypes as fileTypes, profileSetSchema } from "./workspace-files.ts";
import type { LatexStyleKit } from "../shared/latex-style.ts";
import type { createWriteQueue } from "./write-queue.ts";

export function profilesRoute(workspace: string, origin: string, enqueue: ReturnType<typeof createWriteQueue>) {
  const path = join(workspace, "profiles.json");
  function send(response: ServerResponse, status: number, body: unknown, etag?: string) {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...(etag ? { ETag: etag } : {}) })
      .end(JSON.stringify(body));
  }
  function etag(value: unknown) { return `"${createHash("sha256").update(JSON.stringify(value)).digest("hex")}"`; }
  return async (request: IncomingMessage, response: ServerResponse) => {
    try {
      if (request.method === "GET") {
        const set = await loadProfiles(workspace);
        return send(response, 200, set, etag(set));
      }
      if (request.method !== "PUT") return send(response, 405, { error: "Use GET or PUT for styles." });
      if (request.headers.origin && request.headers.origin !== origin) return send(response, 403, { error: "Open SciDoc locally to edit styles." });
      if (!request.headers["if-match"]) return send(response, 428, { error: "Reload the styles before saving." });
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > 256_000) {
          request.resume();
          return send(response, 413, { error: "The styles exceed the size limit." });
        }
        chunks.push(chunk);
      }
      const set = profileSetSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      if (!keepsDefault(set)) return send(response, 422, { error: "The default style can't be changed. Create a new style instead." });
      for (const profile of set.profiles) {
        for (const [field, types] of Object.entries(fileTypes)) {
          const path = profile.settings[field as keyof typeof fileTypes];
          if (path) await profileFile(workspace, path, [...types], true);
        }
      }
      await enqueue(async () => {
        const current = await loadProfiles(workspace);
        if (request.headers["if-match"] !== etag(current)) return send(response, 412, { error: "The styles changed in another window. Close and reopen Styles, then try again." });
        const staged = `${path}.${randomUUID()}.tmp`;
        try {
          await writeFile(staged, `${JSON.stringify(set, null, 2)}\n`, { flag: "wx" });
          await rename(staged, path);
        } finally { await rm(staged, { force: true }); }
        send(response, 200, set, etag(set));
      });
    } catch (reason) {
      send(response, 422, { error: reason instanceof Error ? reason.message : "Could not save the style." });
    }
  };
}

export async function profileFileRoute(request: IncomingMessage, response: ServerResponse, workspace: string, origin: string, url: URL) {
  function error(status: number, message: string) {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
      .end(JSON.stringify({ error: message }));
  }
  if (request.method !== "POST") return error(405, "Use POST to upload a profile file.");
  if (request.headers.origin && request.headers.origin !== origin) return error(403, "Open SciDoc locally to upload profile files.");
  const field = url.searchParams.get("field") ?? "";
  if (!Object.hasOwn(fileTypes, field)) return error(400, "Choose a Word reference, LaTeX template, CSL file, or LaTeX style files.");
  const extension = extname(url.searchParams.get("name") ?? "").toLowerCase();
  if (!(fileTypes[field as keyof typeof fileTypes] as readonly string[]).includes(extension)) return error(400, "Choose a supported file type for this profile setting.");
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > 10 * 1024 * 1024) {
        request.resume();
        return error(413, "Choose a profile file under 10 MiB.");
      }
      chunks.push(chunk);
    }
    let contents = Buffer.concat(chunks);
    let kit: LatexStyleKit | undefined;
    if (!contents.length) return error(422, "The profile file is empty.");
    if (field === "wordReference") {
      let entries: Record<string, Uint8Array>;
      try {
        let expanded = 0;
        let count = 0;
        entries = unzipSync(contents, { filter: (file) => {
          expanded += file.originalSize;
          count++;
          if (expanded > 50 * 1024 * 1024 || count > 1000) throw new Error("The Word reference is too large.");
          return file.name === "[Content_Types].xml" || file.name === "word/document.xml";
        } });
      } catch { return error(422, "The Word reference is not a valid DOCX file or exceeds 50 MiB when expanded."); }
      if (!entries["[Content_Types].xml"] || !entries["word/document.xml"]) return error(422, "The Word reference is missing DOCX document files.");
    } else if (field === "latexStyle") {
      const files = readStyleFiles(contents);
      kit = inspectStyleFiles(files);
      contents = Buffer.from(packStyleFiles(files));
    } else {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(contents);
      if (field === "latexTemplate" && !text.includes("$body$")) return error(422, "The LaTeX template must contain $body$.");
      if (field === "cslFile" && (/<!DOCTYPE|<!ENTITY/iu.test(text) || !/<style\b/iu.test(text))) {
        return error(422, "The CSL file must contain a style element without entity declarations.");
      }
    }
    const path = `profile-assets/${randomUUID()}${extension}`;
    await mkdir(join(workspace, "profile-assets"), { recursive: true });
    await writeFile(join(workspace, path), contents, { flag: "wx" });
    response.writeHead(201, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
      .end(JSON.stringify({ path, ...(kit && { kit }) }));
  } catch (reason) {
    error(422, reason instanceof Error ? reason.message : "Could not upload the profile file.");
  }
}
