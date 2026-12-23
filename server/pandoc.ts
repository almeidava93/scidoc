import { createHash } from "node:crypto";
import type { Node as ManuscriptNode } from "@tiptap/pm/model";
import { TableMap } from "@tiptap/pm/tables";
import { type CitationItem, manuscriptDocument, type ManuscriptSnapshot, numberAffiliations, affiliationMarks } from "../shared/manuscript.ts";
import { collectTargets, targetAnchor } from "../shared/structure.ts";
import { columnShares } from "../shared/tables.ts";
import type { DocumentStyle } from "../shared/document-style.ts";
import type { LatexStyleSettings } from "../shared/latex-style.ts";
import { latexStylePreamble, latexStyleVariables } from "./house-style.ts";

type PandocNode = { t: string; c?: unknown };
const node = (t: string, c?: unknown): PandocNode => c === undefined ? { t } : { t, c };
const attr = (id = "") => [id, [], []];
const text = (value: string) => value.split(/(\s+)/u).filter(Boolean)
  .map((part) => /^\s/u.test(part) ? node("Space") : node("Str", part));
const caption = (value: string) => [null, value ? [node("Plain", text(value))] : []];
const mapChildren = <T>(parent: ManuscriptNode, convert: (child: ManuscriptNode) => T) =>
  Array.from({ length: parent.childCount }, (_, index) => convert(parent.child(index)));

const referencesTitle = "References";

function hasHeaderRow(table: ManuscriptNode) {
  const row = table.firstChild;
  return Boolean(row?.childCount) && mapChildren(row as ManuscriptNode, (cell) => cell.type.name === "tableHeader").every(Boolean);
}

/** Each column's share of the text width, as in the editor. */
function columnWidths(table: ManuscriptNode) {
  const shares = columnShares(table);
  const { width } = TableMap.get(table);
  return shares.length === width ? shares : Array.from({ length: width }, () => 1 / width);
}

/** Lets lines break after a slash, as in Country/Region, which TeX otherwise keeps whole. */
function breakAtSlashes(nodes: PandocNode[]): PandocNode[] {
  return nodes.flatMap((each) => {
    if (each.t === "Str" && typeof each.c === "string") return each.c.split(/(?<=\/)(?=[^/])/u).flatMap((part, index) => index ? [{ t: "RawInline", c: ["latex", "\\allowbreak{}"] }, { t: "Str", c: part }] : [{ t: "Str", c: part }]);
    return ["Strong", "Emph", "Underline"].includes(each.t) ? [{ ...each, c: breakAtSlashes(each.c as PandocNode[]) }] : [each];
  });
}

/** The same shares, with each column at least as wide as its longest word when `characters` fit across the table. */
function fittingWidths(table: ManuscriptNode, characters: number) {
  const shares = columnWidths(table);
  const map = TableMap.get(table);
  const least = shares.map((_, column) => {
    let longest = 0;
    for (let row = 0; row < map.height; row++) {
      const position = map.map[row * map.width + column];
      const cell = map.findCell(position);
      if (cell.right - cell.left > 1) continue;
      for (const word of (table.nodeAt(position)?.textBetween(0, table.nodeAt(position)?.content.size ?? 0, " ") ?? "").split(/[\s/-]+/u)) longest = Math.max(longest, word.length);
    }
    // A longer one, such as a web address, would take the other columns' room.
    return Math.min(longest, 20) * 1.15 / characters;
  });
  // Without room for all of them, each column falls short by the same part.
  const needed = least.reduce((sum, each) => sum + each, 0);
  if (needed >= 1) return least.map((each) => each / needed);
  // Widen the columns that are too narrow, and take that from the others, until none is too narrow.
  const fixed = new Set<number>();
  let widths = shares;
  for (;;) {
    const narrow = widths.findIndex((width, column) => !fixed.has(column) && width < least[column]);
    if (narrow < 0) return widths;
    fixed.add(narrow);
    const taken = [...fixed].reduce((sum, column) => sum + least[column], 0);
    const others = shares.reduce((sum, share, column) => fixed.has(column) ? sum : sum + share, 0);
    widths = shares.map((share, column) => fixed.has(column) ? least[column] : share / others * (1 - taken));
  }
}

/** Where the LaTeX bundle prints its bibliography when the manuscript has an appendix. */
export const latexBibliographyMarker = "%% scidoc: bibliography before the appendix";

export function wordAnchor(id: string) {
  const anchor = targetAnchor(id);
  return anchor.length <= 40 && /^[A-Za-z][A-Za-z0-9_-]*$/u.test(anchor)
    ? anchor : `scidoc-target-${createHash("sha256").update(id).digest("hex").slice(0, 24)}`;
}

