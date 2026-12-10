import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { RunLook } from "./pandoc.ts";

/**
 * SciDoc's house style, used when the journal profile has no template or reference document of its own:
 * a serif body (TeX Gyre Pagella, Palatino in Word) with sans-serif headings (TeX Gyre Heros, Arial),
 * an 11 pt body on A4 with 2.5 cm margins, and SciDoc green for headings and links.
 */
export const houseColors = { accent: "24634C", ink: "1F2321", muted: "5F6763", rule: "C9D2CC", orcid: "A6CE39", headerFill: "EEF2EF" };

/** Pandoc variables for the default LaTeX template. */
export const latexHouseVariables = {
  documentclass: "article",
  fontsize: "11pt",
  papersize: "a4",
  geometry: ["margin=2.5cm"],
  linestretch: "1.15",
  colorlinks: true,
  linkcolor: "scidocaccent",
  citecolor: "scidocaccent",
  urlcolor: "scidocaccent",
  // Keep \paragraph as LaTeX defines it, which titlesec needs.
  subparagraph: true,
};

/** Preamble additions: fonts for pdfLaTeX and XeTeX/LuaTeX, heading and caption styles, and the title block. */
export const latexHousePreamble = String.raw`
\definecolor{scidocaccent}{HTML}{${houseColors.accent}}
\definecolor{scidocink}{HTML}{${houseColors.ink}}
\definecolor{scidocmuted}{HTML}{${houseColors.muted}}
\definecolor{scidocrule}{HTML}{${houseColors.rule}}
\usepackage{iftex}
\ifPDFTeX
  \usepackage[T1]{fontenc}
  \usepackage{tgpagella}
  \usepackage[scale=0.92]{tgheros}
\else
  % Keep Latin Modern where TeX Gyre is not installed.
  \IfFontExistsTF{texgyrepagella-regular.otf}{%
    \setmainfont{texgyrepagella}[Extension=.otf, UprightFont=*-regular, BoldFont=*-bold, ItalicFont=*-italic, BoldItalicFont=*-bolditalic]}{}
  \IfFontExistsTF{texgyreheros-regular.otf}{%
    \setsansfont{texgyreheros}[Extension=.otf, Scale=0.92, UprightFont=*-regular, BoldFont=*-bold, ItalicFont=*-italic, BoldItalicFont=*-bolditalic]}{}
  \IfFontExistsTF{texgyrepagella-math.otf}{\setmathfont{texgyrepagella-math.otf}}{}
\fi
\usepackage{titlesec}
\titleformat*{\section}{\sffamily\bfseries\large\color{scidocaccent}}
\titleformat*{\subsection}{\sffamily\bfseries\normalsize\color{scidocink}}
\titleformat*{\subsubsection}{\sffamily\bfseries\itshape\normalsize\color{scidocink}}
\titlespacing*{\section}{0pt}{1.5em plus 0.3em}{0.5em}
\titlespacing*{\subsection}{0pt}{1.2em plus 0.2em}{0.4em}
\titlespacing*{\subsubsection}{0pt}{1em plus 0.2em}{0.3em}
\usepackage{caption}
\captionsetup{font=small, labelfont={bf,sf}, labelsep=period, justification=raggedright, singlelinecheck=false}
% Table header rows are shaded, as in the editor and in Word. Tables call \scidoctableheader only when it is defined.
\usepackage{colortbl}
\definecolor{scidoctableheader}{HTML}{${houseColors.headerFill}}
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
\newcommand{\scidocorcid}[1]{\href{https://orcid.org/#1}{\textcolor[HTML]{${houseColors.orcid}}{\sffamily\bfseries\scriptsize iD}}}
\newenvironment{scidocauthors}{\par\raggedright\large}{\par\vspace{0.5em}}
\newenvironment{scidocaffiliations}{\par\raggedright\small\color{scidocmuted}\setlength{\parskip}{0.15em}}{\par\vspace{0.3em}}
\newenvironment{scidocabstract}{\par\vspace{0.8em}{\color{scidocrule}\hrule height 0.4pt}\vspace{0.7em}\noindent{\sffamily\bfseries\footnotesize\color{scidocaccent}ABSTRACT}\par\vspace{0.3em}\small}{\par\vspace{0.7em}{\color{scidocrule}\hrule height 0.4pt}\vspace{1.2em}}
`;

