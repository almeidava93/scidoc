import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { type DocumentFont, type DocumentStyle, documentFonts, headingLooks, marginsOf, papers } from "../shared/document-style.ts";
import type { RunLook } from "./pandoc.ts";

/**
 * Turns a document style into LaTeX and Word, for journal profiles without a template or reference document of
 * their own. A profile that sets no style gets the house style in shared/document-style.ts.
 */
const fixedColors = { muted: "5F6763", rule: "C9D2CC", orcid: "A6CE39" };
const hex = (value: string) => value.slice(1).toUpperCase();

function latexMargins(style: DocumentStyle) {
  const { top, bottom, sides } = marginsOf(style);
  return top === bottom && top === sides ? [`margin=${top}cm`] : [`top=${top}cm`, `bottom=${bottom}cm`, `hmargin=${sides}cm`];
}

/** Pandoc variables for the default LaTeX template. */
export const latexStyleVariables = (style: DocumentStyle) => ({
  documentclass: "article",
  fontsize: `${style.fontSize}pt`,
  papersize: style.paper,
  geometry: latexMargins(style),
  linestretch: String(style.lineSpacing),
  colorlinks: true,
  linkcolor: "scidoclink",
  citecolor: "scidoclink",
  urlcolor: "scidoclink",
  // Keep \paragraph as LaTeX defines it, which titlesec needs.
  subparagraph: true,
});

/** Beside another font, Arial's lookalike is set a little smaller so the two match in height. */
const headingScale = (style: DocumentStyle) => style.headingFont === "arial" && style.bodyFont !== "arial" ? "0.92" : "";

function pdfLatexFonts(style: DocumentStyle) {
  const scale = headingScale(style);
  return [
    "  \\usepackage[T1]{fontenc}",
    ...(scale ? [`  \\usepackage[scale=${scale}]{tgheros}`] : [`  \\renewcommand{\\sfdefault}{${documentFonts[style.headingFont].nfss}}`]),
    `  \\renewcommand{\\rmdefault}{${documentFonts[style.bodyFont].nfss}}`,
  ].join("\n");
}

const latinModernCaps = ", SmallCapsFont=lmromancaps10-regular, BoldFeatures={SmallCapsFont=lmromancaps10-regular, SmallCapsFeatures={FakeBold=3}}, "
  + "ItalicFeatures={SmallCapsFont=lmromancaps10-oblique}, BoldItalicFeatures={SmallCapsFont=lmromancaps10-oblique, SmallCapsFeatures={FakeBold=3}}";

const bundledMath = documentFonts.palatino.math;

function openTypeFonts(style: DocumentStyle) {
  const load = (command: string, font: DocumentFont, scale = "", needs = `${documentFonts[font].tex}-regular.otf`, extra = "") => {
    const { tex } = documentFonts[font];
    return `  \\IfFontExistsTF{${needs}}{%\n    \\${command}{${tex}}[Extension=.otf, ${scale && `Scale=${scale}, `}`
      + "UprightFont=*-regular, BoldFont=*-bold, ItalicFont=*-italic, BoldItalicFont=*-bolditalic" + `${extra}]}{}`;
  };
  const { math } = documentFonts[style.bodyFont];
  return [
    load("setmainfont", style.bodyFont),
    load("setsansfont", style.headingFont, headingScale(style)),
    // Latin Modern keeps its small caps in separate fonts, without a bold; the other fonts include them.
    ...(style.headingFont === "latin-modern" && headingLooks(style).some((look) => look.smallCaps)
      ? [load("setsansfont", style.headingFont, "", "lmromancaps10-regular.otf", latinModernCaps)] : []),
    // Pagella's math font ships with SciDoc, so it stands in for one that can't be fetched offline.
    `  \\IfFontExistsTF{${math}}{\\setmathfont{${math}}}{${math === bundledMath ? "" : `\\IfFontExistsTF{${bundledMath}}{\\setmathfont{${bundledMath}}}{}`}}`,
  ].join("\n");
}

