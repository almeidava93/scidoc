import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, relative, sep } from "node:path";
import { manuscriptDocument } from "../shared/manuscript.ts";
import { noteFigures } from "../shared/reference-notes.ts";
import { loadManuscript } from "./manuscript.ts";
import { loadNotes } from "./reference-notes.ts";
import { workspaceFigure } from "./workspace-files.ts";

const limit = 10 * 1024 * 1024;

function imageType(bytes: Buffer) {
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      && bytes.toString("ascii", 12, 16) === "IHDR" && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0) {
    return { extension: ".png", mime: "image/png" };
  }
  if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      && bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217) {
    return { extension: ".jpg", mime: "image/jpeg" };
  }
  return null;
}

export async function figuresRoute(request: IncomingMessage, response: ServerResponse, workspace: string, origin: string, url: URL) {
  function error(status: number, message: string) {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
      .end(JSON.stringify({ error: message }));
  }
  try {
    if (request.method === "GET") {
      if (url.searchParams.has("inventory")) {
        const { snapshot } = await loadManuscript(workspace);
        const referenced = new Set<string>();
        manuscriptDocument(snapshot.document).descendants((node) => {
          if (node.type.name === "figure") referenced.add(node.attrs.data.asset);
        });
        for (const asset of noteFigures((await loadNotes(workspace)).file)) referenced.add(asset);
        const missing: string[] = [];
        const root = await realpath(workspace);
        for (const asset of referenced) {
          try { await workspaceFigure(root, asset); } catch { missing.push(asset); }
        }
        const directory = join(workspace, "figures");
        const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch((reason: NodeJS.ErrnoException) => {
          if (reason.code === "ENOENT") return [];
          throw reason;
        });
        const unused = entries.filter((entry) => entry.isFile() && /\.(png|jpe?g)$/iu.test(entry.name))
          .map((entry) => relative(workspace, join(entry.parentPath, entry.name)).split(sep).join("/"))
          .filter((asset) => !referenced.has(asset));
        response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
          .end(JSON.stringify({ missing, unused }));
        return;
      }
      const source = url.searchParams.get("path") ?? "";
      if (!source.startsWith("figures/") || !/\.(png|jpe?g)$/iu.test(source)
          || source.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))) {
        return error(400, "Choose a figure inside this project.");
      }
      const { local, size } = await workspaceFigure(await realpath(workspace), source);
      if (size > limit) return error(413, "The figure exceeds 10 MiB.");
      const contents = await readFile(local);
      const type = imageType(contents);
      if (!type || extname(source).toLowerCase() !== type.extension && !(type.extension === ".jpg" && extname(source).toLowerCase() === ".jpeg")) {
        return error(422, "This figure is not a valid PNG or JPEG.");
      }
      response.writeHead(200, { "Content-Type": type.mime, "Cache-Control": "private, max-age=60", "X-Content-Type-Options": "nosniff" }).end(contents);
      return;
    }
    if (request.method !== "POST") return error(405, "Use GET to view or POST to upload a figure.");
    if (request.headers.origin && request.headers.origin !== origin) return error(403, "Open SciDoc locally to upload figures.");
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      bytes += chunk.length;
      if (bytes > limit) {
        request.resume();
        return error(413, "Choose a PNG or JPEG under 10 MiB.");
      }
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks);
    const type = imageType(data);
    if (!type) return error(422, "Choose a valid PNG or JPEG figure.");
    const asset = `figures/${randomUUID()}${type.extension}`;
    await mkdir(join(workspace, "figures"), { recursive: true });
    await writeFile(join(workspace, asset), data, { flag: "wx" });
    response.writeHead(201, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
      .end(JSON.stringify({ asset }));
  } catch (reason) {
    error(422, reason instanceof Error ? reason.message : "Could not access the figure.");
  }
}