const xmlAttribute = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

const fonts = (name: string) => `<w:rFonts w:ascii="${name}" w:hAnsi="${name}" w:cs="${name}" w:eastAsia="${name}" />`;
const serif = fonts("Palatino Linotype");
const sans = fonts("Arial");
const size = (points: number) => `<w:sz w:val="${points * 2}" /><w:szCs w:val="${points * 2}" />`;
const color = (hex: string) => `<w:color w:val="${hex}" />`;

function paragraphStyle(id: string, name: string, { basedOn = "Normal", next, link, pPr = "", rPr = "", custom = false }: {
  basedOn?: string; next?: string; link?: string; pPr?: string; rPr?: string; custom?: boolean;
}) {
  return `<w:style w:type="paragraph"${custom ? ' w:customStyle="1"' : ""} w:styleId="${id}"><w:name w:val="${name}" />`
    + `<w:basedOn w:val="${basedOn}" />${next ? `<w:next w:val="${next}" />` : ""}${link ? `<w:link w:val="${link}" />` : ""}<w:qFormat />`
    + `${pPr && `<w:pPr>${pPr}</w:pPr>`}${rPr && `<w:rPr>${rPr}</w:rPr>`}</w:style>`;
}

/** Paragraph styles of the house style, replacing Pandoc's defaults of the same name. */
const wordHouseStyles = [
  paragraphStyle("BodyText", "Body Text", { link: "BodyTextChar", pPr: '<w:spacing w:before="0" w:after="160" />' }),
  paragraphStyle("Title", "Title", { next: "BodyText", link: "TitleChar", pPr: '<w:keepNext /><w:spacing w:before="0" w:after="240" />',
    rPr: `${sans}<w:b /><w:bCs />${size(20)}${color(houseColors.ink)}` }),
  paragraphStyle("Subtitle", "Subtitle", { basedOn: "Title", next: "BodyText", link: "SubtitleChar", rPr: `<w:b w:val="0" />${size(14)}` }),
  paragraphStyle("Author", "Author", { next: "BodyText", custom: true, pPr: '<w:keepNext /><w:spacing w:before="0" w:after="120" />', rPr: size(12) }),
  paragraphStyle("Affiliation", "Affiliation", { custom: true, pPr: '<w:spacing w:before="0" w:after="20" />', rPr: `${size(9)}${color(houseColors.muted)}` }),
  paragraphStyle("AuthorNote", "Author Note", { custom: true, pPr: '<w:spacing w:before="80" w:after="20" />', rPr: `${size(9)}${color(houseColors.muted)}` }),
  paragraphStyle("AbstractTitle", "Abstract Title", { next: "Abstract", custom: true,
    pPr: `<w:keepNext /><w:pBdr><w:top w:val="single" w:sz="4" w:space="8" w:color="${houseColors.rule}" /></w:pBdr><w:spacing w:before="360" w:after="60" />`,
    rPr: `${sans}<w:b /><w:bCs /><w:caps />${size(8)}${color(houseColors.accent)}` }),
  paragraphStyle("Abstract", "Abstract", { next: "BodyText", custom: true,
    pPr: `<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="8" w:color="${houseColors.rule}" /></w:pBdr><w:spacing w:before="0" w:after="360" />`, rPr: size(10) }),
  paragraphStyle("Heading1", "heading 1", { next: "BodyText", link: "Heading1Char", pPr: '<w:keepNext /><w:keepLines /><w:spacing w:before="360" w:after="120" /><w:outlineLvl w:val="0" />',
    rPr: `${sans}<w:b /><w:bCs />${size(13)}${color(houseColors.accent)}` }),
  paragraphStyle("Heading2", "heading 2", { next: "BodyText", link: "Heading2Char", pPr: '<w:keepNext /><w:keepLines /><w:spacing w:before="280" w:after="100" /><w:outlineLvl w:val="1" />',
    rPr: `${sans}<w:b /><w:bCs />${size(11)}${color(houseColors.ink)}` }),
  paragraphStyle("Heading3", "heading 3", { next: "BodyText", link: "Heading3Char", pPr: '<w:keepNext /><w:keepLines /><w:spacing w:before="220" w:after="80" /><w:outlineLvl w:val="2" />',
    rPr: `${sans}<w:b /><w:bCs /><w:i /><w:iCs />${size(11)}${color(houseColors.ink)}` }),
  paragraphStyle("Caption", "caption", { link: "CaptionChar", pPr: '<w:spacing w:before="80" w:after="200" />', rPr: `${size(9)}${color(houseColors.ink)}` }),
  // A table's caption sits above it and stays on its page; a figure's sits below the image.
  paragraphStyle("TableCaption", "Table Caption", { basedOn: "Caption", custom: true, pPr: '<w:keepNext /><w:spacing w:before="240" w:after="80" />' }),
  paragraphStyle("ImageCaption", "Image Caption", { basedOn: "Caption", custom: true, pPr: '<w:spacing w:before="80" w:after="240" />' }),
  paragraphStyle("TableText", "Table Text", { custom: true, pPr: '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto" />', rPr: size(10) }),
  paragraphStyle("Bibliography", "Bibliography", { pPr: '<w:spacing w:before="0" w:after="100" /><w:ind w:left="360" w:hanging="360" />', rPr: size(10) }),
  paragraphStyle("FootnoteText", "footnote text", { next: "FootnoteText", pPr: '<w:spacing w:before="0" w:after="60" w:line="240" w:lineRule="auto" />', rPr: size(9) }),
];