/** The commands titlesec puts before each heading. Without a size, main headings are a step larger than the text. */
function latexHeadings(style: DocumentStyle) {
  return headingLooks(style).map(({ size, bold, italic, smallCaps, align }, index) => {
    const format = [
      align === "center" && "\\filcenter", "\\sffamily", bold ? "\\bfseries" : "\\mdseries", italic && "\\itshape", smallCaps && "\\scshape",
      size ? `\\fontsize{${size}}{${Math.round(size * 12) / 10}}\\selectfont` : index === 0 ? "\\large" : "\\normalsize",
      index === 0 ? "\\color{scidocaccent}" : "\\color{scidocink}",
    ].filter(Boolean).join("");
    return `\\titleformat*{\\${["section", "subsection", "subsubsection"][index]}}{${format}}`;
  }).join("\n");
}

/** Preamble additions: fonts for pdfLaTeX and XeTeX/LuaTeX, heading and caption styles, and the title block. */
export const latexStylePreamble = (style: DocumentStyle) => String.raw`
\definecolor{scidocaccent}{HTML}{${hex(style.headingColor)}}
\definecolor{scidocink}{HTML}{${hex(style.subheadingColor)}}
\definecolor{scidoclink}{HTML}{${hex(style.linkColor)}}
\definecolor{scidocmuted}{HTML}{${fixedColors.muted}}
\definecolor{scidocrule}{HTML}{${fixedColors.rule}}
\usepackage{iftex}
\ifPDFTeX
${pdfLatexFonts(style)}
\else
  % Keep Latin Modern where a font is not installed.
${openTypeFonts(style)}
\fi
\usepackage{titlesec}
${latexHeadings(style)}
\titlespacing*{\section}{0pt}{1.5em plus 0.3em}{0.5em}
\titlespacing*{\subsection}{0pt}{1.2em plus 0.2em}{0.4em}
\titlespacing*{\subsubsection}{0pt}{1em plus 0.2em}{0.3em}
\usepackage{caption}
\captionsetup{font=small, labelfont={bf,sf}, labelsep=period, justification=raggedright, singlelinecheck=false}
% Table header rows are shaded, as in the editor and in Word. Tables call \scidoctableheader only when it is defined.
\usepackage{colortbl}
\definecolor{scidoctableheader}{HTML}{${hex(style.tableHeaderColor)}}
\newcommand{\scidoctableheader}{\rowcolor{scidoctableheader}}
% Table cells are set a little smaller than the text, with some room above and below, as in Word.
\AddToHook{env/longtable/begin}{\small\renewcommand{\arraystretch}{1.3}}
\usepackage{fancyhdr}
\fancypagestyle{plain}{\fancyhf{}\fancyfoot[C]{\sffamily\footnotesize\color{scidocmuted}\thepage}\renewcommand{\headrulewidth}{0pt}}
\pagestyle{plain}
% Let figures and tables sit near their text rather than alone on a float page.
\renewcommand{\topfraction}{0.9}\renewcommand{\bottomfraction}{0.8}\renewcommand{\textfraction}{0.07}\renewcommand{\floatpagefraction}{0.8}
% References read better ragged-right than stretched to the margin.
\providecommand{\csllabelwidth}{3em}
\def\CSLRightInline#1{\parbox[t]{\linewidth - \csllabelwidth}{\raggedright\strut#1\strut}}
\newcommand{\scidoctitle}[1]{{\raggedright\sffamily\bfseries\LARGE\color{scidocink}#1\par}\vspace{0.9em}}
\newcommand{\scidocorcid}[1]{\href{https://orcid.org/#1}{\textcolor[HTML]{${fixedColors.orcid}}{\sffamily\bfseries\scriptsize iD}}}
\newenvironment{scidocauthors}{\par\raggedright\large}{\par\vspace{0.5em}}
\newenvironment{scidocaffiliations}{\par\raggedright\small\color{scidocmuted}\setlength{\parskip}{0.15em}}{\par\vspace{0.3em}}
\newenvironment{scidocabstract}{\par\vspace{0.8em}{\color{scidocrule}\hrule height 0.4pt}\vspace{0.7em}\noindent{\sffamily\bfseries\footnotesize\color{scidocaccent}ABSTRACT}\par\vspace{0.3em}\small}{\par\vspace{0.7em}{\color{scidocrule}\hrule height 0.4pt}\vspace{1.2em}}
`;

