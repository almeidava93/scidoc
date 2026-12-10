import { createHash } from "node:crypto";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { manuscriptDocument, type ManuscriptSnapshot } from "../shared/manuscript.ts";
import { collectTargets, type Target } from "../shared/structure.ts";
import { wordAnchor } from "./pandoc.ts";

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const numberBookmark = (id: string) => `scidoc-number-${createHash("sha256").update(id).digest("hex").slice(0, 20)}`;
const field = (instruction: string, cached: string) => [
  '<w:r><w:fldChar w:fldCharType="begin" /></w:r>',
  `<w:r><w:instrText xml:space="preserve"> ${escapeXml(instruction)} </w:instrText></w:r>`,
  '<w:r><w:fldChar w:fldCharType="separate" /></w:r>',
  `<w:r><w:t>${escapeXml(cached)}</w:t></w:r>`,
  '<w:r><w:fldChar w:fldCharType="end" /></w:r>',
].join("");

/** Makes every run bold, field results included, so the number stays bold when Word updates it. */
const bold = (runs: string) => runs.replaceAll("<w:r>", "<w:r><w:rPr><w:b /><w:bCs /></w:rPr>");

/**
 * A cross-reference's number looks like a link. Word drops character styles from a REF field's result
 * when it updates the field, so the link's colour and underline are also set directly: CHARFORMAT gives
 * the result the field code's formatting instead of copying the bold of the caption it points to.
 */
function linkStyled(runs: string, look: string) {
  return runs.replaceAll("<w:r>", `<w:r><w:rPr><w:rStyle w:val="Hyperlink" />${look}</w:rPr>`);
}

/** The colour and underline of the Hyperlink style, from the export's own styles. */
function linkLook(styles: string) {
  const style = /<w:style\b[^>]*w:styleId="Hyperlink"[^>]*>[\s\S]*?<\/w:style>/u.exec(styles)?.[0] ?? "";
  return [/<w:color\b[^>]*\/>/u.exec(style)?.[0], /<w:u\b[^>]*\/>/u.exec(style)?.[0]].filter(Boolean).join("");
}

function numberedField(target: Target, parent?: Target) {
  if (target.appendix && target.kind === "heading" && target.level === 1) {
    // Appendices count A, B, C in a sequence of their own, apart from the body's sections.
    return field("SEQ Appendix \\* ALPHABETIC", target.number);
  }
  if (target.appendix && target.kind !== "heading") {
    // Figure A2: the appendix letter, then a count kept for each appendix, such as SEQ FigureA.
    const letter = /^[A-Z]+/u.exec(target.number)?.[0] ?? "A";
    const sequence = `${target.kind[0].toUpperCase()}${target.kind.slice(1)}${letter}`;
    return `<w:r><w:t>${letter}</w:t></w:r>${field(`SEQ ${sequence}`, target.number.slice(letter.length))}`;
  }
  const sequence = target.kind === "heading" ? `Section${target.level}` : target.kind[0].toUpperCase() + target.kind.slice(1);
  const local = target.number.split(".").at(-1) ?? target.number;
  const implicit = target.kind === "heading" && target.level > 1 ? target.number.split(".").slice(0, -1).join(".") : "";
  const prefix = parent ? `${field(`REF ${numberBookmark(parent.id)}`, parent.number)}<w:r><w:t>.</w:t></w:r>`
    : implicit ? `<w:r><w:t>${implicit}.</w:t></w:r>` : "";
  const reset = target.kind === "heading" && target.level > 1 ? ` \\s ${target.level - 1}` : "";
  return `${prefix}${field(`SEQ ${sequence}${reset}`, local)}`;
}

function replaceNumber(paragraph: string, target: Target, numeric: string) {
  const escaped = escapeRegex(target.number);
  const pattern = target.kind === "heading" ? new RegExp(`(<w:t[^>]*>)${escaped}\\s*`, "u")
    : new RegExp(`(<w:t[^>]*>${target.kind[0].toUpperCase() + target.kind.slice(1)} )${escaped}`, "u");
  if (!pattern.test(paragraph)) throw new Error(`Word export could not locate the ${target.kind} number for ${target.id}.`);
  if (target.kind === "heading") {
    return paragraph.replace(pattern, (_match, open: string) => `${open}</w:t></w:r>${numeric}<w:r><w:t xml:space="preserve"> `);
  }
  if (target.kind === "figure" || target.kind === "table") {
    // A caption's label is bold, as in the PDF: "Table 1." then the caption in plain text.
    const name = `${target.kind[0].toUpperCase()}${target.kind.slice(1)}`;
    const caption = new RegExp(`<w:r>(<w:t[^>]*>)${name} ${escaped}(\\.?)`, "u");
    if (caption.test(paragraph)) {
      return paragraph.replace(caption, (_match, open: string, period: string) => `${bold(`<w:r><w:t xml:space="preserve">${name} </w:t></w:r>${numeric}`)}`
        + `${period ? bold(`<w:r><w:t>${period}</w:t></w:r>`) : ""}<w:r>${open.replace(/^<w:t>/u, '<w:t xml:space="preserve">')}`);
    }
  }
  return paragraph.replace(pattern, (_match, open: string) => `${open}</w:t></w:r>${numeric}<w:r><w:t xml:space="preserve">`);
}

