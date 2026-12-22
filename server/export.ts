import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { plugins } from "@citation-js/core";
import "@citation-js/plugin-csl";
import { zipSync } from "fflate";
import { loadManuscript } from "./manuscript.ts";
import { loadExportProfile, profileFile, workspaceFigure } from "./workspace-files.ts";
import { latexBibliographyMarker, toPandoc } from "./pandoc.ts";
import { updateableWordFields } from "./word-fields.ts";
import { houseStyle } from "../shared/document-style.ts";
import { styleWordDocument, wordPageSetup } from "./house-style.ts";
import { toolCommand, toolEnvironment } from "./tools.ts";
import { cslReference } from "./csl-reference.ts";
import { bibliographyFile, bibliographyKeys, latexBibliographyStyle } from "./latex-bibliography.ts";

const formats = {
  docx: { name: "manuscript.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  latex: { name: "manuscript-latex.zip", type: "application/zip" },
  pdf: { name: "manuscript.pdf", type: "application/pdf" },
};
type Format = keyof typeof formats;
const exec = promisify(execFile);
/** Two minutes per tool run; the tool installer allows longer while Tectonic downloads packages. */
const exportTimeout = Number(process.env.SCIDOC_EXPORT_TIMEOUT_MS) || 120_000;

async function run(executable: "pandoc" | "tectonic", args: string[], cwd: string, input?: string) {
  // The bundled tools from `npm run tools`, or ones on PATH when those are not installed.
  const command = exec(toolCommand(executable), args, {
    cwd, env: toolEnvironment(executable), timeout: exportTimeout, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
  });
  command.child.stdin?.on("error", () => {});
  command.child.stdin?.end(input);
  try {
    return await command;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
    if (failure.code === "ENOENT") throw new Error(`SciDoc's ${executable === "pandoc" ? "Pandoc" : "Tectonic"} is not installed. Run "npm run tools" in the SciDoc folder, then export again.`);
    if (failure.killed) throw new Error(`${executable} timed out. Check your figure sizes and confirm the TeX packages are available.`);
    throw new Error(`${executable} could not export this manuscript. ${failure.stderr?.trim().slice(-1600) || failure.message}`);
  }
}

async function stageFigures(workspace: string, staging: string, assets: Map<string, string>) {
  const root = await realpath(workspace);
  let totalBytes = 0;
  for (const [source, destination] of assets) {
    const { local, size } = await workspaceFigure(root, source);
    totalBytes += size;
    if (totalBytes > 50 * 1024 * 1024) throw new Error("Reduce the combined figure size below 50 MiB before exporting.");
    const target = join(staging, destination);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, await readFile(local));
  }
}

/**
 * Pandoc's template prints the BibLaTeX or natbib bibliography at the end of the document. With an appendix,
 * move it to the marker before the appendix, as citeproc does for Word and PDF.
 */
export function bibliographyBeforeAppendix(latex: string) {
  const marker = latex.indexOf(latexBibliographyMarker);
  if (marker < 0) return latex;
  const after = latex.slice(marker + latexBibliographyMarker.length);
  const commands = /^[ \t]*(?:\\printbibliography\b.*|\\bibliography\{.*\}|\\renewcommand\\(?:bib|ref)name\{.*\})[ \t]*\r?\n/gmu;
  const moved = after.match(commands) ?? [];
  if (!moved.length) return latex;
  return `${latex.slice(0, marker)}${moved.map((line) => line.trim()).join("\n")}${after.replace(commands, "")}`;
}