const xmlAttribute = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

const fonts = (name: string) => `<w:rFonts w:ascii="${name}" w:hAnsi="${name}" w:cs="${name}" w:eastAsia="${name}" />`;
const size = (points: number) => `<w:sz w:val="${points * 2}" /><w:szCs w:val="${points * 2}" />`;
const color = (hex: string) => `<w:color w:val="${hex}" />`;

function paragraphStyle(id: string, name: string, { basedOn = "Normal", next, link, pPr = "", rPr = "", custom = false }: {
  basedOn?: string; next?: string; link?: string; pPr?: string; rPr?: string; custom?: boolean;
}) {
  return `<w:style w:type="paragraph"${custom ? ' w:customStyle="1"' : ""} w:styleId="${id}"><w:name w:val="${name}" />`
    + `<w:basedOn w:val="${basedOn}" />${next ? `<w:next w:val="${next}" />` : ""}${link ? `<w:link w:val="${link}" />` : ""}<w:qFormat />`
    + `${pPr && `<w:pPr>${pPr}</w:pPr>`}${rPr && `<w:rPr>${rPr}</w:rPr>`}</w:style>`;
}

/** Paragraph styles, replacing Pandoc's defaults of the same name. */
function wordParagraphStyles(style: DocumentStyle) {
  const heading = fonts(documentFonts[style.headingFont].word);
  // Sizes are written for an 11 pt body and grow or shrink with it.
  const scaled = (points: number) => size(points + style.fontSize - 11);
  const headingStyles = headingLooks(style).map((look, index) => {
    const level = index + 1;
    const [before, after] = [[360, 120], [280, 100], [220, 80]][index];
    return paragraphStyle(`Heading${level}`, `heading ${level}`, { next: "BodyText", link: `Heading${level}Char`,
      pPr: `<w:keepNext /><w:keepLines /><w:spacing w:before="${before}" w:after="${after}" />${look.align === "center" ? '<w:jc w:val="center" />' : ""}<w:outlineLvl w:val="${index}" />`,
      rPr: [heading, look.bold && "<w:b /><w:bCs />", look.italic && "<w:i /><w:iCs />", look.smallCaps && "<w:smallCaps />",
        look.size ? size(look.size) : scaled(index === 0 ? 13 : 11), color(hex(index === 0 ? style.headingColor : style.subheadingColor))].filter(Boolean).join("") });
  });
  return [
    paragraphStyle("BodyText", "Body Text", { link: "BodyTextChar", pPr: '<w:spacing w:before="0" w:after="160" />' }),
    paragraphStyle("Title", "Title", { next: "BodyText", link: "TitleChar", pPr: '<w:keepNext /><w:spacing w:before="0" w:after="240" />',
      rPr: `${heading}<w:b /><w:bCs />${scaled(20)}${color(hex(style.subheadingColor))}` }),
    paragraphStyle("Subtitle", "Subtitle", { basedOn: "Title", next: "BodyText", link: "SubtitleChar", rPr: `<w:b w:val="0" />${scaled(14)}` }),
    paragraphStyle("Author", "Author", { next: "BodyText", custom: true, pPr: '<w:keepNext /><w:spacing w:before="0" w:after="120" />', rPr: scaled(12) }),
    paragraphStyle("Affiliation", "Affiliation", { custom: true, pPr: '<w:spacing w:before="0" w:after="20" />', rPr: `${scaled(9)}${color(fixedColors.muted)}` }),
    paragraphStyle("AuthorNote", "Author Note", { custom: true, pPr: '<w:spacing w:before="80" w:after="20" />', rPr: `${scaled(9)}${color(fixedColors.muted)}` }),
    paragraphStyle("AbstractTitle", "Abstract Title", { next: "Abstract", custom: true,
      pPr: `<w:keepNext /><w:pBdr><w:top w:val="single" w:sz="4" w:space="8" w:color="${fixedColors.rule}" /></w:pBdr><w:spacing w:before="360" w:after="60" />`,
      rPr: `${heading}<w:b /><w:bCs /><w:caps />${scaled(8)}${color(hex(style.headingColor))}` }),
    paragraphStyle("Abstract", "Abstract", { next: "BodyText", custom: true,
      pPr: `<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="8" w:color="${fixedColors.rule}" /></w:pBdr><w:spacing w:before="0" w:after="360" />`, rPr: scaled(10) }),
    ...headingStyles,
    paragraphStyle("Caption", "caption", { link: "CaptionChar", pPr: '<w:spacing w:before="80" w:after="200" />', rPr: `${scaled(9)}${color(hex(style.subheadingColor))}` }),
    // A table's caption sits above it and stays on its page; a figure's sits below the image.
    paragraphStyle("TableCaption", "Table Caption", { basedOn: "Caption", custom: true, pPr: '<w:keepNext /><w:spacing w:before="240" w:after="80" />' }),
    paragraphStyle("ImageCaption", "Image Caption", { basedOn: "Caption", custom: true, pPr: '<w:spacing w:before="80" w:after="240" />' }),
    paragraphStyle("TableText", "Table Text", { custom: true, pPr: '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto" />', rPr: scaled(10) }),
    paragraphStyle("Bibliography", "Bibliography", { pPr: '<w:spacing w:before="0" w:after="100" /><w:ind w:left="360" w:hanging="360" />', rPr: scaled(10) }),
    paragraphStyle("FootnoteText", "footnote text", { next: "FootnoteText", pPr: '<w:spacing w:before="0" w:after="60" w:line="240" w:lineRule="auto" />', rPr: scaled(9) }),
  ];
}

