import { createHash } from "node:crypto";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, normalize, sep } from "node:path";
import { gunzipSync } from "node:zlib";
import { unzipSync } from "fflate";

export async function download(archive: { url: string; size: number; sha256: string }, signal?: AbortSignal, progress?: (n: number) => void) {
  const response = await fetch(archive.url, { signal });
  if (!response.ok || !response.body) throw new Error(`Downloading ${archive.url} failed with HTTP ${response.status}.`);
  const bytes = new Uint8Array(archive.size);
  let offset = 0;
  for await (const chunk of response.body) {
    bytes.set(chunk, offset);
    offset += chunk.length;
    progress?.(offset);
  }
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (offset !== archive.size || digest !== archive.sha256) {
    throw new Error(`${basename(archive.url)} does not match its published checksum. Nothing was installed.`);
  }
  return bytes;
}

/** A path inside the target folder; an archive entry that would land outside it is refused. */
function inside(folder: string, name: string) {
  const path = normalize(join(folder, name));
  if (path !== folder && !path.startsWith(folder + sep)) throw new Error(`The archive entry ${name} is outside its folder.`);
  return path;
}

/** Unpacks a zip a few files at a time, so a large archive is never unpacked in memory at once. */
export async function unpackZip(bytes: Uint8Array, folder: string) {
  const entries: { name: string; size: number }[] = [];
  unzipSync(bytes, { filter: (file) => { entries.push({ name: file.name, size: file.originalSize }); return false; } });
  let batch = new Set<string>();
  let batchSize = 0;
  const flush = async () => {
    if (!batch.size) return;
    const wanted = batch;
    for (const [name, content] of Object.entries(unzipSync(bytes, { filter: (file) => wanted.has(file.name) }))) {
      const path = inside(folder, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    }
    batch = new Set();
    batchSize = 0;
  };
  for (const entry of entries) {
    if (entry.name.endsWith("/")) { await mkdir(inside(folder, entry.name), { recursive: true }); continue; }
    batch.add(entry.name);
    batchSize += entry.size;
    if (batchSize > 64 * 1024 * 1024) await flush();
  }
  await flush();
}

/** Unpacks a .tar.gz with its folders, symbolic links and file permissions (ustar, GNU and pax names). */
export async function unpackTar(bytes: Uint8Array, folder: string) {
  const tar = gunzipSync(bytes);
  let offset = 0;
  let longName: string | undefined;
  let longLink: string | undefined;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start: number, length: number) => header.subarray(start, start + length).toString("utf8").replace(/\0.*$/su, "");
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    const mode = Number.parseInt(field(100, 8).trim() || "644", 8);
    const type = field(156, 1) || "0";
    const prefix = field(345, 155);
    const name = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    const link = longLink ?? field(157, 100);
    longName = undefined;
    longLink = undefined;
    const content = tar.subarray(offset + 512, offset + 512 + size);
    const text = () => content.toString("utf8").replace(/\0.*$/su, "");
    if (type === "L") longName = text();
    else if (type === "K") longLink = text();
    else if (type === "x") {
      for (const record of text().split("\n")) {
        const value = /^\d+ (path|linkpath)=(.*)$/su.exec(record);
        if (value?.[1] === "path") longName = value[2];
        if (value?.[1] === "linkpath") longLink = value[2];
      }
    } else if (type === "5") await mkdir(inside(folder, name), { recursive: true });
    else if (type === "2") {
      const path = inside(folder, name);
      inside(folder, join(dirname(name), link));
      await mkdir(dirname(path), { recursive: true });
      await symlink(link, path);
    } else if (type === "0" || type === "\0") {
      const path = inside(folder, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
      await chmod(path, mode & 0o777);
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
}

