import { createHash } from "node:crypto";
import type { Node as ManuscriptNode } from "@tiptap/pm/model";
import { TableMap } from "@tiptap/pm/tables";
import { type CitationItem, manuscriptDocument, type ManuscriptSnapshot, numberAffiliations, affiliationMarks } from "../shared/manuscript.ts";
import { collectTargets, targetAnchor } from "../shared/structure.ts";
import { latexHousePreamble, latexHouseVariables } from "./house-style.ts";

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

/** Each column's share of the table's width: from widths set in the editor, if every column has one, or equal. */
function columnWidths(table: ManuscriptNode) {
  const { width } = TableMap.get(table);
  const set: number[] = [];
  table.firstChild?.forEach((cell) => {
    const widths: unknown = cell.attrs.colwidth;
    for (let span = 0; span < Number(cell.attrs.colspan ?? 1); span++) set.push(Array.isArray(widths) ? Number(widths[span]) || 0 : 0);
  });
  if (set.length !== width || set.some((value) => value <= 0)) return Array.from({ length: width }, () => 1 / width);
  const total = set.reduce((sum, value) => sum + value, 0);
  return set.map((value) => value / total);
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
  /** Use SciDoc's house style, for LaTeX when the profile has no template of its own. */
  house = false,
  /** Pandoc's citeproc renders the references; otherwise BibLaTeX or natbib print them from references.bib. */
  citeproc = true) {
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

    const widths = columnWidths(child);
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
          if (cell.type.name === "tableHeader" || index < header) body = [raw("\\bfseries "), ...body];
          if (rect.bottom - rect.top > 1) body = [raw(`\\multirow{${rect.bottom - rect.top}}{=}{`), ...body, raw("}")];
        }
        if (span > 1) {
          content.push(raw(`\\multicolumn{${span}}{${column === 0 ? "|" : ""}${columnSpec(column, span)}|}{`), ...body, raw("}"));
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
      // The house style shades header rows; a journal's template may not load what that needs.
      const shade = index < header ? [raw("\\ifdefined\\scidoctableheader\\scidoctableheader\\fi ")] : [];
      return [...shade, ...content, raw(` \\tabularnewline ${rule}\n`)];
    }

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

  function block(child: ManuscriptNode): PandocNode {
    const { id } = child.attrs;
    const target = targets.get(id);
    const anchor = id ? (numberCaptions ? wordAnchor(id) : targetAnchor(id)) : "";
    const label = numberCaptions ? target?.label : undefined;
    switch (child.type.name) {
      case "paragraph": return node("Para", inlines(child));
      case "heading": return node("Header", [
        child.attrs.level, attr(anchor),
        [...(target ? text(`${target.number} `) : []), ...inlines(child)],
      ]);
      case "blockquote": return node("BlockQuote", mapChildren(child, block));
      case "bulletList": return node("BulletList", mapChildren(child, (item) => mapChildren(item, block)));
      case "orderedList": return node("OrderedList", [
        [child.attrs.start, node("Decimal"), node("Period")], mapChildren(child, (item) => mapChildren(item, block)),
      ]);
      case "horizontalRule": return node("HorizontalRule");
      case "codeBlock": return node("CodeBlock", [["", child.attrs.language ? [child.attrs.language] : [], []], child.textContent]);
      case "equation": return node("Div", [attr(anchor), [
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
    let cites = false;
    document.descendants((node) => { cites ||= node.type.name === "citation"; return !cites; });
    return [
      // Citeproc fills the refs div but titles only a bibliography at the end, so this one gets its heading here.
      // The LaTeX bundle moves \printbibliography or \bibliography, which carry their own title, to the marker.
      ...(citeproc && cites ? [node("Header", [1, ["scidoc-references", ["unnumbered"], []], text(referencesTitle)])] : []),
      citeproc ? node("Div", [["refs", [], []], []]) : rawBlock(latexBibliographyMarker),
      format === "docx" ? node("RawBlock", ["openxml", '<w:p><w:r><w:br w:type="page" /></w:r></w:p>']) : rawBlock("\\clearpage"),
      node("Header", [1, ["scidoc-appendix", ["unnumbered"], []], text(child.attrs.title)]),
    ];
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
  // The house style sets its own journal-style title block at the start of the document.
  const latexHouse = format === "latex" && house;
  const titleBlock = latexHouse ? [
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
  const metaString = (value: string) => node("MetaString", value);
  const houseVariables = latexHouse ? Object.fromEntries(Object.entries(latexHouseVariables).map(([key, value]) => [key,
    typeof value === "boolean" ? node("MetaBool", value) : Array.isArray(value) ? node("MetaList", value.map(metaString)) : metaString(value)])) : {};
  const latexColors = [...highlights].map((color) => `\\definecolor{scidoc-${hex(color)}}{HTML}{${hex(color)}}`);

  const meta = {
    ...houseVariables,
    // With the house title block, title and authors only label the PDF.
    ...(title && (latexHouse ? { "title-meta": metaString(title) } : { title: node("MetaInlines", text(title)) })),
    ...(latexHouse && authors.length && { "author-meta": metaString(authors.map((author) => author.name).join(", ")) }),
    ...(authors.length && !latexHouse && { author: format === "docx" ? node("MetaList", [node("MetaInlines", authorLine)])
      : node("MetaList", authors.map((author) => node("MetaInlines", nameOf(author)))) }),
    ...(abstractBlocks.length && format === "latex" && !latexHouse && { abstract: node("MetaBlocks", abstractBlocks) }),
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
    ...(format === "latex" && (highlights.size || latexHouse) && {
      "header-includes": node("MetaList", [node("MetaBlocks", [rawBlock([
        ...(latexHouse ? [latexHousePreamble.trim()] : []),
        ...(highlights.size ? ["\\usepackage{xcolor}", "\\usepackage{soul}", ...latexColors] : []),
      ].join("\n"))])]),
    }),
    ...(tablesInLatex ? { tables: node("MetaBool", true), multirow: node("MetaBool", true) } : {}),
    lang: node("MetaString", snapshot.metadata.language),
    "reference-section-title": node("MetaString", referencesTitle),
    "biblio-title": node("MetaString", referencesTitle),
    // Link each in-text citation to its bibliography entry, and DOIs and URLs to their sources.
    "link-citations": node("MetaBool", true),
    "link-bibliography": node("MetaBool", true),
  };
  return { document: { "pandoc-api-version": version, meta, blocks: [...frontMatter, ...titleBlock, ...blocks] }, assets, runStyles };
}
