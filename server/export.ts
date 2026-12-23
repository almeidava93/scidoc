import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { plugins } from "@citation-js/core";
import "@citation-js/plugin-csl";
import { zipSync } from "fflate";
import { z } from "zod";
import { loadManuscript } from "./manuscript.ts";
import { loadExportProfile, profileFile, workspaceFigure } from "./workspace-files.ts";
import { latexBibliographyMarker, toPandoc } from "./pandoc.ts";
import { updateableWordFields } from "./word-fields.ts";
import { houseStyle } from "../shared/document-style.ts";
import { styleWordDocument, wordPageSetup } from "./house-style.ts";
import { toolCommand, toolEnvironment } from "./tools.ts";
import { cslReference } from "./csl-reference.ts";
import { addProbes, approximateStyle, compareProbes, inspectStyleFiles, logProblems, placeStyleFiles, probeWords, readProbes, readStyleFiles, styleBibliography, styleOpening, styleTemplate } from "./latex-style.ts";
import { type LatexStyleReport, type LatexStyleSettings, latexStyleSettingsSchema } from "../shared/latex-style.ts";
import { type CitationStyle, citationStyleSchema, type ManuscriptSnapshot, newManuscript, readManuscript } from "../shared/manuscript.ts";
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
    throw new Error(`${executable} could not export this manuscript. ${failure.stderr?.trim().slice(-1600) || failure.message}`, { cause: failure.stderr });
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

async function pandocVersion(directory: string) {
  const { stdout } = await run("pandoc", ["--from=markdown", "--to=json"], directory, "");
  const version: number[] = JSON.parse(stdout)["pandoc-api-version"];
  if (version[0] !== 1 || version[1] < 23) throw new Error("Install Pandoc 3 or newer to export this manuscript.");
  return version;
}

type JournalStyle = { files: Map<string, Uint8Array>; settings: LatexStyleSettings; bibliographyStyle?: string };

