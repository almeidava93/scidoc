import { isDeepStrictEqual } from "node:util";
import type { Node } from "@tiptap/pm/model";
import {
  type Author, type CitationItem, manuscriptDocument, type ManuscriptSnapshot, type Reference,
} from "../shared/manuscript.ts";
import { collectTargets } from "../shared/structure.ts";

/** A run of text in a changed paragraph: unchanged, or only on one side. */
export type Piece = { text: string; change?: "added" | "removed" };

/**
 * One row of a section's diff. Paragraphs match when they are identical; a removed paragraph that resembles
 * the added one beside it becomes a "changed" row with word highlights. A paragraph removed in one place and
 * added unchanged in another is marked as moved on both sides.
 */
export type DiffRow =
  | { kind: "same"; text: string; heading?: boolean }
  | { kind: "added" | "removed"; text: string; heading?: boolean; moved?: boolean }
  | { kind: "changed"; before: Piece[]; after: Piece[]; heading?: boolean; note?: string };

export type SectionStatus = "unchanged" | "added" | "removed" | "moved" | "edited" | "moved and edited";

export type SectionDiff = {
  key: string;
  status: SectionStatus;
  level: number;
  before: { title: string; number: string } | null;
  after: { title: string; number: string } | null;
  rows: DiffRow[];
};

export type FieldDiff = { field: string; before: Piece[]; after: Piece[] };
export type ListDiff = { added: string[]; removed: string[]; edited: { label: string; fields: FieldDiff[] }[] };

type Block = { key: string; text: string; heading: boolean };
type Section = { title: string; number: string; level: number; blocks: Block[] };

// ---------------------------------------------------------------------------------------------------------
// Sequence diff

type Op<T> = { op: "same" | "added" | "removed"; item: T };

/**
 * Longest-common-subsequence diff of two lists. The shared start and end are trimmed first, so typical edits
 * stay small; past `limit` cells the middle is reported as removed and added whole rather than spending time.
 */
function diffSequence<T>(before: T[], after: T[], equal: (a: T, b: T) => boolean, limit = 4_000_000): Op<T>[] {
  let start = 0;
  while (start < before.length && start < after.length && equal(before[start], after[start])) start++;
  let end = 0;
  while (end < before.length - start && end < after.length - start
    && equal(before[before.length - 1 - end], after[after.length - 1 - end])) end++;
  const a = before.slice(start, before.length - end);
  const b = after.slice(start, after.length - end);
  const head = before.slice(0, start).map((item) => ({ op: "same" as const, item }));
  const tail = before.slice(before.length - end).map((item) => ({ op: "same" as const, item }));
  if (a.length * b.length > limit) {
    return [...head, ...a.map((item) => ({ op: "removed" as const, item })),
      ...b.map((item) => ({ op: "added" as const, item })), ...tail];
  }
  // lengths[i][j]: LCS length of a[i..] and b[j..], kept as one flat array.
  const width = b.length + 1;
  const lengths = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i * width + j] = equal(a[i], b[j])
        ? lengths[(i + 1) * width + j + 1] + 1
        : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
    }
  }
  const middle: Op<T>[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && equal(a[i], b[j])) {
      middle.push({ op: "same", item: a[i] });
      i++;
      j++;
    } else if (i < a.length && (j === b.length || lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])) {
      // On a tie, removals come first, so each run reads "old, then new".
      middle.push({ op: "removed", item: a[i++] });
    } else {
      middle.push({ op: "added", item: b[j++] });
    }
  }
  return [...head, ...middle, ...tail];
}

const tokenPattern = /\s+|[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]/gu;

function tokens(text: string) {
  return text.match(tokenPattern) ?? [];
}

function joinPieces(pieces: Piece[]) {
  const merged: Piece[] = [];
  for (const piece of pieces) {
    const last = merged.at(-1);
    if (last && last.change === piece.change) last.text += piece.text;
    else merged.push({ ...piece });
  }
  return merged;
}