export async function exportManuscript(workspace: string, directory: string, format: Format) {
  const { snapshot } = await loadManuscript(workspace);
  const profile = await loadExportProfile(workspace);
  const { stdout } = await run("pandoc", ["--from=markdown", "--to=json"], directory, "");
  const version: number[] = JSON.parse(stdout)["pandoc-api-version"];
  if (version[0] !== 1 || version[1] < 23) throw new Error("Install Pandoc 3 or newer to export this manuscript.");

  const references = snapshot.references.map(cslReference);
  const style = profile.citationStyle ?? snapshot.citationStyle ?? "apa";
  const look = profile.style ?? houseStyle;
  const customCsl = profile.cslFile && await profileFile(workspace, profile.cslFile, [".csl"]);

  if (format === "latex") {
    // The LaTeX bundle keeps live citations: \autocite or \citep commands that resolve against references.bib.
    const mode = profile.latexCitations ?? "biblatex";
    const keys = bibliographyKeys(references);
    const template = profile.latexTemplate && await profileFile(workspace, profile.latexTemplate, [".latex", ".tex"]);
    const { document, assets } = toPandoc(snapshot, version, false, (id) => keys.get(id) ?? id, "latex", template ? undefined : look, false);
    await stageFigures(workspace, directory, assets);
    await writeFile(join(directory, "references.bib"), bibliographyFile(references, keys, mode));
    const bibliographyStyle = profile.latexBibliographyStyle
      ?? latexBibliographyStyle(mode, style, customCsl ? await readFile(customCsl, "utf8") : undefined);
    await run("pandoc", ["--from=json", "--standalone", `--${mode}`, "--bibliography=references.bib",
      `--metadata=biblio-style:${bibliographyStyle}`, "--to=latex", "--output=main.tex",
      ...(template ? [`--template=${template}`] : [])], directory, JSON.stringify(document));
    await writeFile(join(directory, "main.tex"), bibliographyBeforeAppendix(await readFile(join(directory, "main.tex"), "utf8")));
    const members = ["main.tex", "references.bib", ...assets.values()];
    const files = await Promise.all(members.map(async (name) => [name, await readFile(join(directory, name))] as const));
    return zipSync(Object.fromEntries(files), { level: 0 });
  }

  const template = format === "pdf" && profile.latexTemplate && await profileFile(workspace, profile.latexTemplate, [".latex", ".tex"]);
  const reference = format === "docx" && profile.wordReference && await profileFile(workspace, profile.wordReference, [".docx"]);
  const { document, assets, runStyles } = toPandoc(snapshot, version, format === "docx", undefined,
    format === "docx" ? "docx" : "latex", format === "pdf" && !template ? look : undefined);
  await stageFigures(workspace, directory, assets);
  await writeFile(join(directory, "references.json"), JSON.stringify(references, null, 2));
  let csl = customCsl;
  if (!csl) {
    const styles = plugins.config.get("@csl").styles;
    const definition = styles.has(style)
      ? styles.get(style)
      : await readFile(new URL(`../client/src/csl/${style}.csl`, import.meta.url), "utf8");
    csl = join(directory, "style.csl");
    await writeFile(csl, definition);
  }

  // Word and PDF render citations with the journal's CSL style; link-citations makes them clickable.
  const input = JSON.stringify(document);
  const flags = ["--from=json", "--standalone", "--citeproc", "--bibliography=references.json", `--csl=${csl}`];
  if (format === "docx") {
    let pageSetup = reference;
    if (!reference && profile.style) {
      pageSetup = join(directory, "reference.docx");
      await run("pandoc", [`--output=${pageSetup}`, "--print-default-data-file=reference.docx"], directory);
      await writeFile(pageSetup, wordPageSetup(await readFile(pageSetup), profile.style));
    }
    await run("pandoc", [...flags, "--to=docx", "--output=manuscript.docx", ...(pageSetup ? [`--reference-doc=${pageSetup}`] : [])], directory, input);
    // The document style applies unless the profile brings its own reference document.
    const styled = styleWordDocument(await readFile(join(directory, "manuscript.docx")), { runStyles, style: reference ? undefined : look });
    return updateableWordFields(Buffer.from(styled), snapshot);
  }

  // Tectonic bundles no Biber, so the PDF keeps citeproc-rendered citations.
  await run("pandoc", [...flags, "--to=latex", "--output=main.tex", ...(template ? [`--template=${template}`] : [])], directory, input);
  await run("tectonic", ["--untrusted", ...(process.env.SCIDOC_OFFLINE_TEST === "1" ? ["--only-cached"] : []), "main.tex"], directory);
  return readFile(join(directory, "main.pdf"));
}

export function exportRoute(workspace: string, origin: string) {
  let running = false;
  return async (request: IncomingMessage, response: ServerResponse, formatName: string) => {
    function error(status: number, message: string) {
      response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
        .end(JSON.stringify({ error: message }));
    }

    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      return error(405, "Use POST to export the saved manuscript.");
    }
    if (request.headers.origin && request.headers.origin !== origin) return error(403, "Open SciDoc locally to export.");
    if (!Object.hasOwn(formats, formatName)) return error(400, "Choose DOCX, LaTeX, or PDF.");
    if (running) return error(409, "An export is already running. Try again when it finishes.");
    const format = formatName as Format;
    running = true;
    let staging: string | undefined;
    try {
      staging = await mkdtemp(join(tmpdir(), "scidoc-export-"));
      const result = await exportManuscript(workspace, staging, format);
      response.writeHead(200, {
        "Content-Type": formats[format].type,
        "Content-Disposition": `attachment; filename="${formats[format].name}"`,
        "Cache-Control": "no-store",
      }).end(result);
    } catch (failure) {
      error(422, failure instanceof Error ? failure.message : "The export failed.");
    } finally {
      running = false;
      if (staging) await rm(staging, { recursive: true, force: true }).catch(console.error);
    }
  };
}