/** Text colour, font size, and highlight of a run of text, as one Word character style. */
export type RunLook = { color?: string; size?: number; highlight?: string };

/** The Word character style name for a look, such as "SciDoc c62828 14pt hl-fff176". */
export function runStyleName(look: RunLook) {
  return ["SciDoc", look.color?.slice(1), look.size && `${look.size}pt`, look.highlight && `hl-${look.highlight.slice(1)}`]
    .filter(Boolean).join(" ");
}

const raw = (latex: string) => node("RawInline", ["latex", latex]);
const hex = (color: string) => color.slice(1).toUpperCase();

/**
 * Wraps text in its colour, size, and highlight. LaTeX gets commands (highlight innermost, since
 * soul's \hl only takes plain text and simple font commands); Word gets one character style per look.
 */
function styleRun(content: PandocNode[], look: RunLook, format: "latex" | "docx", styles: Map<string, RunLook>) {
  if (!look.color && !look.size && !look.highlight) return content;
  if (format === "docx") {
    const name = runStyleName(look);
    styles.set(name, look);
    return [node("Span", [["", [], [["custom-style", name]]], content])];
  }
  let wrapped = content;
  if (look.highlight) wrapped = [raw(`{\\sethlcolor{scidoc-${hex(look.highlight)}}\\hl{`), ...wrapped, raw("}}")];
  if (look.color) wrapped = [raw(`\\textcolor[HTML]{${hex(look.color)}}{`), ...wrapped, raw("}")];
  if (look.size) wrapped = [raw(`{\\fontsize{${look.size}pt}{${(look.size * 1.2).toFixed(1)}pt}\\selectfont{}`), ...wrapped, raw("}")];
  return wrapped;
}

