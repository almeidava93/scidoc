import type { Editor, JSONContent } from "@tiptap/core";
import { manuscriptFields } from "../../../shared/document-fields.ts";
import type { Node as DocumentNode } from "@tiptap/pm/model";
import { maxAbstractsRead, maxParagraphsRead, maxReferencesListed, maxSearchMatches } from "../../../shared/agent-tools.ts";
import { maxImageCharacters, type ToolImage } from "../../../shared/ai-chat.ts";
import type { CommentThread } from "../../../shared/comments.ts";
import { type CitationStyle, parseAuthors, type Reference } from "../../../shared/manuscript.ts";
import type { Target } from "../../../shared/structure.ts";
import { citationTexts } from "../citation-preview.ts";
import { buildIndex, countWords, pastedIdentifier, rankedSearch } from "../ranked-search.ts";
import type { ReferenceNote } from "../../../shared/reference-notes.ts";
import { indexNotes, searchNotes } from "../note-search.ts";
import { duplicateReference, referenceInfo, searchReferences, storedDoi, storedPmid } from "../references.ts";
import { getTargets } from "../structure.ts";
import { sectionAround } from "./aiCheck.ts";
import { anchorRange, type ReadableSegment, readableSegments, readableText } from "./aiReview.ts";

/**
 * What the AI chat's reading tools see: the manuscript as it is now, as numbered paragraphs (¶1, ¶2, …) with the
 * tables, figures and the start of the appendix between them. Numbers are positions in the document, so they are
 * the same in every tool until a paragraph is added or removed. Table cells are not numbered: a table is one block.
 */

export type Paragraph = { number: number; text: string; from: number; to: number };
type Block =
  | { kind: "paragraph"; paragraph: Paragraph }
  | { kind: "table" | "figure"; pos: number; node: DocumentNode; target?: Target }
  | { kind: "appendix"; pos: number; title: string };

export type DocumentMap = {
  segments: ReadableSegment[];
  paragraphs: Paragraph[];
  blocks: Block[];
  targets: Target[];
};

const quoted = (text: string) => `“${text}”`;
const clip = (text: string, length: number) => text.length > length ? `${text.slice(0, length - 1)}…` : text;
const words = (text: string) => text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
const normal = (text: string) => text.trim().toLowerCase().replace(/\s+/gu, " ");

export function documentMap(editor: Editor): DocumentMap {
  const segments = readableSegments(editor);
  const byStart = new Map(segments.map((segment) => [segment.from, segment]));
  const targets = getTargets(editor);
  const targetAt = new Map(targets.map((target) => [target.pos, target]));
  const paragraphs: Paragraph[] = [];
  const blocks: Block[] = [];
  editor.state.doc.descendants((node, pos) => {
    const name = node.type.name;
    if (name === "table" || name === "figure") {
      blocks.push({ kind: name, pos, node, target: targetAt.get(pos) });
      return false;
    }
    if (name === "appendix") {
      blocks.push({ kind: "appendix", pos, title: String(node.attrs.title ?? "Appendix") });
      return false;
    }
    if (!node.isTextblock) return true;
    const segment = byStart.get(pos);
    if (segment) {
      const paragraph = { number: paragraphs.length + 1, text: segment.text.trim(), from: segment.from, to: segment.to };
      paragraphs.push(paragraph);
      blocks.push({ kind: "paragraph", paragraph });
    }
    return false;
  });
  return { segments, paragraphs, blocks, targets };
}

/** A table's cells as the reader sees them, row by row. */
function tableRows(map: DocumentMap, table: DocumentNode, pos: number) {
  const rows: string[][] = [];
  table.forEach((row, rowOffset) => {
    const cells: string[] = [];
    const rowPos = pos + 1 + rowOffset;
    row.forEach((cell, cellOffset) => {
      const from = rowPos + 1 + cellOffset;
      cells.push(readableText(map.segments, from, from + cell.nodeSize).replace(/\n\n/gu, " / "));
    });
    rows.push(cells);
  });
  const first = table.firstChild;
  let header = Boolean(first?.childCount);
  first?.forEach((cell) => { if (cell.type.name !== "tableHeader") header = false; });
  return { rows, header };
}

