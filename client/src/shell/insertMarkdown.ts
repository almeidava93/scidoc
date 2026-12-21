import type { JSONContent } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import { htmlTableEnd, parseHtmlTable } from "./htmlTable.ts";

/**
 * Text the AI chat adds, written in Markdown, turned into manuscript blocks:
 * - headings (#, ## and ###; any number the model gives them is dropped, since SciDoc numbers sections),
 *   paragraphs, bullet and numbered lists (nested by indentation), quotes, code blocks and rules;
 * - tables as pipe tables, with a "Table: caption" line just before or after; or, for merged cells, as an HTML
 *   <table> (only its rows, cells, spans, caption and basic formatting are read: see htmlTable.ts);
 * - equations between $$ lines, and inline maths between single dollars;
 * - bold, italic, strikethrough, code, superscript (^x^), subscript (~x~) and links;
 * - citations as [@id] or [@id, p. 4; @other], using reference ids from the library;
 * - cross-references as [[Figure 1]] or [[Section 2.1]], by the label the outline gives;
 * - footnotes as ^[the note].
 * Anything that can't be built (a reference or label that doesn't exist) is reported, so the model can fix it.
 */

export type InsertContext = {
  /** Reference ids in the library. */
  references: Set<string>;
  /** Cross-reference targets by label, lower-cased: "figure 1" → its id. */
  targets: Map<string, string>;
};

export type Insertion = { blocks: JSONContent[]; problems: string[]; labels: Record<string, string> };

type Mark = { type: string; attrs?: Record<string, unknown> };