export function toPandoc(snapshot: ManuscriptSnapshot, version: number[], numberCaptions: boolean,
  citationKey: (referenceId: string) => string = (referenceId) => referenceId, format: "latex" | "docx" = numberCaptions ? "docx" : "latex",
  /** The document style, for LaTeX when the profile has no template of its own. */
  style?: DocumentStyle,
  /** Pandoc's citeproc renders the references; otherwise BibLaTeX or natbib print them from references.bib. */
  citeproc = true,
  /** A journal's own LaTeX style, which numbers and sets everything itself. */
  journal?: LatexStyleSettings) {
  const document = manuscriptDocument(snapshot.document);
  /** Word character styles used by coloured, resized, or highlighted text. */
  const runStyles = new Map<string, RunLook>();
  const highlights = new Set<string>();
  const targets = collectTargets(document);
  const referenceIds = new Set(snapshot.references.map(({ id }) => id));
  const assets = new Map<string, string>();
  const rawBlock = (latex: string) => node("RawBlock", ["latex", latex]);
  // LaTeX tables SciDoc draws itself still need the packages Pandoc loads for its own tables.
  let tablesInLatex: boolean = false;

  function inlines(parent: ManuscriptNode) {
    return mapChildren(parent, inline).flat();
  }

  function inline(child: ManuscriptNode): PandocNode[] {
    if (child.type.name === "citation") {
      const items: CitationItem[] = child.attrs.items;
      return [node("Cite", [items.map(({ referenceId, label, locator }) => {
        if (!referenceIds.has(referenceId)) throw new Error(`Add the missing citation "${referenceId}" or remove it before exporting.`);
        const locatorName = label === "page" || !label ? (/\d.*[-–].*\d/u.test(locator ?? "") ? "pp." : "p.") : label;
        return {
          citationId: citationKey(referenceId), citationMode: node("NormalCitation"), citationPrefix: [],
          citationSuffix: locator ? [node("Str", ","), node("Space"), ...text(`${locatorName} ${locator}`)] : [],
          citationNoteNum: 0, citationHash: 0,
        };
      }), text(items.map(({ referenceId }) => `@${citationKey(referenceId)}`).join("; "))])];
    }
    if (child.type.name === "crossReference") {
      const target = targets.get(child.attrs.targetId);
      if (!target) throw new Error(`Restore the cross-reference target "${child.attrs.targetId}" or remove the link before exporting.`);
      // The style numbers sections, figures, tables, and equations its own way, such as Section II.
      if (journal) return [raw(`\\hyperref[${targetAnchor(target.id)}]{${target.label.slice(0, -target.number.length - 1)}~\\ref*{${targetAnchor(target.id)}}}`)];
      return [node("Link", [attr(), text(target.label), [`#${numberCaptions ? wordAnchor(target.id) : targetAnchor(target.id)}`, ""]])];
    }
    if (child.type.name === "hardBreak") return [node("LineBreak")];
    if (child.type.name === "inlineMath") return [node("Math", [node("InlineMath"), child.attrs.latex])];
    if (child.type.name === "footnote") return [node("Note", [node("Para", inlines(child))])];
    if (!child.isText) throw new Error(`Unsupported inline content: ${child.type.name}.`);

    const code = child.marks.some((mark) => mark.type.name === "code");
    const look: RunLook = {};
    for (const mark of child.marks) {
      if (mark.type.name === "textColor") look.color = mark.attrs.color;
      else if (mark.type.name === "fontSize") look.size = mark.attrs.size;
      else if (mark.type.name === "highlight") look.highlight = mark.attrs.color;
    }
    if (look.highlight) highlights.add(look.highlight);
    let content = styleRun(code ? [node("Code", [attr(), child.text])] : text(child.text ?? ""), look, format, runStyles);
    for (const mark of child.marks) {
      switch (mark.type.name) {
        case "bold": content = [node("Strong", content)]; break;
        case "italic": content = [node("Emph", content)]; break;
        case "strike": content = [node("Strikeout", content)]; break;
        case "underline": content = [node("Underline", content)]; break;
        case "superscript": content = [node("Superscript", content)]; break;
        case "subscript": content = [node("Subscript", content)]; break;
        case "link": content = [node("Link", [attr(), content, [mark.attrs.href, mark.attrs.title ?? ""]])]; break;
      }
    }
    return content;
  }

  function table(child: ManuscriptNode, id: string, label?: string) {
    if (format === "latex") {
      const latex = latexTable(child, id);
      if (latex) return latex;
    }
    const rows = mapChildren(child, (row) => mapChildren(row, (cell) => [
      attr(), node("AlignDefault"), cell.attrs.rowspan, cell.attrs.colspan, mapChildren(cell, block),
    ]));
    const header = hasHeaderRow(child) ? rows.shift() : undefined;
    const title = [label, child.attrs.caption].filter(Boolean).join(label && child.attrs.caption ? ". " : "");
    return node("Table", [
      attr(id), caption(title),
      // Widths make the table span the text, like the editor's, instead of shrinking to its content.
      columnWidths(child).map((width) => [node("AlignDefault"), node("ColWidth", width)]),
      [attr(), header ? [[attr(), header]] : []],
      [[attr(), 0, [], rows.map((row) => [attr(), row])]],
      [attr(), []],
    ]);
  }

  /**
   * A LaTeX table drawn as in the editor and in Word: full text width, a rule around every cell, and a
   * bold header row repeated on each page. Pandoc's own LaTeX tables have no vertical rules or bold
   * header. Cells keep Pandoc's rendering of their text, so citations, maths and styled text still work.
   * Cells holding lists or other blocks fall back to Pandoc's table.
   */
  function latexTable(child: ManuscriptNode, anchor: string) {
    const map = TableMap.get(child);
    const cells: ManuscriptNode[] = [];
    child.descendants((node) => {
      if (node.type.spec.tableRole === "cell" || node.type.spec.tableRole === "header_cell") cells.push(node);
      return node.type.name === "table" || node.type.name === "tableRow";
    });
    if (cells.some((cell) => mapChildren(cell, (paragraph) => paragraph.type.name !== "paragraph").some(Boolean))) return null;
    tablesInLatex = true;

    const large = /\b1([12])pt\b/u.exec(`${journal?.options} ${journal?.classOptions}`)?.[1];
    const widths = journal ? fittingWidths(child, journal.twoColumn ? 45 : large === "2" ? 50 : large ? 60 : 72) : columnWidths(child);
    const free = `\\linewidth - ${2 * map.width}\\tabcolsep - ${map.width + 1}\\arrayrulewidth`;
    // A column, or merged columns, as a ragged-right paragraph column of their share of the text width.
    const columnSpec = (first: number, span: number) => {
      const share = widths.slice(first, first + span).reduce((sum, width) => sum + width, 0).toFixed(4);
      const joins = span > 1 ? ` + ${2 * (span - 1)}\\tabcolsep + ${span - 1}\\arrayrulewidth` : "";
      return `>{\\raggedright\\arraybackslash}p{(${free}) * \\real{${share}}${joins}}`;
    };
    const header = hasHeaderRow(child) ? 1 : 0;

    function row(index: number) {
      const content: PandocNode[] = [];
      for (let column = 0; column < map.width;) {
        const offset = map.map[index * map.width + column];
        const cell = child.nodeAt(offset);
        const rect = map.findCell(offset);
        const span = rect.right - rect.left;
        if (column > 0) content.push(raw(" & "));
        let body: PandocNode[] = [];
        // A cell merged down from an earlier row leaves this row's place empty.
        if (cell && rect.top === index) {
          body = mapChildren(cell, (paragraph) => inlines(paragraph)).flatMap((part, at) => at ? [raw("\\newline "), ...part] : part);
          if (journal) body = breakAtSlashes(body);
          if (cell.type.name === "tableHeader" || index < header) body = [raw("\\bfseries "), ...body];
          if (rect.bottom - rect.top > 1) body = [raw(`\\multirow{${rect.bottom - rect.top}}{=}{`), ...body, raw("}")];
        }
        if (span > 1) {
          content.push(raw(journal ? `\\multicolumn{${span}}{${columnSpec(column, span)}}{` : `\\multicolumn{${span}}{${column === 0 ? "|" : ""}${columnSpec(column, span)}|}{`), ...body, raw("}"));
        } else content.push(...body);
        column += span;
      }
      // Rule below the row, broken where a merged cell carries on into the next row.
      const open = Array.from({ length: map.width }, (_, column) => map.findCell(map.map[index * map.width + column]).bottom > index + 1);
      let rule = "\\hline";
      if (open.some(Boolean)) {
        const ranges: string[] = [];
        for (let column = 0; column < map.width; column++) {
          if (open[column]) continue;
          let end = column;
          while (end + 1 < map.width && !open[end + 1]) end++;
          ranges.push(`\\cline{${column + 1}-${end + 1}}`);
          column = end;
        }
        rule = ranges.join("");
      }
      // A document style shades header rows; a journal's template may not load what that needs.
      const shade = index < header ? [raw("\\ifdefined\\scidoctableheader\\scidoctableheader\\fi ")] : [];
      return [...shade, ...content, raw(` \\tabularnewline${journal ? "" : ` ${rule}`}\n`)];
    }

    if (journal) return journalTable(child, anchor, header, widths, row);
    const headerRows = Array.from({ length: header }, (_, index) => row(index)).flat();
    const bodyRows = Array.from({ length: map.height - header }, (_, index) => row(index + header)).flat();
    const spec = `|${widths.map((_, column) => columnSpec(column, 1)).join("|")}|`;
    return node("Plain", [
      raw(`\\setlength{\\LTcapwidth}{\\linewidth}\n\\begin{longtable}{${spec}}\n\\caption{`),
      ...text(String(child.attrs.caption ?? "")),
      raw(`}${anchor ? `\\label{${anchor}}` : ""}\\tabularnewline\n\\hline\n`),
      ...headerRows,
      raw("\\endfirsthead\n\\hline\n"),
      ...headerRows,
      raw("\\endhead\n"),
      ...bodyRows,
      raw("\\end{longtable}"),
    ]);
  }

  /** A table as conference styles expect: a float with their caption, and rules only above, below, and under the header. */
  function journalTable(child: ManuscriptNode, anchor: string, header: number, shares: number[], row: (index: number) => PandocNode[]) {
    const { width, height } = TableMap.get(child);
    const free = `\\linewidth - ${2 * width}\\tabcolsep`;
    const spec = shares.map((share) => `>{\\raggedright\\arraybackslash}p{(${free}) * \\real{${share.toFixed(4)}}}`).join("");
    const rows = (first: number, last: number) => Array.from({ length: last - first }, (_, index) => row(first + index)).flat();
    const title = [...text(String(child.attrs.caption ?? "")), raw(`}${anchor ? `\\label{${anchor}}` : ""}`)];
    // About how many lines each row takes when `characters` fit across the table, for tables that no page can hold.
    const lines = (characters: number) => {
      const map = TableMap.get(child);
      return Array.from({ length: height }, (_, index) => Math.max(1, ...Array.from({ length: width }, (_, column) => {
        const position = map.map[index * width + column];
        const cell = map.findCell(position);
        const found = child.nodeAt(position);
        if (!found || cell.top !== index || cell.left !== column || cell.bottom - cell.top > 1) return 1;
        const share = shares.slice(cell.left, cell.right).reduce((sum, each) => sum + each, 0);
        return mapChildren(found, (part) => Math.max(1, Math.ceil(part.textContent.length * 1.15 / (characters * share)))).reduce((sum, each) => sum + each, 0);
      })));
    };
    const total = (counts: number[]) => counts.reduce((sum, each) => sum + each, 0);
    const pageLines = 38;
    if (journal?.twoColumn && total(lines(45)) > pageLines / 2) {
      // Too tall for a column, so it spans both. One too tall for the page continues in another float: rows never get lost.
      const counts = lines(100);
      const parts: number[][] = [];
      let left = 0;
      for (let index = header; index < height; index++) {
        if (!parts.length || counts[index] > left) { parts.push([]); left = pageLines - total(counts.slice(0, header)); }
        parts[parts.length - 1].push(index);
        left -= counts[index];
      }
      return node("Plain", parts.flatMap((part, index) => [
        raw(`${index ? "\n\\addtocounter{table}{-1}\n" : ""}\\begin{table*}[tp]\n\\caption{`), ...(index ? [raw("(continued)}")] : title), raw(`\n\\centering\n\\begin{tabular}{${spec}}\n\\toprule\n`),
        ...rows(0, header), ...(header ? [raw("\\midrule\n")] : []), ...part.flatMap((each) => row(each)), raw("\\bottomrule\n\\end{tabular}\n\\end{table*}"),
      ]));
    }
    // Only a longtable continues on the next page, and it needs a single column.
    if (!journal?.twoColumn && total(lines(85)) > pageLines) return node("Plain", [
      raw(`\\setlength{\\LTcapwidth}{\\linewidth}\n\\begin{longtable}{${spec}}\n\\caption{`), ...title, raw("\\tabularnewline\n\\toprule\n"), ...rows(0, header), raw(`${header ? "\\midrule\n" : ""}\\endfirsthead\n\\toprule\n`),
      ...rows(0, header), raw(`${header ? "\\midrule\n" : ""}\\endhead\n\\bottomrule\n\\endlastfoot\n`), ...rows(header, height), raw("\\end{longtable}"),
    ]);
    return node("Plain", [
      raw("\\begin{table}[htbp]\n\\caption{"), ...title, raw(`\n\\centering\n\\begin{tabular}{${spec}}\n\\toprule\n`),
      ...rows(0, header), ...(header ? [raw("\\midrule\n")] : []), ...rows(header, height), raw("\\bottomrule\n\\end{tabular}\n\\end{table}"),
    ]);
  }

  function block(child: ManuscriptNode): PandocNode {
    const { id } = child.attrs;
    const target = targets.get(id);
    const anchor = id ? (numberCaptions ? wordAnchor(id) : targetAnchor(id)) : "";
    const label = numberCaptions ? target?.label : undefined;
    switch (child.type.name) {
      case "paragraph": return node("Para", inlines(child));
      case "heading": return node("Header", [
        child.attrs.level, attr(anchor),
        [...(target && !journal ? text(`${target.number} `) : []), ...inlines(child)],
      ]);
      case "blockquote": return node("BlockQuote", mapChildren(child, block));
      case "bulletList": return node("BulletList", mapChildren(child, (item) => mapChildren(item, block)));
      case "orderedList": return node("OrderedList", [
        [child.attrs.start, node("Decimal"), node("Period")], mapChildren(child, (item) => mapChildren(item, block)),
      ]);
      case "horizontalRule": return node("HorizontalRule");
      case "codeBlock": return node("CodeBlock", [["", child.attrs.language ? [child.attrs.language] : [], []], child.textContent]);
      case "equation": if (journal && target) return appendixCounter(child, target,
        rawBlock(`\\begin{equation}\\label{${anchor}}\n${child.textContent.trim()}\n\\end{equation}`));
        return node("Div", [attr(anchor), [
        ...(target ? [node("Para", text(target.label))] : []),
        node("Para", [node("Math", [node("DisplayMath"), child.textContent])]),
      ]]);
      case "figure": return appendixCounter(child, target, figure(child, anchor, label));
      case "table": return appendixCounter(child, target, table(child, anchor, label));
      default: throw new Error(`Unsupported manuscript content: ${child.type.name}.`);
    }
  }

  /**
   * LaTeX numbers figures and tables itself, so each one in the appendix sets its counter to match SciDoc's
   * number, such as A2. \theH… keeps hyperref's link targets apart from the body's Figure 2.
   */
  function appendixCounter(child: ManuscriptNode, target: ReturnType<typeof targets.get>, content: PandocNode) {
    if (format !== "latex" || !target?.appendix) return content;
    const counter = child.type.name;
    const letter = /^[A-Z]+/u.exec(target.number)?.[0] ?? "A";
    const count = Number(target.number.slice(letter.length));
    return node("Div", [attr(), [rawBlock([
      `\\setcounter{${counter}}{${count - 1}}`,
      `\\renewcommand{\\the${counter}}{${letter}\\arabic{${counter}}}`,
      `\\def\\theH${counter}{appendix.${letter}.\\arabic{${counter}}}`,
    ].join("")), content]]);
  }

  function figure(child: ManuscriptNode, anchor: string, label?: string) {
    const { asset, alt, caption: title, width } = child.attrs.data;
    const extension = /\.(png|jpe?g)$/iu.exec(asset)?.[0].toLowerCase();
    if (!extension) throw new Error(`Use a PNG or JPEG for figure "${asset}".`);
    const path = assets.get(asset) ?? `figures/image-${assets.size + 1}${extension}`;
    assets.set(asset, path);
    return node("Figure", [attr(anchor), caption([label, title || alt].filter(Boolean).join(". ")),
      [node("Plain", [node("Image", [["", [], width ? [["width", `${width}%`]] : []], text(alt), [path, ""]])])],
    ]);
  }

  /** The references, then the appendix on a new page under its own unnumbered heading. */
  function appendixStart(child: ManuscriptNode): PandocNode[] {
    const cites = citesAnything();
    // IEEE's class titles each section "Appendix A" itself, after \appendices. Its \appendix is for one without a title.
    const ieee = journal?.frontMatter === "ieee" && mapChildren(document, (each) => each.type.name === "heading" && each.attrs.level === 1).slice(mapChildren(document, (each) => each).indexOf(child)).some(Boolean);
    const plainTitle = /^append(?:ix|ices)$/iu.test(String(child.attrs.title).trim());
    return [
      // Citeproc fills the refs div but titles only a bibliography at the end, so this one gets its heading here.
      // The LaTeX bundle moves \printbibliography or \bibliography, which carry their own title, to the marker.
      ...(citeproc && cites ? [node("Header", [1, ["scidoc-references", ["unnumbered"], []], text(referencesTitle)])] : []),
      citeproc ? node("Div", [["refs", [], []], []]) : rawBlock(latexBibliographyMarker),
      format === "docx" ? node("RawBlock", ["openxml", '<w:p><w:r><w:br w:type="page" /></w:r></w:p>']) : rawBlock("\\clearpage"),
      ...(ieee && plainTitle ? [] : [node("Header", [1, ["scidoc-appendix", ["unnumbered"], []], text(child.attrs.title)])]),
      ...(journal ? [rawBlock(ieee ? "\\appendices" : "\\appendix")] : []),
    ];
  }

  function citesAnything() {
    let cites = false;
    document.descendants((node) => { cites ||= node.type.name === "citation"; return !cites; });
    return cites;
  }

  /** The title, authors, and abstract in the commands the style defines. The style decides what to show, such as hiding authors for review. */
  function journalFrontMatter(kind: LatexStyleSettings["frontMatter"]): PandocNode[] {
    const line = (...content: PandocNode[]) => node("Plain", content);
    const joined = (parts: PandocNode[][], separator: string) => parts.flatMap((part, index) => index ? [raw(separator), ...part] : part);
    const titleLine = line(raw("\\title{"), ...text(title || "Untitled"), raw("}"));
    const abstractLines = abstractBlocks.length ? [rawBlock("\\begin{abstract}"), ...abstractBlocks, rawBlock("\\end{abstract}")] : [];
    const places = [...affiliations];
    const numbers = (author: (typeof authors)[number]) => affiliationMarks(author, affiliations);
    if (kind === "elsevier") return [
      rawBlock("\\begin{frontmatter}"), titleLine,
      ...authors.flatMap((author) => [line(raw(`\\author${numbers(author) ? `[${numbers(author)}]` : ""}{`), ...nameOf(author), raw(`${author.corresponding ? "\\corref{cor}" : ""}}`)),
        ...(author.email && (author.corresponding || !corresponding.length) ? [line(raw("\\ead{"), ...text(author.email), raw("}"))] : [])]),
      ...(corresponding.length ? [rawBlock("\\cortext[cor]{Corresponding author}")] : []),
      ...places.map(([name, number]) => line(raw(`\\address[${number}]{`), ...text(name), raw("}"))),
      ...abstractLines, rawBlock("\\end{frontmatter}\n\\suppressfloats[t]"),
    ];
    let byline: PandocNode[];
    if (kind === "springer") {
      byline = [line(raw("\\author{"), ...joined(authors.map((author) => [...nameOf(author), ...(numbers(author) ? [raw(`\\inst{${numbers(author)}}`)] : [])]), " \\and "), raw("}")),
        line(raw("\\institute{"), ...joined(places.map(([name]) => text(name)), " \\and "), raw("}"))];
    } else if (kind === "ieee") {
      const marks = (author: (typeof authors)[number]) => numbers(author).split(",").filter(Boolean).map((number) => `\\IEEEauthorrefmark{${number}}`).join("");
      // The names and places sit in boxes as wide as the page's text, so that long lists wrap.
      byline = [line(raw("\\author{\\IEEEauthorblockN{\\parbox{\\linewidth}{\\centering "), ...joined(authors.map((author) => [raw("\\mbox{"), ...nameOf(author), ...(places.length > 1 ? [raw(marks(author))] : []), raw("}")]), ", "), raw("}}"),
        ...(places.length || corresponding.length ? [raw("\\IEEEauthorblockA{\\parbox{\\linewidth}{\\centering "), ...joined([...places.map(([name, number]) => [...(places.length > 1 ? [raw(`\\IEEEauthorrefmark{${number}}`)] : []), ...text(name)]),
          ...corresponding.filter(({ email }) => email).map(({ email }) => text(email ?? ""))], "\\\\"), raw("}}")] : []), raw("}"))];
    } else {
      const many = places.length > 1 || corresponding.length > 0;
      // Styles set the authors in a table, which doesn't wrap. A box as wide as the text does.
      byline = [line(raw("\\author{\\parbox[t]{\\linewidth}{\\centering "), ...joined([
        joined(authors.map((author) => [raw("\\mbox{"), ...nameOf(author), ...(many && marksOf(author) ? [raw(`\\textsuperscript{${marksOf(author)}}`)] : []), raw("}")]), "\\quad "),
        ...places.map(([name, number]) => [raw(`\\normalfont${many ? `\\textsuperscript{${number}}` : " "}`), ...text(name)]),
        ...corresponding.filter(({ email }) => email).map(({ email }) => [raw("\\normalfont\\textsuperscript{*}\\texttt{"), ...text(email ?? ""), raw("}")]),
      ], "\\\\\n"), raw("}}"))];
    }
    // A figure may float to the top of a later page, but not above the title.
    return [titleLine, ...(authors.length ? byline : []), rawBlock("\\date{}\n\\maketitle\n\\suppressfloats[t]"), ...abstractLines];
  }

  const blocks = mapChildren(document, (child) => child.type.name === "appendix" ? appendixStart(child) : [block(child)]).flat();
  const { title, authors, abstract } = snapshot.metadata;
  const affiliations = numberAffiliations(authors);
  const marksOf = (author: (typeof authors)[number]) =>
    affiliationMarks(author, affiliations) + (author.corresponding ? "*" : "");
  const nameOf = (author: (typeof authors)[number]) => text(author.degrees ? `${author.name}, ${author.degrees}` : author.name);
  const corresponding = authors.filter((author) => author.corresponding);
  const abstractBlocks = abstract ? abstract.split(/\n\s*\n/u).map((part) => node("Para", text(part))) : [];
  const correspondence = corresponding.flatMap((author, index) => [
    ...(index ? [node("Str", ";"), node("Space")] : []),
    ...text(author.name),
    ...(author.email ? [node("Space"), node("Str", "("), node("Link", [attr(), text(author.email), [`mailto:${author.email}`, ""]]), node("Str", ")")] : []),
  ]);
  const orcids = authors.filter((author) => author.orcid).flatMap((author, index) => [
    ...(index ? [node("Str", ";"), node("Space")] : []),
    ...text(author.name), node("Str", ":"), node("Space"),
    node("Link", [attr(), text(`https://orcid.org/${author.orcid}`), [`https://orcid.org/${author.orcid}`, ""]]),
  ]);
  const styled = (style: string, content: PandocNode[]) => node("Div", [["", [], [["custom-style", style]]], content]);

  // Word has no title-page fields beyond title and author, so affiliations, correspondence, and the
  // abstract follow the author line as styled paragraphs, in the order journals ask for.
  const frontMatter = format === "docx" ? [
    ...(affiliations.size ? [styled("Affiliation", [...affiliations].map(([name, number]) =>
      node("Para", [node("Superscript", [node("Str", String(number))]), node("Space"), ...text(name)])))] : []),
    ...(correspondence.length ? [styled("Author Note", [node("Para", [node("Superscript", [node("Str", "*")]), ...text("Correspondence:"), node("Space"), ...correspondence])])] : []),
    ...(orcids.length ? [styled("Author Note", [node("Para", [...text("ORCID iDs:"), node("Space"), ...orcids])])] : []),
    ...(abstractBlocks.length ? [styled("Abstract Title", [node("Para", text("Abstract"))]), styled("Abstract", abstractBlocks)] : []),
  ] : [];
  const authorLine = authors.flatMap((author, index) => {
    const marks = marksOf(author);
    return [...(index ? [node("Str", ","), node("Space")] : []), ...nameOf(author), ...(marks ? [node("Superscript", [node("Str", marks)])] : [])];
  });
  // A document style sets its own journal-style title block at the start of the document.
  const latexStyle = format === "latex" && !journal ? style : undefined;
  const titleBlock = latexStyle ? [
    ...(title ? [node("Plain", [raw("\\scidoctitle{"), ...text(title), raw("}")])] : []),
    ...(authors.length ? [rawBlock("\\begin{scidocauthors}"), node("Plain", authors.flatMap((author, index) => {
      const marks = marksOf(author);
      return [
        ...(index ? [node("Str", ","), node("Space")] : []), ...nameOf(author),
        ...(marks ? [raw(`\\textsuperscript{${marks}}`)] : []),
        ...(author.orcid ? [raw(`\\,\\scidocorcid{${author.orcid}}`)] : []),
      ];
    })), rawBlock("\\end{scidocauthors}")] : []),
    ...(affiliations.size || correspondence.length ? [
      rawBlock("\\begin{scidocaffiliations}"),
      ...[...affiliations].map(([name, number]) => node("Para", [raw(`\\textsuperscript{${number}}`), ...text(name)])),
      ...(correspondence.length ? [node("Para", [raw("\\textsuperscript{*}"), ...text("Correspondence:"), node("Space"), ...correspondence])] : []),
      rawBlock("\\end{scidocaffiliations}"),
    ] : []),
    ...(abstractBlocks.length ? [rawBlock("\\begin{scidocabstract}"), ...abstractBlocks, rawBlock("\\end{scidocabstract}")] : []),
  ] : [];
  const journalFront = journal ? journalFrontMatter(journal.frontMatter) : [];
  const metaString = (value: string) => node("MetaString", value);
  const styleVariables = latexStyle ? Object.fromEntries(Object.entries(latexStyleVariables(latexStyle)).map(([key, value]) => [key,
    typeof value === "boolean" ? node("MetaBool", value) : Array.isArray(value) ? node("MetaList", value.map(metaString)) : metaString(value)])) : {};
  const latexColors = [...highlights].map((color) => `\\definecolor{scidoc-${hex(color)}}{HTML}{${hex(color)}}`);

  const meta = {
    ...styleVariables,
    // With the styled title block, title and authors only label the PDF.
    ...(title && (latexStyle || journal ? { "title-meta": metaString(title) } : { title: node("MetaInlines", text(title)) })),
    ...(latexStyle && authors.length && { "author-meta": metaString(authors.map((author) => author.name).join(", ")) }),
    ...(authors.length && !latexStyle && !journal && { author: format === "docx" ? node("MetaList", [node("MetaInlines", authorLine)])
      : node("MetaList", authors.map((author) => node("MetaInlines", nameOf(author)))) }),
    ...(abstractBlocks.length && format === "latex" && !latexStyle && !journal && { abstract: node("MetaBlocks", abstractBlocks) }),
    // Author details for SciDoc's LaTeX template, which sets a journal-style title block.
    ...(format === "latex" && authors.length && {
      "scidoc-authors": node("MetaList", authors.map((author) => node("MetaMap", {
        name: node("MetaInlines", nameOf(author)),
        ...(marksOf(author) && { marks: node("MetaString", marksOf(author)) }),
        ...(author.orcid && { orcid: node("MetaString", author.orcid) }),
      }))),
      ...(affiliations.size && { "scidoc-affiliations": node("MetaList", [...affiliations].map(([name, number]) =>
        node("MetaMap", { number: node("MetaString", String(number)), name: node("MetaInlines", text(name)) }))) }),
      ...(correspondence.length && { "scidoc-correspondence": node("MetaInlines", correspondence) }),
    }),
    ...(format === "latex" && (highlights.size || latexStyle) && {
      "header-includes": node("MetaList", [node("MetaBlocks", [rawBlock([
        ...(latexStyle ? [latexStylePreamble(latexStyle).trim()] : []),
        ...(highlights.size ? ["\\usepackage{xcolor}", "\\usepackage{soul}", ...latexColors] : []),
      ].join("\n"))])]),
    }),
    ...(tablesInLatex ? { tables: node("MetaBool", true), multirow: node("MetaBool", true) } : {}),
    // Styles are written in English, so only another language changes their hyphenation and labels.
    ...(!(journal && snapshot.metadata.language.startsWith("en")) && { lang: node("MetaString", snapshot.metadata.language) }),
    ...(journal && citesAnything() && { "scidoc-cites": node("MetaBool", true) }),
    "reference-section-title": node("MetaString", referencesTitle),
    "biblio-title": node("MetaString", referencesTitle),
    // Link each in-text citation to its bibliography entry, and DOIs and URLs to their sources.
    "link-citations": node("MetaBool", true),
    "link-bibliography": node("MetaBool", true),
  };
  return { document: { "pandoc-api-version": version, meta, blocks: [...frontMatter, ...titleBlock, ...journalFront, ...blocks] }, assets, runStyles };
}