const tableLabel = (block: Extract<Block, { kind: "table" | "figure" }>) =>
  block.target?.label ?? (block.kind === "table" ? "An unnumbered table" : "An unnumbered figure");
const caption = (block: Extract<Block, { kind: "table" | "figure" }>) =>
  String(block.kind === "figure" ? block.node.attrs.data?.caption ?? "" : block.node.attrs.caption ?? "").trim();

/** A block of the manuscript as text, to tell what changed between two moments: its label now, and its content. */
export type BlockText = { label: string; text: string };

/**
 * Every paragraph, table, figure caption and the appendix's start, in order, as text. A block's content leaves out
 * its number, so adding a table earlier doesn't make every later one look changed.
 */
export function blockTexts(editor: Editor): BlockText[] {
  const map = documentMap(editor);
  return map.blocks.map((block): BlockText => {
    if (block.kind === "paragraph") return { label: `¶${block.paragraph.number}`, text: block.paragraph.text };
    if (block.kind === "appendix") return { label: `the appendix heading ${quoted(block.title)}`, text: `[appendix] ${block.title}` };
    const label = tableLabel(block);
    if (block.kind === "figure") return { label, text: `[figure] ${caption(block)}` };
    const { rows } = tableRows(map, block.node, block.pos);
    return { label, text: `[table] ${caption(block)}\n${rows.map((cells) => cells.join(" | ")).join("\n")}` };
  });
}

/** One block as a reading tool shows it. */
function renderBlock(map: DocumentMap, block: Block, rowLimit = 60) {
  if (block.kind === "paragraph") return `¶${block.paragraph.number} ${block.paragraph.text}`;
  if (block.kind === "appendix") return `[The appendix starts here: ${quoted(block.title)}]`;
  const label = tableLabel(block);
  const text = caption(block);
  if (block.kind === "figure") {
    const alt = String(block.node.attrs.data?.alt ?? "").trim();
    return `[${label}${text ? `: ${text}` : " (no caption)"}${alt ? ` (alt text: ${alt})` : ""}. Use view_figure to see it.]`;
  }
  const { rows, header } = tableRows(map, block.node, block.pos);
  const width = Math.max(0, ...rows.map((row) => row.length));
  const lines = [`[${label}${text ? `: ${text}` : " (no caption)"}. ${rows.length} rows × ${width} columns${header ? ", the first a header" : ""}:`];
  for (const row of rows.slice(0, rowLimit)) lines.push(`| ${row.map((cell) => clip(cell, 300)).join(" | ")} |`);
  if (rows.length > rowLimit) lines.push(`… ${rows.length - rowLimit} more rows: use get_table.`);
  return `${lines.join("\n")}]`;
}

function renderRange(map: DocumentMap, from: number, to: number) {
  return map.blocks.filter((block) => {
    const position = block.kind === "paragraph" ? block.paragraph.from : block.pos;
    return position >= from && position < to;
  }).map((block) => renderBlock(map, block)).join("\n");
}

/** The paragraph a position is in, or the last one before it. */
function paragraphBefore(map: DocumentMap, position: number) {
  let found: Paragraph | undefined;
  for (const paragraph of map.paragraphs) {
    if (paragraph.from > position) break;
    found = paragraph;
  }
  return found;
}

const span = (paragraphs: Paragraph[]) => !paragraphs.length ? "no paragraphs"
  : paragraphs.length === 1 ? `¶${paragraphs[0].number}` : `¶${paragraphs[0].number}–¶${paragraphs.at(-1)?.number}`;