/** Word-level diff of two texts, as the pieces of each side. */
export function diffWords(before: string, after: string) {
  const ops = diffSequence(tokens(before), tokens(after), (a, b) => a === b);
  // A space between two changed words reads better as part of the change than as a gap in it.
  for (let index = 1; index < ops.length - 1; index++) {
    const op = ops[index];
    if (op.op === "same" && /^\s+$/u.test(op.item) && ops[index - 1].op !== "same" && ops[index + 1].op !== "same") {
      ops.splice(index, 1, { op: "removed", item: op.item }, { op: "added", item: op.item });
      index++;
    }
  }
  return {
    before: joinPieces(ops.filter(({ op }) => op !== "added").map(({ op, item }) =>
      op === "removed" ? { text: item, change: "removed" } : { text: item })),
    after: joinPieces(ops.filter(({ op }) => op !== "removed").map(({ op, item }) =>
      op === "added" ? { text: item, change: "added" } : { text: item })),
  };
}

/** Share of the words two texts have in common, from 0 to 1. */
function similarity(before: string, after: string) {
  const a = tokens(before).filter((token) => token.trim());
  const b = tokens(after).filter((token) => token.trim());
  if (!a.length && !b.length) return 1;
  const common = diffSequence(a, b, (x, y) => x === y, 250_000).filter(({ op }) => op === "same").length;
  return (2 * common) / (a.length + b.length);
}

// ---------------------------------------------------------------------------------------------------------
// Turning a manuscript into sections of comparable blocks

/** A short label for a reference, such as "Smith 2020", for showing citations in the text. */
export function referenceLabel(reference: Reference | undefined, id: string) {
  if (!reference) return id;
  const authors = reference.author as { family?: string; literal?: string }[] | undefined;
  const author = authors?.[0]?.family ?? authors?.[0]?.literal;
  const year = (reference.issued as { "date-parts"?: unknown[][] } | undefined)?.["date-parts"]?.[0]?.[0];
  const label = [author, year].filter(Boolean).join(" ");
  return label || (typeof reference.title === "string" ? reference.title : id);
}