export function updateableWordFields(docx: Buffer, snapshot: ManuscriptSnapshot) {
  const members = unzipSync(docx);
  const xml = members["word/document.xml"];
  if (!xml) throw new Error("The Word export has no document body.");
  let document = strFromU8(xml);
  const look = linkLook(members["word/styles.xml"] ? strFromU8(members["word/styles.xml"]) : "");
  const targets = [...collectTargets(manuscriptDocument(snapshot.document)).values()];
  let bookmarkId = Math.max(0, ...[...document.matchAll(/<w:bookmarkStart\b[^>]*w:id="(\d+)"/gu)].map((match) => Number(match[1]))) + 1;
  const ancestors: Partial<Record<1 | 2 | 3, Target>> = {};
  for (const target of targets) {
    const anchor = escapeXml(wordAnchor(target.id));
    const marker = `w:name="${anchor}"`;
    const position = document.indexOf(marker);
    if (position < 0) throw new Error(`Word export lost target ${target.id}.`);
    const start = document.lastIndexOf("<w:bookmarkStart", position);
    const firstEnd = document.indexOf("/>", position) + 2;
    const id = /w:id="(\d+)"/u.exec(document.slice(start, firstEnd))?.[1];
    if (!id) throw new Error(`Word export lost bookmark ${target.id}.`);
    const end = document.indexOf(`<w:bookmarkEnd w:id="${id}"`, firstEnd);
    if (end < 0) throw new Error(`Word export lost bookmark end ${target.id}.`);
    const endTag = document.indexOf("/>", end) + 2;
    let region = document.slice(start, endTag);
    const parent = target.kind === "heading" && target.level > 1 ? ancestors[(target.level - 1) as 1 | 2] : undefined;
    const number = numberedField(target, parent);
    const wrapper = `<w:bookmarkStart w:id="${bookmarkId}" w:name="${numberBookmark(target.id)}" />${number}<w:bookmarkEnd w:id="${bookmarkId}" />`;
    bookmarkId++;
    const style = target.kind === "heading" ? `Heading${target.level}`
      : target.kind === "figure" ? "ImageCaption" : target.kind === "table" ? "TableCaption" : "BodyText";
    const paragraphs = [...region.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/gu)];
    // An equation's label is body text, styled First Paragraph when it follows a heading.
    const styles = target.kind === "equation" ? [style, "FirstParagraph"] : [style];
    const paragraph = paragraphs.find(([text]) => styles.some((name) => text.includes(`w:pStyle w:val="${name}"`))
      && (target.kind !== "equation" || text.includes("Equation ")));
    if (!paragraph || paragraph.index === undefined) throw new Error(`Word export lost the ${target.kind} paragraph for ${target.id}.`);
    const updated = replaceNumber(paragraph[0], target, wrapper);
    region = region.slice(0, paragraph.index) + updated + region.slice(paragraph.index + paragraph[0].length);
    document = document.slice(0, start) + region + document.slice(endTag);
    if (target.kind === "heading") {
      ancestors[target.level as 1 | 2 | 3] = target;
      for (const level of [1, 2, 3] as const) if (level > target.level) delete ancestors[level];
    }
  }
  for (const target of targets) {
    const anchor = escapeXml(wordAnchor(target.id));
    const pattern = new RegExp(`<w:hyperlink w:anchor="${escapeRegex(anchor)}">[\\s\\S]*?<\\/w:hyperlink>`, "gu");
    // "Section", "Appendix", "Figure" and so on: the label without its number.
    const kind = target.label.slice(0, -target.number.length).trim();
    const display = target.label;
    document = document.replace(pattern, `<w:hyperlink w:anchor="${anchor}"><w:r><w:rPr><w:rStyle w:val="Hyperlink" /></w:rPr><w:t xml:space="preserve">${kind} </w:t></w:r>${linkStyled(field(`REF ${numberBookmark(target.id)} \\h \\* CHARFORMAT`, target.number), look)}</w:hyperlink>`);
    if (document.includes(`<w:hyperlink w:anchor="${anchor}">`) && !document.includes(`REF ${numberBookmark(target.id)}`)) {
      throw new Error(`Word export could not create the cross-reference ${display}.`);
    }
  }
  members["word/document.xml"] = strToU8(document);
  if (members["word/settings.xml"]) {
    let settings = strFromU8(members["word/settings.xml"]);
    settings = settings.replace(/<w:updateFields\b[^>]*\/?>(?:<\/w:updateFields>)?/gu, "");
    settings = settings.replace("</w:settings>", '<w:updateFields w:val="true" /></w:settings>');
    members["word/settings.xml"] = strToU8(settings);
  }
  return Buffer.from(zipSync(members, { level: 6 }));
}
