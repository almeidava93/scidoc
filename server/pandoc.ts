import { createHash } from "node:crypto";
import type { Node as ManuscriptNode } from "@tiptap/pm/model";
import { type CitationItem, manuscriptDocument, type ManuscriptSnapshot } from "../shared/manuscript.ts";
import { collectTargets, targetAnchor } from "../shared/structure.ts";

type PandocNode = { t: string; c?: unknown };
const node = (t: string, c?: unknown): PandocNode => c === undefined ? { t } : { t, c };
const attr = (id = "") => [id, [], []];
const text = (value: string) => value.split(/(\s+)/u).filter(Boolean)
  .map((part) => /^\s/u.test(part) ? node("Space") : node("Str", part));
const caption = (value: string) => [null, value ? [node("Plain", text(value))] : []];
const mapChildren = <T>(parent: ManuscriptNode, convert: (child: ManuscriptNode) => T) =>
  Array.from({ length: parent.childCount }, (_, index) => convert(parent.child(index)));

export function wordAnchor(id: string) {
  const anchor = targetAnchor(id);
  return anchor.length <= 40 && /^[A-Za-z][A-Za-z0-9_-]*$/u.test(anchor)
    ? anchor : `scidoc-target-${createHash("sha256").update(id).digest("hex").slice(0, 24)}`;
}

export function toPandoc(snapshot: ManuscriptSnapshot, version: number[], numberCaptions: boolean,
  citationKey: (referenceId: string) => string = (referenceId) => referenceId) {
  const document = manuscriptDocument(snapshot.document);
  const targets = collectTargets(document);
  const referenceIds = new Set(snapshot.references.map(({ id }) => id));
  const assets = new Map<string, string>();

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

    let content = text(child.text ?? "");
    for (const mark of child.marks) {
      switch (mark.type.name) {
        case "bold": content = [node("Strong", content)]; break;
        case "italic": content = [node("Emph", content)]; break;
        case "strike": content = [node("Strikeout", content)]; break;
        case "underline": content = [node("Underline", content)]; break;
        case "superscript": content = [node("Superscript", content)]; break;
        case "subscript": content = [node("Subscript", content)]; break;
        case "code": content = [node("Code", [attr(), child.text])]; break;
        case "link": content = [node("Link", [attr(), content, [mark.attrs.href, mark.attrs.title ?? ""]])]; break;
      }
    }
    return content;
  }

  function table(child: ManuscriptNode, id: string, label?: string) {
    const rows = mapChildren(child, (row) => mapChildren(row, (cell) => [
      attr(), node("AlignDefault"), cell.attrs.rowspan, cell.attrs.colspan, mapChildren(cell, block),
    ]));
    const columns = Math.max(0, ...mapChildren(child, (row) =>
      mapChildren(row, (cell) => Number(cell.attrs.colspan)).reduce((sum, span) => sum + span, 0)));
    const header = child.firstChild?.firstChild?.type.name === "tableHeader" ? rows.shift() : undefined;
    const title = [label, child.attrs.caption].filter(Boolean).join(label && child.attrs.caption ? ". " : "");
    return node("Table", [
      attr(id), caption(title),
      Array.from({ length: columns }, () => [node("AlignDefault"), node("ColWidthDefault")]),
      [attr(), header ? [[attr(), header]] : []],
      [[attr(), 0, [], rows.map((row) => [attr(), row])]],
      [attr(), []],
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
      case "figure": {
        const { asset, alt, caption: title, width } = child.attrs.data;
        const extension = /\.(png|jpe?g)$/iu.exec(asset)?.[0].toLowerCase();
        if (!extension) throw new Error(`Use a PNG or JPEG for figure "${asset}".`);
        const path = assets.get(asset) ?? `figures/image-${assets.size + 1}${extension}`;
        assets.set(asset, path);
        return node("Figure", [attr(anchor), caption([label, title || alt].filter(Boolean).join(". ")),
          [node("Plain", [node("Image", [["", [], width ? [["width", `${width}%`]] : []], text(alt), [path, ""]])])],
        ]);
      }
      case "table": return table(child, anchor, label);
      default: throw new Error(`Unsupported manuscript content: ${child.type.name}.`);
    }
  }

  const { title, authors, abstract } = snapshot.metadata;
  const meta = {
    ...(title && { title: node("MetaInlines", text(title)) }),
    ...(authors.length && { author: node("MetaList", authors.map((name) => node("MetaInlines", text(name)))) }),
    ...(abstract && { abstract: node("MetaBlocks", abstract.split(/\n\s*\n/u).map((part) => node("Para", text(part)))) }),
    lang: node("MetaString", snapshot.metadata.language),
    "reference-section-title": node("MetaString", "References"),
    "biblio-title": node("MetaString", "References"),
    // Link each in-text citation to its bibliography entry, and DOIs and URLs to their sources.
    "link-citations": node("MetaBool", true),
    "link-bibliography": node("MetaBool", true),
  };
  return { document: { "pandoc-api-version": version, meta, blocks: mapChildren(document, block) }, assets };
}