/** JSON with object keys sorted, so a block reads the same whatever order its attributes were saved in. */
function fingerprint(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(fingerprint).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${fingerprint((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function blockText(block: Node, references: Map<string, Reference>): string {
  const inline = (node: Node): string => {
    switch (node.type.name) {
      case "citation": return `[${(node.attrs.items as CitationItem[]).map(({ referenceId, locator }) =>
        [referenceLabel(references.get(referenceId), referenceId), locator].filter(Boolean).join(", ")).join("; ")}]`;
      case "crossReference": return `[Link to ${node.attrs.targetId ?? "nothing"}]`;
      case "inlineMath": return `$${node.attrs.latex}$`;
      case "footnote": return `[Footnote: ${node.textBetween(0, node.content.size, " ", inline)}]`;
      case "hardBreak": return "\n";
      default: return "";
    }
  };
  switch (block.type.name) {
    case "figure": return `[Figure: ${block.attrs.data.caption || block.attrs.data.alt}]`;
    case "appendix": return `[Appendix starts: ${block.attrs.title}]`;
    case "horizontalRule": return "[Horizontal line]";
    case "equation": return `[Equation: ${block.textContent}]`;
    case "table": {
      const rows: string[] = [];
      block.forEach((row) => {
        const cells: string[] = [];
        row.forEach((cell) => { cells.push(cell.textBetween(0, cell.content.size, " ", inline)); });
        rows.push(cells.join(" | "));
      });
      return [`[Table${block.attrs.caption ? `: ${block.attrs.caption}` : ""}]`, ...rows].join("\n");
    }
    case "bulletList": case "orderedList": case "taskList": {
      const items: string[] = [];
      block.forEach((item) => { items.push(`• ${item.textBetween(0, item.content.size, " ", inline)}`); });
      return items.join("\n");
    }
    default: return block.textBetween(0, block.content.size, " ", inline);
  }
}

function sections(snapshot: ManuscriptSnapshot) {
  const doc = manuscriptDocument(snapshot.document);
  const targets = collectTargets(doc);
  const references = new Map(snapshot.references.map((reference) => [reference.id, reference]));
  const result = new Map<string, Section>();
  let section: Section = { title: "Before the first section", number: "", level: 0, blocks: [] };
  let headingIndex = 0;

  doc.forEach((block) => {
    // The JSON is the key, so formatting, figure and link changes count even when the text reads the same.
    const entry = { key: fingerprint(block.toJSON()), text: blockText(block, references), heading: false };
    if (block.type.name === "heading") {
      headingIndex++;
      section = {
        title: block.textContent || "Untitled section",
        number: targets.get(block.attrs.id)?.number ?? "",
        level: block.attrs.level,
        blocks: [{ ...entry, heading: true }],
      };
      const key = `id:${block.attrs.id}`;
      result.set(block.attrs.id && !result.has(key) ? key : `heading:${headingIndex}`, section);
    } else {
      section.blocks.push(entry);
      if (!headingIndex) result.set("preamble", section);
    }
  });
  return result;
}

function blockRows(before: Block[], after: Block[]): DiffRow[] {
  const ops = diffSequence(before, after, (a, b) => a.key === b.key);
  const rows: DiffRow[] = [];
  for (let index = 0; index < ops.length;) {
    if (ops[index].op === "same") {
      const { text, heading } = ops[index++].item;
      rows.push(heading ? { kind: "same", text, heading } : { kind: "same", text });
      continue;
    }
    const removed: Block[] = [];
    const added: Block[] = [];
    while (index < ops.length && ops[index].op !== "same") {
      (ops[index].op === "removed" ? removed : added).push(ops[index].item);
      index++;
    }
    // Pair each removed block with the next added block it resembles; the rest stay whole.
    let next = 0;
    for (const old of removed) {
      let match = -1;
      for (let candidate = next; candidate < added.length; candidate++) {
        if (added[candidate].heading === old.heading && similarity(old.text, added[candidate].text) >= 0.4) {
          match = candidate;
          break;
        }
      }
      if (match < 0) {
        rows.push(old.heading ? { kind: "removed", text: old.text, heading: true } : { kind: "removed", text: old.text });
        continue;
      }
      for (const fresh of added.slice(next, match)) {
        rows.push(fresh.heading ? { kind: "added", text: fresh.text, heading: true } : { kind: "added", text: fresh.text });
      }
      const fresh = added[match];
      next = match + 1;
      const pieces = diffWords(old.text, fresh.text);
      const row: DiffRow = { kind: "changed", ...pieces };
      if (old.heading) row.heading = true;
      if (old.text === fresh.text) row.note = "Formatting or other details changed";
      rows.push(row);
    }
    for (const fresh of added.slice(next)) {
      rows.push(fresh.heading ? { kind: "added", text: fresh.text, heading: true } : { kind: "added", text: fresh.text });
    }
  }
  return rows;
}

/** Puts sections in the newer version's order, with each removed section after the one it followed. */
function sectionOrder(before: Map<string, Section>, after: Map<string, Section>) {
  const order = [...after.keys()];
  let previous: string | null = null;
  for (const key of before.keys()) {
    if (!after.has(key)) {
      order.splice(previous === null ? 0 : order.indexOf(previous) + 1, 0, key);
    }
    previous = key;
  }
  return order;
}

function markMovedParagraphs(diff: SectionDiff[]) {
  const removed = new Map<string, number>();
  const added = new Map<string, number>();
  for (const section of diff) {
    for (const row of section.rows) {
      if (row.kind === "same" || row.kind === "changed" || row.heading || !row.text.trim()) continue;
      if (row.kind === "removed") removed.set(row.text, (removed.get(row.text) ?? 0) + 1);
      if (row.kind === "added") added.set(row.text, (added.get(row.text) ?? 0) + 1);
    }
  }
  for (const section of diff) {
    // A whole section that moved is already marked as moved; its paragraphs only repeat that.
    if (section.status === "added" || section.status === "removed") continue;
    for (const row of section.rows) {
      if ((row.kind === "removed" || row.kind === "added") && !row.heading && removed.has(row.text) && added.has(row.text)) {
        row.moved = true;
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------------------
// Metadata and references

function fieldDiff(field: string, before: string, after: string): FieldDiff[] {
  return before === after ? [] : [{ field, ...diffWords(before, after) }];
}

function authorLine(author: Author) {
  return [
    author.name + (author.degrees ? `, ${author.degrees}` : ""),
    author.affiliations.length ? `(${author.affiliations.join("; ")})` : "",
    author.email ?? "",
    author.orcid ? `ORCID ${author.orcid}` : "",
    author.corresponding ? "corresponding author" : "",
  ].filter(Boolean).join(" · ");
}

function listDiff<T>(before: T[], after: T[], key: (item: T) => string, label: (item: T) => string,
  fields: (a: T, b: T) => FieldDiff[]): ListDiff {
  const old = new Map(before.map((item) => [key(item), item]));
  const fresh = new Map(after.map((item) => [key(item), item]));
  return {
    added: after.filter((item) => !old.has(key(item))).map(label),
    removed: before.filter((item) => !fresh.has(key(item))).map(label),
    edited: after.flatMap((item) => {
      const previous = old.get(key(item));
      if (!previous || isDeepStrictEqual(previous, item)) return [];
      const changes = fields(previous, item);
      return [{ label: label(item), fields: changes.length ? changes : [{ field: "Details", before: [{ text: "Changed" }], after: [{ text: "Changed" }] }] }];
    }),
  };
}

function referenceText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value.map((item) => {
      if (item && typeof item === "object" && ("family" in item || "given" in item || "literal" in item)) {
        const name = item as { family?: string; given?: string; literal?: string };
        return name.literal ?? [name.family, name.given].filter(Boolean).join(", ");
      }
      return referenceText(item);
    }).join("; ");
  }
  if (typeof value === "object" && "date-parts" in value) {
    return ((value as { "date-parts": unknown[][] })["date-parts"][0] ?? []).join("-");
  }
  return JSON.stringify(value);
}

function referenceFields(before: Reference, after: Reference) {
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) => name !== "id");
  return names.flatMap((name) => fieldDiff(name, referenceText(before[name]), referenceText(after[name])));
}

function metadataDiff(before: ManuscriptSnapshot["metadata"], after: ManuscriptSnapshot["metadata"]) {
  const authorOrder = (authors: Author[]) => authors.map((author) => author.name).join("; ");
  const authors = listDiff(before.authors, after.authors, (author) => author.name, (author) => author.name,
    (a, b) => fieldDiff("Details", authorLine(a), authorLine(b)));
  const reordered = authorOrder(before.authors) !== authorOrder(after.authors)
    && !authors.added.length && !authors.removed.length;
  return {
    fields: [
      ...fieldDiff("Title", before.title, after.title),
      ...fieldDiff("Abstract", before.abstract, after.abstract),
      ...fieldDiff("Language", before.language, after.language),
      ...(reordered ? fieldDiff("Author order", authorOrder(before.authors), authorOrder(after.authors)) : []),
    ],
    authors,
  };
}

// ---------------------------------------------------------------------------------------------------------

/** Compares an older manuscript (`before`) with a newer one (`after`), section by section and word by word. */
export function compareManuscripts(before: ManuscriptSnapshot, after: ManuscriptSnapshot) {
  const old = sections(before);
  const fresh = sections(after);
  const diff = sectionOrder(old, fresh).map((key): SectionDiff => {
    const previous = old.get(key);
    const current = fresh.get(key);
    const summary = (section?: Section) => section ? { title: section.title, number: section.number } : null;
    const moved = Boolean(previous && current && previous.number !== current.number);
    const edited = Boolean(previous && current && !isDeepStrictEqual(
      previous.blocks.map((block) => block.key), current.blocks.map((block) => block.key),
    ));
    return {
      key,
      status: !previous ? "added" : !current ? "removed"
        : moved && edited ? "moved and edited" : moved ? "moved" : edited ? "edited" : "unchanged",
      level: (current ?? previous)?.level ?? 0,
      before: summary(previous),
      after: summary(current),
      rows: blockRows(previous?.blocks ?? [], current?.blocks ?? []),
    };
  });
  markMovedParagraphs(diff);
  const beforeStyle = before.citationStyle ?? "apa";
  const afterStyle = after.citationStyle ?? "apa";
  return {
    sections: diff,
    metadata: metadataDiff(before.metadata, after.metadata),
    references: listDiff(before.references, after.references, (reference) => reference.id,
      (reference) => {
        const title = typeof reference.title === "string" ? reference.title : "";
        const label = referenceLabel(reference, reference.id);
        return title && label !== title ? `${label}: ${title}` : label;
      }, referenceFields),
    citationStyle: beforeStyle === afterStyle ? null : { before: beforeStyle, after: afterStyle },
  };
}

export type ManuscriptComparison = ReturnType<typeof compareManuscripts>;