const tableBorder = (side: string) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="${fixedColors.muted}" />`;

/**
 * Tables with a clear grid, like the editor's: a thin rule around every cell, and a bold, lightly shaded
 * header row. Word repeats the header row on each page.
 */
const wordTableStyle = (style: DocumentStyle) => '<w:style w:type="table" w:default="1" w:styleId="Table"><w:name w:val="Table" /><w:basedOn w:val="TableNormal" /><w:uiPriority w:val="59" /><w:qFormat />'
  + `<w:tblPr><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(tableBorder).join("")}</w:tblBorders>`
  + '<w:tblCellMar><w:top w:w="60" w:type="dxa" /><w:left w:w="100" w:type="dxa" /><w:bottom w:w="60" w:type="dxa" /><w:right w:w="100" w:type="dxa" /></w:tblCellMar></w:tblPr>'
  + `<w:tblStylePr w:type="firstRow"><w:rPr><w:b /><w:bCs /></w:rPr><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${hex(style.tableHeaderColor)}" /></w:tcPr></w:tblStylePr>`
  + `<w:tblStylePr w:type="firstCol"><w:rPr><w:b /><w:bCs /></w:rPr></w:tblStylePr></w:style>`;

/** Table cells use Table Text: smaller, single-spaced, with no space after, so rows stay compact. */
function compactTableText(document: string) {
  return document.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/gu, (table) =>
    table.replace(/<w:pStyle w:val="(?:BodyText|FirstParagraph|Compact)" \/>/gu, '<w:pStyle w:val="TableText" />'));
}

function replaceStyle(styles: string, id: string, definition: string) {
  const pattern = new RegExp(`<w:style\\b[^>]*w:styleId="${id}"[^>]*>[\\s\\S]*?</w:style>`, "u");
  return pattern.test(styles) ? styles.replace(pattern, definition) : styles.replace("</w:styles>", `${definition}</w:styles>`);
}