const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/u;
const heading = /^\s*(#{1,6})\s+(.*)$/u;
const rule = /^\s*([-*_])(?:\s*\1){2,}\s*$/u;
const listMarker = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/u;
const caption = /^\s*Table:\s*(.+)$/iu;
const delimiter = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/u;
const indentOf = (line: string) => /^\s*/u.exec(line)?.[0].replace(/\t/gu, "    ").length ?? 0;

function cells(line: string) {
  const parts = line.trim().replace(/^\|/u, "").replace(/(?<!\\)\|$/u, "").split(/(?<!\\)\|/u);
  return parts.map((cell) => cell.trim().replaceAll("\\|", "|"));
}

const startsTable = (lines: string[], index: number) =>
  lines[index].includes("|") && index + 1 < lines.length && delimiter.test(lines[index + 1]) && lines[index + 1].includes("-")
  && cells(lines[index]).length === cells(lines[index + 1]).length;

/**
 * Inline Markdown as text nodes with marks, and citation, cross-reference, maths and footnote nodes. Citations and
 * cross-references that don't exist are added to `problems`; `labels` gets each cross-reference's label by target.
 */
function inlineParser(context: InsertContext, problems: Set<string>, labels: Record<string, string>) {
  return function inline(text: string, marks: Mark[] = [], inFootnote = false): JSONContent[] {
    const nodes: JSONContent[] = [];
    let plain = "";
    const flush = () => {
      if (plain) nodes.push({ type: "text", text: plain, ...(marks.length && { marks }) });
      plain = "";
    };
    const wrapped = (start: number, open: string, close: string, mark: Mark) => {
      if (!text.startsWith(open, start)) return null;
      const end = text.indexOf(close, start + open.length);
      if (end <= start + open.length || /\s/u.test(text[start + open.length])) return null;
      return { end: end + close.length, nodes: inline(text.slice(start + open.length, end), [...marks, mark], inFootnote) };
    };
    for (let at = 0; at < text.length;) {
      const rest = text.slice(at);
      if (rest[0] === "\\" && rest.length > 1 && /[\\`*_{}[\]()#+\-.!|~^$@>]/u.test(rest[1])) { plain += rest[1]; at += 2; continue; }
      const code = /^`([^`]+)`/u.exec(rest);
      if (code) {
        flush();
        nodes.push({ type: "text", text: code[1], marks: [...marks.filter(({ type }) => type === "link"), { type: "code" }] });
        at += code[0].length;
        continue;
      }
      const math = /^\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/u.exec(rest);
      if (math) { flush(); nodes.push({ type: "inlineMath", attrs: { latex: math[1] } }); at += math[0].length; continue; }
      const citation = /^\[(@[^\]]+)\]/u.exec(rest);
      if (citation) {
        const items = citation[1].split(";").map((part) => {
          const found = /^\s*@([^\s,;]+)\s*(?:,\s*(.+?))?\s*$/u.exec(part);
          return found ? { referenceId: found[1], ...(found[2] && { locator: found[2] }) } : null;
        });
        if (items.every(Boolean)) {
          const missing = items.filter((item) => item && !context.references.has(item.referenceId)).map((item) => `@${item?.referenceId}`);
          if (missing.length) problems.add(`These citation keys are not in the reference library: ${missing.join(", ")}. Use the ids get_references gives.`);
          flush();
          nodes.push({ type: "citation", attrs: { items } });
          at += citation[0].length;
          continue;
        }
      }
      const reference = /^\[\[([^\]]+)\]\]/u.exec(rest);
      if (reference) {
        const id = context.targets.get(reference[1].trim().toLowerCase());
        if (!id) problems.add(`There is nothing labelled “${reference[1].trim()}” to refer to. Use a label from the outline, such as [[Table 1]].`);
        else {
          labels[id] = reference[1].trim();
          flush();
          nodes.push({ type: "crossReference", attrs: { targetId: id } });
        }
        at += reference[0].length;
        continue;
      }
      if (!inFootnote && rest.startsWith("^[")) {
        let depth = 0;
        let end = -1;
        for (let index = 1; index < rest.length; index++) {
          if (rest[index] === "[") depth++;
          else if (rest[index] === "]" && --depth === 0) { end = index; break; }
        }
        if (end > 2) {
          flush();
          const content = inline(rest.slice(2, end), [], true);
          nodes.push({ type: "footnote", ...(content.length && { content }) });
          at += end + 1;
          continue;
        }
      }
      const link = /^\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/u.exec(rest);
      if (link) {
        flush();
        nodes.push(...inline(link[1], [...marks, { type: "link", attrs: { href: link[2] } }], inFootnote));
        at += link[0].length;
        continue;
      }
      const wordBefore = at > 0 && /[\p{L}\p{N}]/u.test(text[at - 1]);
      const span = wrapped(at, "**", "**", { type: "bold" }) ?? wrapped(at, "__", "__", { type: "bold" })
        ?? wrapped(at, "~~", "~~", { type: "strike" })
        ?? wrapped(at, "*", "*", { type: "italic" }) ?? (wordBefore ? null : wrapped(at, "_", "_", { type: "italic" }))
        ?? wrapped(at, "^", "^", { type: "superscript" }) ?? wrapped(at, "~", "~", { type: "subscript" });
      if (span) { flush(); nodes.push(...span.nodes); at = span.end; continue; }
      plain += rest[0];
      at++;
    }
    flush();
    return nodes;
  };
}

/**
 * Inline Markdown, for a change to existing text: formatting, citations, cross-references, maths and footnotes,
 * without blocks. `marked` says whether it holds any of these, rather than plain text only.
 */
export function markdownInline(text: string, context: InsertContext) {
  const problems = new Set<string>();
  const labels: Record<string, string> = {};
  const content = inlineParser(context, problems, labels)(text);
  const marked = content.some((node) => node.type !== "text" || node.marks?.length);
  return { content, problems: [...problems], labels, marked };
}

export function markdownInsertion(markdown: string, context: InsertContext): Insertion {
  const problems = new Set<string>();
  const labels: Record<string, string> = {};

  const inline = inlineParser(context, problems, labels);

  const paragraph = (text: string): JSONContent => {
    const content = inline(text.replace(/\s+/gu, " ").trim());
    return { type: "paragraph", ...(content.length && { content }) };
  };

  function table(rows: string[], tableCaption: string): JSONContent {
    const header = cells(rows[0]);
    const body = rows.slice(2).map(cells);
    const row = (values: string[], kind: string): JSONContent => ({ type: "tableRow",
      content: header.map((_, column) => ({ type: kind, content: [paragraph(values[column] ?? "")] })) });
    return { type: "table", attrs: { caption: tableCaption.trim() }, content: [row(header, "tableHeader"), ...body.map((values) => row(values, "tableCell"))] };
  }

  function list(lines: string[], start: number): { node: JSONContent; end: number } {
    const first = listMarker.exec(lines[start]) as RegExpExecArray;
    const base = indentOf(first[1]);
    const ordered = /\d/u.test(first[2]);
    const items: JSONContent[] = [];
    let index = start;
    while (index < lines.length) {
      const marker = listMarker.exec(lines[index]);
      if (!marker || indentOf(marker[1]) !== base || /\d/u.test(marker[2]) !== ordered) break;
      const contentIndent = base + marker[2].length + 1;
      const content = [marker[3]];
      index++;
      while (index < lines.length) {
        const line = lines[index];
        if (!line.trim()) {
          // A blank line ends the item unless the next line belongs to it, indented.
          if (index + 1 < lines.length && lines[index + 1].trim() && indentOf(lines[index + 1]) >= contentIndent) { content.push(""); index++; continue; }
          break;
        }
        const nested = listMarker.exec(line);
        if (nested && indentOf(nested[1]) <= base) break;
        if (!nested && indentOf(line) < contentIndent && (heading.test(line) || fence.test(line) || /^\s*>/u.test(line))) break;
        content.push(line.slice(Math.min(indentOf(line), contentIndent)));
        index++;
      }
      const inner = blocks(content);
      if (inner[0]?.type !== "paragraph") inner.unshift({ type: "paragraph" });
      items.push({ type: "listItem", content: inner });
      if (index < lines.length && !lines[index].trim()) {
        const next = lines.slice(index).findIndex((line) => line.trim());
        const following = next >= 0 ? listMarker.exec(lines[index + next]) : null;
        if (following && indentOf(following[1]) === base && /\d/u.test(following[2]) === ordered) index += next;
      }
    }
    const number = Number.parseInt(first[2], 10);
    return { node: ordered ? { type: "orderedList", attrs: { start: Number.isFinite(number) ? number : 1 }, content: items }
      : { type: "bulletList", content: items }, end: index };
  }

  function blocks(lines: string[]): JSONContent[] {
    const nodes: JSONContent[] = [];
    let pendingCaption = "";
    for (let index = 0; index < lines.length;) {
      const line = lines[index];
      if (!line.trim()) { index++; continue; }
      const opening = fence.exec(line);
      if (opening) {
        const body: string[] = [];
        index++;
        while (index < lines.length && !new RegExp(`^\\s*${opening[1]}\\s*$`, "u").test(lines[index])) body.push(lines[index++]);
        index++;
        nodes.push({ type: "codeBlock", ...(opening[2] && { attrs: { language: opening[2] } }), ...(body.length && { content: [{ type: "text", text: body.join("\n") }] }) });
        continue;
      }
      if (line.trim().startsWith("$$")) {
        const single = /^\s*\$\$(.+)\$\$\s*$/u.exec(line);
        let latex: string;
        if (single) { latex = single[1]; index++; } else {
          const body = [line.trim().slice(2)];
          index++;
          while (index < lines.length && !lines[index].includes("$$")) body.push(lines[index++]);
          if (index < lines.length) body.push(lines[index++].replace(/\$\$\s*$/u, ""));
          latex = body.join("\n");
        }
        latex = latex.trim();
        if (latex) nodes.push({ type: "equation", content: [{ type: "text", text: latex }] });
        continue;
      }
      const title = heading.exec(line);
      if (title) {
        const text = title[2].replace(/^(?:\d+(?:\.\d+)*|[A-Z](?:\.\d+)+)\.?\s+/u, "").replace(/\s+#+\s*$/u, "").trim();
        const content = inline(text);
        if (content.length) nodes.push({ type: "heading", attrs: { level: Math.min(3, title[1].length) }, content });
        index++;
        continue;
      }
      const tableCaption = caption.exec(line);
      const next = index + 1 < lines.length && lines[index + 1].trim() ? index + 1 : index + 2;
      if (tableCaption && next < lines.length && (startsTable(lines, next) || htmlTableEnd(lines, next) >= 0)) {
        pendingCaption = tableCaption[1];
        index++;
        continue;
      }
      if (startsTable(lines, index)) {
        const start = index;
        index += 2;
        while (index < lines.length && lines[index].trim() && lines[index].includes("|")) index++;
        const rows = lines.slice(start, index);
        let found = pendingCaption;
        pendingCaption = "";
        // A caption line right after the table, as Pandoc writes it.
        const after = index < lines.length && !lines[index].trim() ? index + 1 : index;
        const trailing = after < lines.length ? caption.exec(lines[after]) : null;
        if (!found && trailing) { found = trailing[1]; index = after + 1; }
        nodes.push(table(rows, found));
        continue;
      }
      const htmlEnd = htmlTableEnd(lines, index);
      if (htmlEnd >= 0) {
        const parsed = parseHtmlTable(lines.slice(index, htmlEnd).join("\n"));
        index = htmlEnd;
        if (!parsed) continue;
        let found = parsed.caption || pendingCaption;
        pendingCaption = "";
        const after = index < lines.length && !lines[index].trim() ? index + 1 : index;
        const trailing = after < lines.length ? caption.exec(lines[after]) : null;
        if (!found && trailing) { found = trailing[1]; index = after + 1; }
        const cellParagraphs = (markdown: string) => {
          const parts = markdown.split(/\n\s*\n/u).filter((part) => part.trim()).map(paragraph);
          return parts.length ? parts : [{ type: "paragraph" }];
        };
        nodes.push({ type: "table", attrs: { caption: found.trim() }, content: parsed.rows.map((row) => ({ type: "tableRow",
          content: row.map((cell) => ({ type: cell.header ? "tableHeader" : "tableCell",
            attrs: { colspan: cell.colspan, rowspan: cell.rowspan }, content: cellParagraphs(cell.markdown) })) })) });
        continue;
      }
      if (rule.test(line)) { nodes.push({ type: "horizontalRule" }); index++; continue; }
      if (/^\s*>/u.test(line)) {
        const quoted: string[] = [];
        while (index < lines.length && /^\s*>/u.test(lines[index])) quoted.push(lines[index++].replace(/^\s*>\s?/u, ""));
        const inner = blocks(quoted);
        if (inner.length) nodes.push({ type: "blockquote", content: inner });
        continue;
      }
      if (listMarker.test(line)) {
        const { node, end } = list(lines, index);
        nodes.push(node);
        index = end;
        continue;
      }
      const text: string[] = [];
      while (index < lines.length && lines[index].trim() && !fence.test(lines[index]) && !heading.test(lines[index])
        && !lines[index].trim().startsWith("$$") && !rule.test(lines[index]) && !/^\s*>/u.test(lines[index])
        && !listMarker.test(lines[index]) && !(text.length && startsTable(lines, index)) && !caption.test(lines[index])
        && htmlTableEnd(lines, index) < 0) text.push(lines[index++]);
      if (!text.length) { text.push(lines[index++]); }
      nodes.push(paragraph(text.join(" ")));
    }
    return nodes;
  }

  const built = blocks(markdown.replace(/\r\n?/gu, "\n").split("\n"))
    .filter((node) => node.type !== "paragraph" || node.content?.length);
  return { blocks: built, problems: [...problems], labels };
}

/** The blocks as manuscript nodes, checked against the schema; null with the reason when they don't fit it. */
export function insertionNodes(schema: Schema, blocks: JSONContent[]) {
  try {
    const nodes = blocks.map((block) => schema.nodeFromJSON(block));
    for (const node of nodes) node.check();
    return nodes;
  } catch {
    return null;
  }
}

/** A short count of what is added, such as "1 heading, 2 paragraphs and 1 table". */
export function describeInsertion(blocks: JSONContent[]) {
  const names: Record<string, [string, string]> = {
    heading: ["heading", "headings"], paragraph: ["paragraph", "paragraphs"], table: ["table", "tables"],
    bulletList: ["list", "lists"], orderedList: ["list", "lists"], blockquote: ["quote", "quotes"],
    codeBlock: ["code block", "code blocks"], equation: ["equation", "equations"], horizontalRule: ["rule", "rules"],
  };
  const counts = new Map<string, number>();
  for (const { type } of blocks) {
    const [one] = names[type ?? ""] ?? ["block"];
    counts.set(one, (counts.get(one) ?? 0) + 1);
  }
  const parts = [...counts].map(([one, count]) => {
    const many = Object.values(names).find(([name]) => name === one)?.[1] ?? `${one}s`;
    return `${count} ${count === 1 ? one : many}`;
  });
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0] ?? "nothing";
}