const tableBorder = (side: string) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="${houseColors.muted}" />`;

/**
 * Tables with a clear grid, like the editor's: a thin rule around every cell, and a bold, lightly shaded
 * header row. Word repeats the header row on each page.
 */
const wordTableStyle = '<w:style w:type="table" w:default="1" w:styleId="Table"><w:name w:val="Table" /><w:basedOn w:val="TableNormal" /><w:uiPriority w:val="59" /><w:qFormat />'
  + `<w:tblPr><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(tableBorder).join("")}</w:tblBorders>`
  + '<w:tblCellMar><w:top w:w="60" w:type="dxa" /><w:left w:w="100" w:type="dxa" /><w:bottom w:w="60" w:type="dxa" /><w:right w:w="100" w:type="dxa" /></w:tblCellMar></w:tblPr>'
  + `<w:tblStylePr w:type="firstRow"><w:rPr><w:b /><w:bCs /></w:rPr><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${houseColors.headerFill}" /></w:tcPr></w:tblStylePr>`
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

/** Applies the house style (unless the profile brings a reference document) and styled text to a Word export. */
export function styleWordDocument(docx: Uint8Array, { runStyles, house }: { runStyles: Map<string, RunLook>; house: boolean }) {
  if (!house && !runStyles.size) return docx;
  const members = unzipSync(docx);
  const xml = members["word/styles.xml"];
  if (!xml) throw new Error("The Word export has no styles.");
  let styles = strFromU8(xml);
  if (house) {
    styles = styles.replace(/<w:rPrDefault>[\s\S]*?<\/w:rPrDefault>/u, (block) => block
      .replace(/<w:rFonts\b[^>]*\/>/u, serif).replace(/<w:sz w:val="\d+" \/>/u, '<w:sz w:val="22" />').replace(/<w:szCs w:val="\d+" \/>/u, '<w:szCs w:val="22" />'))
      .replace(/<w:pPrDefault>[\s\S]*?<\/w:pPrDefault>/u, '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto" /></w:pPr></w:pPrDefault>');
    for (const definition of wordHouseStyles) {
      const id = /w:styleId="([^"]+)"/u.exec(definition)?.[1] ?? "";
      styles = replaceStyle(styles, id, definition);
    }
    styles = replaceStyle(styles, "Table", wordTableStyle);
    styles = replaceStyle(styles, "Hyperlink", `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink" /><w:basedOn w:val="BodyTextChar" /><w:rPr>${color(houseColors.accent)}</w:rPr></w:style>`);
  }
  members["word/styles.xml"] = strToU8(addRunStyles(styles, runStyles));
  const document = members["word/document.xml"];
  if (house && document) members["word/document.xml"] = strToU8(compactTableText(strFromU8(document)));
  return zipSync(members);
}