/** Adds colour, size, and highlight to the character styles Pandoc made for styled text. */
function addRunStyles(styles: string, runStyles: Map<string, RunLook>) {
  for (const [name, look] of runStyles) {
    const pattern = new RegExp(`(<w:style\\b[^>]*w:type="character"[^>]*>\\s*<w:name w:val="${xmlAttribute(name)}"\\s*/>[\\s\\S]*?)</w:style>`, "u");
    const properties = [
      look.color && color(look.color.slice(1).toUpperCase()),
      look.size && size(look.size),
      look.highlight && `<w:shd w:val="clear" w:color="auto" w:fill="${look.highlight.slice(1).toUpperCase()}" />`,
    ].filter(Boolean).join("");
    if (!pattern.test(styles)) throw new Error(`Word export lost the text style "${name}".`);
    styles = styles.replace(pattern, (_match, start: string) => `${start.replace(/<w:rPr>[\s\S]*?<\/w:rPr>/u, "")}<w:rPr>${properties}</w:rPr></w:style>`);
  }
  return styles;
}

/** Gives a Word reference document the style's paper size and margins, which Pandoc copies and sizes figures by. */
export function wordPageSetup(docx: Uint8Array, style: DocumentStyle) {
  const members = unzipSync(docx);
  const twips = (millimetres: number) => Math.round(millimetres / 25.4 * 1440);
  const { width, height } = papers[style.paper];
  const margins = marginsOf(style);
  const [top, bottom, sides] = [margins.top, margins.bottom, margins.sides].map((margin) => twips(margin * 10));
  // The header and footer sit halfway into the margins.
  const page = `<w:pgSz w:w="${twips(width)}" w:h="${twips(height)}" /><w:pgMar w:top="${top}" w:right="${sides}" w:bottom="${bottom}" w:left="${sides}" w:header="${Math.round(top / 2)}" w:footer="${Math.round(bottom / 2)}" w:gutter="0" />`;
  const xml = strFromU8(members["word/document.xml"]).replace(/<w:pg(?:Sz|Mar)\b[^>]*\/>/gu, "");
  if (!xml.includes("</w:sectPr>")) throw new Error("Pandoc's Word reference document has no page setup.");
  members["word/document.xml"] = strToU8(xml.replace("</w:sectPr>", `${page}</w:sectPr>`));
  return zipSync(members);
}

/** Applies the document style (unless the profile brings a reference document) and styled text to a Word export. */
export function styleWordDocument(docx: Uint8Array, { runStyles, style }: { runStyles: Map<string, RunLook>; style?: DocumentStyle }) {
  if (!style && !runStyles.size) return docx;
  const members = unzipSync(docx);
  const xml = members["word/styles.xml"];
  if (!xml) throw new Error("The Word export has no styles.");
  let styles = strFromU8(xml);
  if (style) {
    styles = styles.replace(/<w:rPrDefault>[\s\S]*?<\/w:rPrDefault>/u, (block) => block
      .replace(/<w:rFonts\b[^>]*\/>/u, fonts(documentFonts[style.bodyFont].word)).replace(/<w:sz w:val="\d+" \/>/u, `<w:sz w:val="${style.fontSize * 2}" />`).replace(/<w:szCs w:val="\d+" \/>/u, `<w:szCs w:val="${style.fontSize * 2}" />`))
      .replace(/<w:pPrDefault>[\s\S]*?<\/w:pPrDefault>/u, `<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="${Math.round(style.lineSpacing * 240)}" w:lineRule="auto" /></w:pPr></w:pPrDefault>`);
    for (const definition of wordParagraphStyles(style)) {
      const id = /w:styleId="([^"]+)"/u.exec(definition)?.[1] ?? "";
      styles = replaceStyle(styles, id, definition);
    }
    styles = replaceStyle(styles, "Table", wordTableStyle(style));
    styles = replaceStyle(styles, "Hyperlink", `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink" /><w:basedOn w:val="BodyTextChar" /><w:rPr>${color(hex(style.linkColor))}</w:rPr></w:style>`);
  }
  members["word/styles.xml"] = strToU8(addRunStyles(styles, runStyles));
  const document = members["word/document.xml"];
  if (style && document) members["word/document.xml"] = strToU8(compactTableText(strFromU8(document)));
  return zipSync(members);
}