/** Writes main.tex, the bibliography, and the journal's untouched style files, ready for LaTeX. Returns their names. */
async function writeJournalLatex(directory: string, snapshot: ManuscriptSnapshot, version: number[], style: CitationStyle, journal: JournalStyle, workspace?: string) {
  const references = snapshot.references.map(cslReference);
  const keys = bibliographyKeys(references);
  const { document, assets } = toPandoc(snapshot, version, false, (id) => keys.get(id) ?? id, "latex", undefined, false, journal.settings);
  if (workspace) await stageFigures(workspace, directory, assets);
  const placed = placeStyleFiles(journal.files, journal.settings.main);
  for (const [name, bytes] of placed) {
    const target = join(directory, name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  await writeFile(join(directory, "references.bib"), bibliographyFile(references, keys, "natbib"));
  // Written after the style's files, under a name placeStyleFiles keeps free.
  await writeFile(join(directory, "main.template"), styleTemplate(styleOpening(journal.files, journal.settings, style)));
  await run("pandoc", ["--from=json", "--standalone", "--natbib", "--template=main.template", "--to=latex", "--output=main.tex",
    `--metadata=biblio-style:${journal.bibliographyStyle ?? styleBibliography(journal.files, journal.settings, style)}`], directory, JSON.stringify(document));
  await writeFile(join(directory, "main.tex"), bibliographyBeforeAppendix(await readFile(join(directory, "main.tex"), "utf8")));
  return ["main.tex", "references.bib", ...assets.values(), ...placed.keys()];
}

/** Compiles main.tex with a journal's style, and reports LaTeX's own message when that fails. */
const tectonic = (directory: string) => run("tectonic", ["--untrusted", "--keep-logs", ...(process.env.SCIDOC_OFFLINE_TEST === "1" ? ["--only-cached"] : []), "main.tex"], directory).catch((reason: Error) => {
  const message = /^error: \S+?:\d+: (.+(?:\n(?!error:|\s*$).+)*)/mu.exec(String(reason.cause))?.[1].replace(/\s+/gu, " ").trim();
  if (!message) throw reason;
  // TeX shows an unknown command at the end of the line it stopped on.
  const command = /^Undefined control sequence/u.test(message) && /^! Undefined control sequence\.?\r?\n.*?(\\[A-Za-z@]+)[ \t]*\r?$/mu.exec(String(reason.cause))?.[1];
  const unknown = /Unknown option [`'"]([^'"]+)['"] for/u.exec(message)?.[1];
  if (unknown) throw new Error(`The journal's files have no option called “${unknown}”. In File → Styles, edit this style and change what is chosen under “Which version of the paper?”.`);
  if (command) throw new Error(`LaTeX stopped: the journal's files use ${command}, which the chosen options don't define. Some options only work together. In File → Styles, edit this style and change what is chosen.`);
  throw new Error(`LaTeX stopped with this style: ${message.replace(/\.$/u, "")}. Check the style in File → Styles, or export LaTeX to work on the files yourself.`);
});
/** TeX logs mix encodings; only ASCII matters here. */
const texLog = (directory: string) => readFile(join(directory, "main.log"), "latin1");

/** A short manuscript using what conference papers do, for checking a style. */
function sampleManuscript() {
  const text = (value: string) => ({ type: "text", text: value });
  const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });
  const cell = (type: string, value: string) => ({ type, content: [paragraph(text(value))] });
  const sample = newManuscript();
  return readManuscript({ ...sample,
    metadata: { ...sample.metadata, title: probeWords.title, abstract: probeWords.abstract, language: "en-US",
      authors: [{ name: probeWords.author, email: "author@example.org", affiliations: ["Example University"], corresponding: true }, { name: "Ana Souza", affiliations: ["Example Hospital"] }] },
    references: [{ id: "chen2021", type: "article-journal", title: "Sampling strategies", "container-title": "Journal of Examples", author: [{ given: "Mira", family: "Chen" }], issued: { "date-parts": [[2021]] } }],
    document: { type: "doc", content: [
      { type: "heading", attrs: { id: "sec-sample", level: 1 }, content: [text("Introduction")] },
      paragraph(text("See "), { type: "crossReference", attrs: { targetId: "sec-sample" } }, text(" and "), { type: "citation", attrs: { items: [{ referenceId: "chen2021" }] } }, text(".")),
      { type: "equation", attrs: { id: "eq-sample" }, content: [text("a = b")] },
      { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("A list item"))] }] },
      { type: "table", attrs: { id: "tab-sample", caption: "A table." }, content: [
        { type: "tableRow", content: [cell("tableHeader", "Name"), cell("tableHeader", "Value")] },
        { type: "tableRow", content: [cell("tableCell", "A"), cell("tableCell", "1")] }] },
    ] } });
}

/**
 * Exports a sample with a journal's style, and measures it against a document that uses the style alone. Whatever
 * SciDoc's export would change shows up as a difference.
 */
export async function checkLatexStyle(directory: string, journal: JournalStyle, style: CitationStyle): Promise<LatexStyleReport> {
  const [exported, alone] = [join(directory, "exported"), join(directory, "alone")];
  await Promise.all([mkdir(exported), mkdir(alone)]);
  await writeJournalLatex(exported, sampleManuscript(), await pandocVersion(directory), style, journal);
  const full = await readFile(join(exported, "main.tex"), "utf8");
  // The style by itself: the same title and authors, with nothing SciDoc adds before the text.
  const front = full.slice(full.indexOf("\\begin{document}"), full.search(/^\\section\b/mu));
  for (const [name, bytes] of placeStyleFiles(journal.files, journal.settings.main)) {
    await mkdir(dirname(join(alone, name)), { recursive: true });
    await writeFile(join(alone, name), bytes);
  }
  await writeFile(join(alone, "main.tex"), addProbes(`${styleOpening(journal.files, journal.settings, style)}\n${front}\n\\end{document}\n`));
  await writeFile(join(exported, "main.tex"), addProbes(full));
  // The export first, so its message is the one shown when both fail.
  await tectonic(exported);
  await tectonic(alone);
  const [exportLog, aloneLog] = await Promise.all([texLog(exported), texLog(alone)]);
  const values = readProbes(aloneLog);
  const problems = [...compareProbes(values, readProbes(exportLog)), ...logProblems(exportLog)];
  if (values.size < 30) problems.push("SciDoc could not read the style's settings.");
  if (!values.has("title.size")) problems.push("The style doesn't print the title where SciDoc puts it.");
  const source = [...journal.files.values()].map((bytes) => Buffer.from(bytes).toString("latin1")).join("\n");
  if (/\\icmltitle\b/u.test(source)) problems.push("This style has its own commands for the title and authors, which SciDoc doesn't fill in yet.");
  const notes = values.has("author.size") ? [] : ["With these options, the style hides the authors."];
  return { matches: problems.length === 0, compared: values.size, problems, notes: [...notes, ...inspectStyleFiles(journal.files).notes],
    style: approximateStyle(values), twoColumn: values.get("columns") === "2" };
}