function findHeading(map: DocumentMap, wanted: string) {
  const query = normal(wanted.replace(/^#+\s*/u, ""));
  const headings = map.targets.filter(({ kind }) => kind === "heading");
  const number = /^(?:section\s+|appendix\s+)?([A-Z]?\d+(?:\.\d+)*|[A-Z])\.?$/iu.exec(query)?.[1];
  const title = query.replace(/^[A-Z]?\d+(?:\.\d+)*\.?\s+/iu, "");
  return headings.find((heading) => number && heading.number.toLowerCase() === number.toLowerCase())
    ?? headings.find((heading) => normal(heading.title) === title)
    ?? headings.find((heading) => normal(heading.title).includes(title));
}

export function outline(editor: Editor) {
  const map = documentMap(editor);
  const lines: string[] = [map.paragraphs.length ? `The manuscript has ${map.paragraphs.length} paragraphs (¶1–¶${map.paragraphs.length}).`
    : "The manuscript has no text yet."];
  const headings = map.targets.filter(({ kind }) => kind === "heading");
  if (headings.length) {
    lines.push("Sections:");
    for (const heading of headings) {
      const range = sectionAround(editor, heading.pos + 1);
      const inside = map.paragraphs.filter(({ from }) => from >= range.from && from < range.to);
      // An appendix's sections go by their label, "Appendix B", as cross-references to them read.
      const name = heading.appendix && heading.level === 1 ? heading.label : heading.number;
      lines.push(`${"  ".repeat(Math.max(0, heading.level - 1))}- ${name} ${heading.title} (${span(inside)})`);
    }
    const example = headings.find(({ appendix }) => appendix);
    lines.push(`To refer to a section, use its label in a cross-reference: [[Section ${headings.find(({ appendix }) => !appendix)?.number ?? "1"}]]${example ? `, [[${example.label}]]` : ""}.`);
  } else {
    lines.push("There are no section headings.");
  }
  for (const kind of ["figure", "table"] as const) {
    const items = map.blocks.filter((block): block is Extract<Block, { kind: "table" | "figure" }> => block.kind === kind);
    if (!items.length) continue;
    lines.push(kind === "figure" ? "Figures:" : "Tables:");
    for (const item of items) {
      const before = paragraphBefore(map, item.pos);
      const size = kind === "table" ? (() => {
        const { rows } = tableRows(map, item.node, item.pos);
        return `, ${rows.length} rows × ${Math.max(0, ...rows.map((row) => row.length))} columns`;
      })() : "";
      lines.push(`- ${tableLabel(item)} (${before ? `after ¶${before.number}` : "at the start"}${size}): ${clip(caption(item), 400) || "no caption"}`);
    }
  }
  const equations = map.targets.filter(({ kind }) => kind === "equation");
  if (equations.length) {
    lines.push("Equations:");
    for (const equation of equations) {
      const paragraph = map.paragraphs.find(({ from, to }) => equation.pos >= from && equation.pos < to);
      lines.push(`- ${equation.label}${paragraph ? ` (¶${paragraph.number})` : ""}`);
    }
  }
  const appendix = map.blocks.find((block) => block.kind === "appendix");
  if (appendix) {
    const before = paragraphBefore(map, appendix.pos);
    lines.push(`The appendix ${quoted(appendix.title)} starts ${before ? `after ¶${before.number}` : "at the start"}.`);
  }
  return lines.join("\n");
}

export function metadata(editor: Editor, details: {
  title: string; abstract: string; authors: string; language: string; citationStyle: CitationStyle; references: Reference[];
}) {
  const map = documentMap(editor);
  let names: string[] = [];
  try {
    names = parseAuthors(details.authors).map(({ name }) => name);
  } catch {
    // Unreadable author data: leave the names out.
  }
  const body = map.paragraphs.filter(({ text }) => !text.startsWith("#"));
  const figures = map.blocks.filter(({ kind }) => kind === "figure").length;
  const tables = map.blocks.filter(({ kind }) => kind === "table").length;
  return [
    `Title: ${details.title.trim() || "(untitled)"}`,
    `Abstract: ${details.abstract.trim() || "(none)"}`,
    `Authors, in order: ${names.length ? names.join("; ") : "(none listed)"}`,
    `Language: ${details.language}`,
    `Citation style: ${details.citationStyle}`,
    `Words: ${body.reduce((total, { text }) => total + words(text), 0)} in the text, ${words(details.abstract)} in the abstract, ${words(details.title)} in the title.`,
    `Paragraphs: ${map.paragraphs.length}. Sections: ${map.targets.filter(({ kind }) => kind === "heading").length}. Figures: ${figures}. Tables: ${tables}. References in the library: ${details.references.length}.`,
    "Fields you can propose changes to, by id (propose_edit and insert_text take it as field):",
    ...manuscriptFields.map(({ id, description, kind }) => `- ${id}: ${description}${kind === "plain" ? " (plain text)" : " (the default)"}`),
  ].join("\n");
}

export function readSection(editor: Editor, section: string) {
  const map = documentMap(editor);
  if (!section.trim()) return { what: "the manuscript", text: renderRange(map, 0, editor.state.doc.content.size) };
  const heading = findHeading(map, section);
  if (!heading) return null;
  const range = sectionAround(editor, heading.pos + 1);
  return { what: `${heading.number} ${heading.title}`, text: renderRange(map, range.from, range.to) };
}

export function readParagraphs(editor: Editor, from: unknown, to: unknown) {
  const map = documentMap(editor);
  const total = map.paragraphs.length;
  if (!total) return "The manuscript has no paragraphs.";
  const a = Math.trunc(Number(from)) || 1;
  const b = Math.trunc(Number(to)) || a;
  const first = Math.max(1, Math.min(a, b));
  const wanted = Math.max(a, b);
  if (first > total) return `There is no ¶${first}: the manuscript has ${total} paragraphs.`;
  const last = Math.min(total, wanted, first + maxParagraphsRead - 1);
  const shown = renderRange(map, map.paragraphs[first - 1].from, map.paragraphs[last - 1].to);
  const more = last < wanted && last < total ? `\n(Stopped at ¶${last}: read at most ${maxParagraphsRead} at once.)` : "";
  return `¶${first}–¶${last} of ${total}, as they are now:\n${shown}${more}`;
}

/** The heading a paragraph is under, such as "2.1 Sampling". */
function sectionOf(map: DocumentMap, position: number) {
  let found: Target | undefined;
  for (const heading of map.targets) {
    if (heading.kind !== "heading") continue;
    if (heading.pos > position) break;
    found = heading;
  }
  return found ? `${found.number} ${found.title}` : "before the first heading";
}

export function searchText(editor: Editor, query: string, options: { caseSensitive: boolean; wholeWords: boolean }) {
  const wanted = query.trim();
  if (!wanted) return "Give the words to find.";
  const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&").replace(/\s+/gu, "\\s+");
  const pattern = new RegExp(options.wholeWords ? `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])` : escaped, options.caseSensitive ? "gu" : "giu");
  const map = documentMap(editor);
  const places: string[] = [];
  let total = 0;
  const look = (text: string, where: string) => {
    for (const match of text.matchAll(pattern)) {
      total++;
      if (places.length >= maxSearchMatches) continue;
      const start = match.index ?? 0;
      const before = text.slice(Math.max(0, start - 70), start);
      const after = text.slice(start + match[0].length, start + match[0].length + 70);
      places.push(`- ${where}: …${before}[${match[0]}]${after}…`);
    }
  };
  for (const block of map.blocks) {
    if (block.kind === "paragraph") look(block.paragraph.text, `¶${block.paragraph.number} (in ${sectionOf(map, block.paragraph.from)})`);
    else if (block.kind === "table") {
      const { rows } = tableRows(map, block.node, block.pos);
      rows.forEach((row, r) => {
        row.forEach((cell, c) => { look(cell, `${tableLabel(block)}, row ${r + 1}, column ${c + 1}`); });
      });
      look(caption(block), `${tableLabel(block)}'s caption`);
    } else if (block.kind === "figure") {
      look(caption(block), `${tableLabel(block)}'s caption`);
    }
  }
  if (!total) return `${quoted(wanted)} does not appear in the text, tables or captions.`;
  return [`${quoted(wanted)} appears ${total === 1 ? "once" : `${total} times`}${total > places.length ? `; the first ${places.length}` : ""}:`, ...places].join("\n");
}

function findBlock(map: DocumentMap, kind: "table" | "figure", wanted: string) {
  const items = map.blocks.filter((block): block is Extract<Block, { kind: "table" | "figure" }> => block.kind === kind);
  const query = normal(wanted);
  const number = /([A-Z]?\d+)\s*$/iu.exec(query)?.[1]?.toLowerCase();
  return items.find((item) => item.target && (normal(item.target.label) === query || item.target.number.toLowerCase() === number || item.target.id === wanted.trim()));
}

export function getTable(editor: Editor, wanted: string) {
  const map = documentMap(editor);
  const table = findBlock(map, "table", wanted);
  if (!table) {
    const labels = map.blocks.flatMap((block) => block.kind === "table" ? [tableLabel(block)] : []);
    return `There is no ${quoted(wanted)}. ${labels.length ? `The tables: ${labels.join(", ")}.` : "The manuscript has no tables."}`;
  }
  const before = paragraphBefore(map, table.pos);
  return `${before ? `After ¶${before.number}, in ${sectionOf(map, table.pos)}` : "At the start"}:\n${renderBlock(map, table, 200)}\nTo change a cell, propose an edit quoting its text.`;
}

/** Most pixels on a figure's long side: what vision models use without scaling down again. */
const maxImageSide = 1568;

/** Loads a figure and scales it down to a JPEG small enough to send, or null when it cannot be loaded. */
async function figureImage(asset: string): Promise<ToolImage | null> {
  const response = await fetch(`/api/figures?path=${encodeURIComponent(asset)}`);
  if (!response.ok) return null;
  const url = URL.createObjectURL(await response.blob());
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const width = image.naturalWidth || 1200;
    const height = image.naturalHeight || 900;
    for (const [side, quality] of [[maxImageSide, 0.85], [1200, 0.75], [800, 0.7]] as const) {
      const scale = Math.min(1, side / Math.max(width, height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext("2d");
      if (!context) return null;
      // Transparent figures read as drawn on white paper.
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/jpeg", quality).split(",")[1] ?? "";
      if (data && data.length <= maxImageCharacters) return { mediaType: "image/jpeg", data };
    }
    return null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function viewFigure(editor: Editor, wanted: string): Promise<{ label: string; content: string; images?: ToolImage[] }> {
  const map = documentMap(editor);
  const figure = findBlock(map, "figure", wanted);
  if (!figure) {
    const labels = map.blocks.flatMap((block) => block.kind === "figure" ? [tableLabel(block)] : []);
    return { label: "", content: `There is no ${quoted(wanted)}. ${labels.length ? `The figures: ${labels.join(", ")}.` : "The manuscript has no figures."}` };
  }
  const data = figure.node.attrs.data as { asset: string; alt: string; caption: string; width?: number };
  const before = paragraphBefore(map, figure.pos);
  const details = [
    `${tableLabel(figure)}, ${before ? `after ¶${before.number}, in ${sectionOf(map, figure.pos)}` : "at the start"}.`,
    `Caption: ${data.caption.trim() || "(none)"}`,
    `Alt text: ${data.alt.trim() || "(none)"}`,
    `Width: ${data.width ? `${data.width}% of the text column` : "the full text column"}.`,
  ];
  const image = await figureImage(data.asset);
  if (!image) return { label: tableLabel(figure), content: [...details, "Its image could not be loaded, so only its caption and alt text are available."].join("\n") };
  return { label: tableLabel(figure), content: [...details, "The image follows."].join("\n"), images: [image] };
}

/** "Silva, Costa & Reis" or "Silva et al." */
function authorsOf(reference: Reference) {
  const people = (reference.author as { family?: string; given?: string; literal?: string }[] | undefined) ?? [];
  const names = people.map((person) => person.family ?? person.literal ?? person.given ?? "").filter(Boolean);
  if (!names.length) return "no authors";
  return names.length > 3 ? `${names[0]} et al.` : names.join(", ");
}

const yearOf = (reference: Reference) => (reference.issued as { "date-parts"?: unknown[][] } | undefined)?.["date-parts"]?.[0]?.[0] ?? "n.d.";

/** An abstract the library has with the reference, without markup some sources leave in it. */
function storedAbstract(reference: Reference) {
  return typeof reference.abstract === "string" ? reference.abstract.replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ").trim() : "";
}

/** The abstracts of references, by id: the library's own, or looked up in PubMed or by DOI. */
export async function readAbstracts(library: Reference[], found: Map<string, Reference>, ids: unknown, signal: AbortSignal) {
  const wanted = [...new Set((Array.isArray(ids) ? ids : [ids]).filter((id) => typeof id === "string").map((id) => id.trim().replace(/^\[?@?|\]$/gu, "")))]
    .filter(Boolean).slice(0, maxAbstractsRead);
  const read = await Promise.all(wanted.map(async (id) => {
    const pubmed = /^pmid:\s*([1-9]\d{0,11})$/iu.exec(id)?.[1];
    // A paper search_pubmed found needn't be in the library.
    const reference = library.find((entry) => entry.id === id) ?? found.get(id)
      ?? (pubmed ? { id, type: "article-journal", title: "A paper in PubMed", PMID: pubmed } : undefined);
    if (!reference) return `[${id}] There is no reference with this id. Take ids from get_references or search_pubmed.`;
    const heading = `[${id}] ${authorsOf(reference)} (${yearOf(reference)}). ${String(reference.title ?? "(untitled)")}`;
    const stored = storedAbstract(reference);
    if (stored) return `${heading}\nAbstract, from the library: ${stored}`;
    const pmid = storedPmid(reference);
    const doi = storedDoi(reference);
    if (!pmid && !doi) return `${heading}\nNo abstract: the library has none, and no PMID or DOI to look it up by.`;
    try {
      const response = await fetch(`/api/references/abstract?${new URLSearchParams({ ...(pmid && { pmid }), ...(doi && { doi }) })}`, { signal });
      const answer = await response.json() as { abstract?: string | null; source?: string; error?: string };
      if (!response.ok) return `${heading}\nNo abstract: ${answer.error ?? "it could not be looked up."}`;
      return answer.abstract ? `${heading}\nAbstract, from ${answer.source}: ${answer.abstract}` : `${heading}\nNo abstract was found for it in PubMed or by its DOI.`;
    } catch (error) {
      if (signal.aborted) throw error;
      return `${heading}\nNo abstract: it could not be looked up.`;
    }
  }));
  return { count: wanted.length, text: read.join("\n\n") || "Give the ids of the references whose abstracts you want, as get_references gives them." };
}

/** Papers in PubMed for a search, or for one PMID. */
export async function pubmedReferences(query: string, signal: AbortSignal): Promise<Reference[] | { problem: string }> {
  try {
    const response = await fetch(`/api/references/pubmed?${new URLSearchParams({ q: query })}`, { signal });
    const answer = await response.json() as { references?: Reference[]; error?: string };
    return response.ok && answer.references ? answer.references : { problem: answer.error ?? "PubMed could not be searched." };
  } catch (error) {
    if (signal.aborted) throw error;
    return { problem: "PubMed could not be reached." };
  }
}

/** What a PubMed search found, as the model reads it. */
export function describePapers(papers: Reference[], library: Reference[], query: string) {
  if (!papers.length) return `PubMed has no papers for ${quoted(query)}. Try fewer or other words.`;
  return [`${papers.length} papers in PubMed for ${quoted(query)}, the most relevant first:`, ...papers.map((paper) => {
    const known = duplicateReference(library, paper);
    return `- [${paper.id}] ${authorsOf(paper)} (${yearOf(paper)}). ${String(paper.title ?? "(untitled)")}${paper["container-title"] ? ` In: ${String(paper["container-title"])}.` : ""}${known ? ` Already in the library as [${known.id}].` : ""}`;
  })].join("\n");
}

export type SharedNote = { note: ReferenceNote; reference: Reference; inLibrary: boolean };

/** A note's text for the model, with citations by id and cross-references by their labels in the manuscript. */
function noteAsText(document: JSONContent, targets: Target[]) {
  const label = (id: unknown) => targets.find((target) => target.id === id)?.label ?? "a place no longer in the manuscript";
  const inline = (node: JSONContent): string => {
    if (node.type === "text") return node.text ?? "";
    if (node.type === "citation") return `[${((node.attrs?.items ?? []) as { referenceId: string }[]).map(({ referenceId }) => `@${referenceId}`).join("; ")}]`;
    if (node.type === "crossReference") return label(node.attrs?.targetId);
    if (node.type === "inlineMath") return `$${node.attrs?.latex ?? ""}$`;
    if (node.type === "footnote") return ` (footnote: ${(node.content ?? []).map(inline).join("")})`;
    if (node.type === "hardBreak") return "\n";
    return (node.content ?? []).map(inline).join("");
  };
  const block = (node: JSONContent): string => {
    const children = node.content ?? [];
    switch (node.type) {
      case "heading": return `${"#".repeat(Number(node.attrs?.level) || 1)} ${children.map(inline).join("")}`;
      case "equation": return `$$${children.map(inline).join("")}$$`;
      case "figure": return `[Figure: ${node.attrs?.data?.caption || "no caption"}]`;
      case "table": return [`[Table: ${node.attrs?.caption || "no caption"}]`, ...children.map(block)].join("\n");
      case "tableRow": return `| ${children.map((cell) => (cell.content ?? []).map(block).join(" ")).join(" | ")} |`;
      case "listItem": return `- ${children.map(block).join("\n  ")}`;
      case "paragraph": case "codeBlock": return children.map(inline).join("");
      default: return children.map(block).filter(Boolean).join("\n");
    }
  };
  return block(document).trim();
}

/** The author's reference notes, all or those that match, for when the author lets the model read them. */
export function readNotes(editor: Editor, shared: SharedNote[], query: string) {
  if (!shared.length) return "The author has no reference notes.";
  const found = searchNotes(indexNotes(shared), query);
  const byId = new Map(shared.map((entry) => [entry.note.id, entry]));
  const listed = found ? found.ids.flatMap((id) => byId.get(id) ?? [])
    : [...shared].sort((a, b) => b.note.updatedAt.localeCompare(a.note.updatedAt));
  const targets = getTargets(editor);
  return [found ? `${listed.length} of the ${shared.length} notes match ${quoted(query.trim())}, best match first:` : `The author's ${shared.length} notes, the most recently edited first:`,
    ...listed.map(({ note, reference, inLibrary }) => `[${reference.id}] ${authorsOf(reference)} (${yearOf(reference)}). ${String(reference.title ?? "(untitled)")}${inLibrary ? "" : " (no longer in the library)"}\nNote, edited ${note.updatedAt.slice(0, 10)}: ${noteAsText(note.document, targets) || "(empty)"}`)].join("\n\n");
}

/** The library's references that match, best first: as the author searches the notes, or by how one reads when cited. */
function findReferences(library: Reference[], query: string, citedAs: Map<string, string>) {
  const wanted = normal(query);
  const labelled = library.filter(({ id }) => normal(citedAs.get(id) ?? "") === wanted);
  if (labelled.length) return labelled;
  const identifier = pastedIdentifier(query);
  if (identifier) return searchReferences(library, identifier);
  const text = (value: unknown) => typeof value === "string" ? value : "";
  const found = rankedSearch(buildIndex(library.map((reference) => {
    const { title, authors, year } = referenceInfo(reference);
    const counts = countWords(`${title} ${authors}`, 2);
    // An abstract is long and only partly about the topic: its words count less.
    countWords(storedAbstract(reference), 0.5, counts);
    return [countWords([year, reference.id, text(reference["container-title"]), text(reference.publisher)].join(" "), 1, counts)];
  })), query);
  if (!found) return [];
  return [...found.scores].sort(([a, scoreA], [b, scoreB]) => scoreB - scoreA || a - b).map(([position]) => library[position]);
}

export function references(editor: Editor, library: Reference[], query: string, first?: unknown) {
  const labels = citationTexts(editor);
  const cited = new Map<string, number>();
  const citedAs = new Map<string, string>();
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== "citation") return;
    const items = (node.attrs.items as { referenceId: string }[]) ?? [];
    for (const { referenceId } of items) {
      cited.set(referenceId, (cited.get(referenceId) ?? 0) + 1);
      const label = labels.get(pos);
      // A citation of this reference alone shows best how it reads; a group will do until one is found.
      if (label && (!citedAs.has(referenceId) || items.length === 1)) citedAs.set(referenceId, label);
    }
  });
  const known = new Set(library.map(({ id }) => id));
  const missing = [...cited.keys()].filter((id) => !known.has(id));
  const wanted = normal(query);
  const describe = (reference: Reference) => {
    const fields = [`[${reference.id}] ${authorsOf(reference)} (${yearOf(reference)}). ${String(reference.title ?? "(untitled)")}`];
    if (reference["container-title"]) fields.push(`In: ${String(reference["container-title"])}`);
    if (reference.DOI) fields.push(`DOI: ${String(reference.DOI)}`);
    const count = cited.get(reference.id) ?? 0;
    fields.push(count ? `Cited ${count === 1 ? "once" : `${count} times`}, as ${citedAs.get(reference.id) ?? "a citation"}` : "Never cited");
    return `- ${fields.join(". ")}.`;
  };
  const matching = wanted ? findReferences(library, query, citedAs) : library;
  if (!library.length) return `The reference library is empty.${missing.length ? ` The text cites keys that are not in it: ${missing.join(", ")}.` : ""}`;
  const start = Math.max(1, Math.min(matching.length || 1, Math.floor(Number(first) || 1)));
  const shown = matching.slice(start - 1, start - 1 + maxReferencesListed);
  const part = matching.length > shown.length ? `; numbers ${start} to ${start + shown.length - 1}` : "";
  const lines = [wanted
    ? `${matching.length} of the ${library.length} references match ${quoted(query.trim())}, best match first${part}:`
    : `The library has ${library.length} references${part}:`, ...shown.map(describe)];
  if (!wanted) {
    const uncited = library.filter(({ id }) => !cited.has(id));
    lines.push(uncited.length ? `Never cited: ${uncited.map(({ id }) => id).join(", ")}.` : "Every reference is cited at least once.");
  }
  if (missing.length) lines.push(`The text cites keys that are not in the library: ${missing.join(", ")}.`);
  return lines.join("\n");
}

export function listComments(editor: Editor, threads: CommentThread[], includeResolved: boolean) {
  const segments = readableSegments(editor);
  const shown = threads.filter((thread) => includeResolved || !thread.resolved);
  if (!shown.length) return includeResolved ? "There are no comment threads." : "There are no open comment threads.";
  return shown.map((thread) => {
    const anchor = anchorRange(editor, thread.id);
    const passage = anchor ? readableText(segments, anchor.from, anchor.to).slice(0, 5000) : null;
    return [
      `Thread [${thread.id}]${thread.resolved ? " (resolved)" : ""} on ${quoted(thread.quote)}${passage === null ? " (that text has since been deleted)" : passage !== thread.quote ? `, which now reads ${quoted(passage)}` : ""}:`,
      ...thread.comments.slice(-50).map(({ author, body, ai }) => `- ${ai ? `${author} (an AI reviewer)` : author}: ${body}`),
    ].join("\n");
  }).join("\n\n");
}

/** Where a numbered paragraph is now, to place a quote there first. */
export function paragraphRange(editor: Editor, number: unknown) {
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1) return null;
  const paragraph = documentMap(editor).paragraphs[number - 1];
  return paragraph ? { from: paragraph.from, to: paragraph.to } : null;
}
