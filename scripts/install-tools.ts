/**
 * Installs the tools SciDoc ships with, each checked against a pinned SHA-256 digest: Pandoc and Tectonic
 * for exports, with the TeX packages PDF export uses, and LanguageTool with a Java runtime for spelling
 * and grammar. Exports and checking then work without anything else installed, and offline.
 *
 * Runs after `npm ci` and `npm install`; run `npm run tools` to repair an installation.
 * Set SCIDOC_SKIP_TOOLS=1 to skip it (for example, to use Pandoc and Tectonic from PATH instead).
 */
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, normalize, sep } from "node:path";
import { gunzipSync } from "node:zlib";
import { unzipSync } from "fflate";
import {
  bundledToolPath, type FolderArchive, javaArchives, javaDirectory, languageToolArchive, languageToolDirectory, languageToolVersion,
  platformKey, tectonicCacheDirectory, toolArchives, toolsDirectory, type ToolArchive, type ToolName, toolVersions,
} from "../server/tools.ts";

const duringInstall = process.env.npm_lifecycle_event === "postinstall";
const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(0)} MB`;

async function download(archive: { url: string; size: number; sha256: string }) {
  const response = await fetch(archive.url, { redirect: "follow" });
  if (!response.ok) throw new Error(`Downloading ${archive.url} failed with HTTP ${response.status}.`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length !== archive.size || digest !== archive.sha256) {
    throw new Error(`${basename(archive.url)} does not match its published checksum. Nothing was installed.`);
  }
  return bytes;
}

/** Reads one file out of a .tar.gz: 512-byte headers, each followed by its content padded to 512 bytes. */
function fromTar(bytes: Uint8Array, wanted: (name: string) => boolean) {
  const tar = gunzipSync(bytes);
  let offset = 0;
  let longName: string | undefined;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start: number, length: number) => header.subarray(start, start + length).toString("utf8").replace(/\0.*$/su, "");
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    const type = field(156, 1) || "0";
    const prefix = field(345, 155);
    const name = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    longName = undefined;
    const content = tar.subarray(offset + 512, offset + 512 + size);
    if (type === "L") longName = content.toString("utf8").replace(/\0.*$/su, "");
    else if ((type === "0" || type === "\0") && wanted(name)) return new Uint8Array(content);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
}

function extract(bytes: Uint8Array, archive: ToolArchive, name: ToolName) {
  // Match the expected path, or the program's file name wherever the archive keeps it.
  const program = basename(archive.binary);
  const wanted = (path: string) => path.replace(/^\.\//u, "") === archive.binary || basename(path) === program;
  const content = archive.url.endsWith(".zip")
    ? Object.values(unzipSync(bytes, { filter: (file) => wanted(file.name) }))[0]
    : fromTar(bytes, wanted);
  if (!content) throw new Error(`The ${name} archive has no ${program}.`);
  return content;
}

async function installTool(name: ToolName) {
  const archive = toolArchives[platformKey][name];
  const target = bundledToolPath(name);
  const marker = `${target}.sha256`;
  if ((await readFile(marker, "utf8").catch(() => "")).trim() === archive.sha256) {
    console.log(`SciDoc: ${name} ${toolVersions[name]} is installed.`);
    return;
  }
  console.log(`SciDoc: downloading ${name} ${toolVersions[name]} (${megabytes(archive.size)}) from ${new URL(archive.url).host}…`);
  const content = extract(await download(archive), archive, name);
  await mkdir(dirname(target), { recursive: true });
  // Write beside the target and rename, so an interrupted install never leaves a broken program.
  await writeFile(`${target}.partial`, content);
  await chmod(`${target}.partial`, 0o755);
  await rename(`${target}.partial`, target);
  await writeFile(marker, `${archive.sha256}\n`);
}

/** A path inside the target folder; an archive entry that would land outside it is refused. */
function inside(folder: string, name: string) {
  const path = normalize(join(folder, name));
  if (path !== folder && !path.startsWith(folder + sep)) throw new Error(`The archive entry ${name} is outside its folder.`);
  return path;
}

/** Unpacks a zip a few files at a time, so a large archive is never unpacked in memory at once. */
async function unpackZip(bytes: Uint8Array, folder: string) {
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
async function unpackTar(bytes: Uint8Array, folder: string) {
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

/** Renames a folder, retrying while Windows' virus scanner still holds files that were just written. */
async function renameFolder(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 20 || !["EPERM", "EACCES", "EBUSY"].includes(code ?? "")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

/** Installs a whole folder, such as the Java runtime or LanguageTool, replacing an older copy. */
async function installFolder(label: string, archive: FolderArchive, folder: string) {
  const marker = `${folder}.sha256`;
  if ((await readFile(marker, "utf8").catch(() => "")).trim() === archive.sha256) {
    console.log(`SciDoc: ${label} is installed.`);
    return;
  }
  console.log(`SciDoc: downloading ${label} (${megabytes(archive.size)}) from ${new URL(archive.url).host}…`);
  const bytes = await download(archive);
  // Unpack beside the target and rename, so an interrupted install never leaves a broken folder.
  const staging = `${folder}.partial`;
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  if (archive.url.endsWith(".zip")) await unpackZip(bytes, staging);
  else await unpackTar(bytes, staging);
  await rm(marker, { force: true });
  await rm(folder, { recursive: true, force: true });
  await renameFolder(staging, folder);
  await writeFile(marker, `${archive.sha256}\n`);
}

/**
 * Tectonic fetches TeX packages the first time a document needs them. Exporting a sample manuscript
 * that uses every feature fetches them now, so PDF export also works offline. The sample is redone
 * when Tectonic or the house style changes.
 */
async function warmTectonic() {
  // The first run downloads many packages, which can take longer than an export normally may.
  process.env.SCIDOC_EXPORT_TIMEOUT_MS ??= "900000";
  const [{ exportManuscript }, houseStyle] = await Promise.all([
    import("../server/export.ts"), readFile(new URL("../server/house-style.ts", import.meta.url)),
  ]);
  const key = createHash("sha256").update(toolVersions.tectonic).update(houseStyle).digest("hex");
  const marker = join(tectonicCacheDirectory, ".scidoc-warm");
  if ((await readFile(marker, "utf8").catch(() => "")).trim() === key) {
    console.log("SciDoc: TeX packages for PDF export are installed.");
    return;
  }
  console.log("SciDoc: downloading the TeX packages PDF export uses (once; this can take a few minutes)…");
  const workspace = await mkdtemp(join(tmpdir(), "scidoc-tools-"));
  try {
    await mkdir(join(workspace, "figures"));
    await copyFile(new URL("../fixtures/export/figures/calibration.png", import.meta.url), join(workspace, "figures", "calibration.png"));
    await writeFile(join(workspace, "manuscript.json"), JSON.stringify(sampleManuscript()));
    const staging = join(workspace, "export");
    await mkdir(staging);
    await exportManuscript(workspace, staging, "pdf");
    await mkdir(tectonicCacheDirectory, { recursive: true });
    await writeFile(marker, `${key}\n`);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

/** A short manuscript using everything the PDF layout draws on: title block, marks, math, figure, table, notes, citations. */
function sampleManuscript() {
  const text = (value: string, marks?: unknown[]) => ({ type: "text", text: value, ...(marks && { marks }) });
  const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });
  return {
    schemaVersion: 4,
    citationStyle: "vancouver",
    metadata: {
      title: "SciDoc export check",
      authors: [{ name: "Ana Souza", degrees: "MD", email: "ana@example.org", orcid: "0000-0002-1825-0097", affiliations: ["Example University"], corresponding: true }],
      abstract: "A sample used to prepare PDF export.",
      language: "en-US",
    },
    references: [{ id: "chen2021", type: "article-journal", title: "Sampling strategies", author: [{ given: "Mira", family: "Chen" }], issued: { "date-parts": [[2021]] } }],
    document: { type: "doc", content: [
      { type: "heading", attrs: { id: "sec-intro", level: 1 }, content: [text("Introduction")] },
      paragraph(
        text("Plain, "), text("bold", [{ type: "bold" }]), text(", "), text("italic", [{ type: "italic" }]), text(", "),
        text("struck", [{ type: "strike" }]), text(", "), text("underlined", [{ type: "underline" }]), text(", "),
        text("coloured and large", [{ type: "textColor", attrs: { color: "#c62828" } }, { type: "fontSize", attrs: { size: 14 } }]), text(", "),
        text("highlighted", [{ type: "highlight", attrs: { color: "#fff176" } }]), text(", H"), text("2", [{ type: "subscript" }]), text("O, x"),
        text("2", [{ type: "superscript" }]), text(", "), text("code", [{ type: "code" }]), text(", "),
        text("a link", [{ type: "link", attrs: { href: "https://example.org" } }]), text(", inline "),
        { type: "inlineMath", attrs: { latex: "\\alpha + \\beta" } }, text(", a note"),
        { type: "footnote", content: [text("A footnote.")] }, text(", and a citation "),
        { type: "citation", attrs: { items: [{ referenceId: "chen2021" }] } }, text("."),
      ),
      { type: "equation", attrs: { id: "eq-mean" }, content: [text("\\bar{x} = \\frac{1}{n}\\sum_{i=1}^{n} x_i")] },
      { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("A list item"))] }] },
      { type: "blockquote", content: [paragraph(text("A quotation."))] },
      { type: "figure", attrs: { id: "fig-sample", data: { asset: "figures/calibration.png", alt: "Sample figure", caption: "A figure", width: 60 } } },
      { type: "table", attrs: { id: "tbl-sample", caption: "A table." }, content: [
        { type: "tableRow", content: [{ type: "tableHeader", content: [paragraph(text("Name"))] }, { type: "tableHeader", content: [paragraph(text("Value"))] }] },
        { type: "tableRow", content: [{ type: "tableCell", content: [paragraph(text("A"))] }, { type: "tableCell", content: [paragraph(text("1"))] }] },
      ] },
      { type: "codeBlock", attrs: { language: null }, content: [text("print('hello')")] },
    ] },
  };
}

async function main() {
  if (process.env.SCIDOC_SKIP_TOOLS === "1") {
    console.log("SciDoc: SCIDOC_SKIP_TOOLS is set, so exports use Pandoc and Tectonic from PATH.");
    return;
  }
  if (!toolArchives[platformKey]) {
    console.warn(`SciDoc: there is no bundled Pandoc and Tectonic for ${platformKey}. Install Pandoc ${toolVersions.pandoc} and Tectonic and put them on PATH to export.`);
    return;
  }
  await mkdir(toolsDirectory, { recursive: true });
  await installTool("pandoc");
  await installTool("tectonic");
  await warmTectonic();
  if (process.env.SCIDOC_SKIP_LANGUAGETOOL === "1") {
    console.log("SciDoc: SCIDOC_SKIP_LANGUAGETOOL is set, so English spelling and grammar use the built-in checker.");
  } else {
    const java = javaArchives[platformKey];
    if (java) await installFolder("the Java runtime for LanguageTool", java, javaDirectory);
    await installFolder(`LanguageTool ${languageToolVersion}`, languageToolArchive, languageToolDirectory);
  }
  console.log(`SciDoc: tools are ready in ${toolsDirectory}.`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  if (duringInstall) {
    // A failed download must not fail `npm ci`; the editor works, and `npm run tools` retries.
    console.warn(`SciDoc: the export tools could not be installed: ${message}\nRun "npm run tools" to try again.`);
  } else {
    console.error(`SciDoc: ${message}`);
    process.exitCode = 1;
  }
});