export async function exportManuscript(workspace: string, directory: string, format: Format, warn: (warnings: string[]) => void = () => {}) {
  const { snapshot } = await loadManuscript(workspace);
  const profile = await loadExportProfile(workspace);
  const version = await pandocVersion(directory);

  const references = snapshot.references.map(cslReference);
  const style = profile.citationStyle ?? snapshot.citationStyle ?? "apa";
  const look = profile.style ?? houseStyle;
  const customCsl = profile.cslFile && await profileFile(workspace, profile.cslFile, [".csl"]);

  if (format !== "docx" && profile.latexStyle && profile.latexStyleSettings) {
    const files = readStyleFiles(await readFile(await profileFile(workspace, profile.latexStyle, [".zip"])));
    const names = await writeJournalLatex(directory, snapshot, version, style,
      { files, settings: profile.latexStyleSettings, bibliographyStyle: profile.latexBibliographyStyle }, workspace);
    if (format === "latex") {
      return zipSync(Object.fromEntries(await Promise.all(names.map(async (name) => [name, await readFile(join(directory, name))] as const))), { level: 0 });
    }
    await tectonic(directory);
    warn(logProblems(await texLog(directory)));
    return readFile(join(directory, "main.pdf"));
  }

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

const checkRequest = z.strictObject({ latexStyle: z.string().min(1), latexStyleSettings: latexStyleSettingsSchema,
  latexBibliographyStyle: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/u).optional(), citationStyle: citationStyleSchema.optional() });

/** GET lists the styles in an uploaded ZIP; POST checks one by exporting a sample with it. */
export function latexStyleRoute(workspace: string, origin: string) {
  let running = false;
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(JSON.stringify(body));
    };
    const load = async (path: string) => readStyleFiles(await readFile(await profileFile(workspace, path, [".zip"], true)));
    let staging: string | undefined;
    let mine = false;
    try {
      if (request.method === "GET") return send(200, inspectStyleFiles(await load(url.searchParams.get("path") ?? "")));
      if (request.method !== "POST") return send(405, { error: "Use GET or POST for LaTeX styles." });
      if (request.headers.origin && request.headers.origin !== origin) return send(403, { error: "Open SciDoc locally to check a style." });
      if (running) return send(409, { error: "A style is already being checked. Try again when it finishes." });
      running = mine = true;
      let body = "";
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 10_000) throw new Error("The style settings are too long.");
      }
      const { latexStyle, latexStyleSettings, latexBibliographyStyle, citationStyle } = checkRequest.parse(JSON.parse(body));
      staging = await mkdtemp(join(tmpdir(), "scidoc-style-"));
      send(200, await checkLatexStyle(staging, { files: await load(latexStyle), settings: latexStyleSettings, bibliographyStyle: latexBibliographyStyle },
        citationStyle ?? (await loadManuscript(workspace)).snapshot.citationStyle ?? "apa"));
    } catch (failure) {
      send(422, { error: failure instanceof Error ? failure.message : "The style could not be checked." });
    } finally {
      if (mine) running = false;
      if (staging) await rm(staging, { recursive: true, force: true }).catch(console.error);
    }
  };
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
      let warnings: string[] = [];
      const result = await exportManuscript(workspace, staging, format, (found) => { warnings = found; });
      response.writeHead(200, {
        "Content-Type": formats[format].type,
        "Content-Disposition": `attachment; filename="${formats[format].name}"`,
        "Cache-Control": "no-store",
        ...(warnings.length && { "X-SciDoc-Warnings": encodeURIComponent(warnings.join(" ")) }),
      }).end(result);
    } catch (failure) {
      error(422, failure instanceof Error ? failure.message : "The export failed.");
    } finally {
      running = false;
      if (staging) await rm(staging, { recursive: true, force: true }).catch(console.error);
    }
  };
}
