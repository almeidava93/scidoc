import { posix } from "node:path";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { type DocumentFont, type DocumentStyle, documentStyleSchema } from "../shared/document-style.ts";
import { fontPackages, type FrontMatterKind, type LatexStyleKit, type LatexStyleSettings, latexStyleSettingsSchema } from "../shared/latex-style.ts";
import type { CitationStyle } from "../shared/manuscript.ts";

/** Loading a journal's or conference's LaTeX style from the files its authors get, and measuring what it does. */

const styleFiles = /\.(?:sty|cls|bst|bbx|cbx|lbx|def|cfg|clo|fd|tex|png|jpe?g|pdf|eps|txt|md)$/iu;
/** Names the export writes itself. */
const reserved = /^(?:main\..*|references\..*|figures\/.*)$/iu;
const decode = (bytes: Uint8Array) => strFromU8(bytes, true);
const withoutComments = (tex: string) => tex.replace(/(?<!\\)%.*$/gmu, "");
const nameOf = (file: string) => file.replace(/\.[^.]+$/u, "");

/** Reads an uploaded ZIP, keeping only files LaTeX could use, and refuses unsafe or oversized ones. */
export function readStyleFiles(zip: Uint8Array) {
  let expanded = 0;
  let count = 0;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(zip, { filter: (file) => {
      count++;
      if (count > 500) throw new Error("Choose a ZIP with fewer than 500 files.");
      const path = file.name.replaceAll("\\", "/");
      if (path.startsWith("/") || /^[A-Za-z]:/u.test(path) || path.split("/").includes("..")) throw new Error("The ZIP contains an unsafe file path.");
      if (path.endsWith("/") || path.split("/").some((part) => part.startsWith(".") || part === "__MACOSX") || !styleFiles.test(path)) return false;
      expanded += file.originalSize;
      if (expanded > 20 * 1024 * 1024) throw new Error("The style files are too large. Choose a ZIP under 20 MiB when expanded.");
      return true;
    } });
  } catch (reason) {
    if (reason instanceof Error && /ZIP/u.test(reason.message)) throw reason;
    throw new Error("The style files could not be read. Choose the ZIP the journal or conference provides.");
  }
  if (Object.values(entries).reduce((sum, bytes) => sum + bytes.length, 0) > 20 * 1024 * 1024) throw new Error("The style files are too large. Choose a ZIP under 20 MiB when expanded.");
  const files = new Map(Object.entries(entries).map(([name, bytes]) => [name.replaceAll("\\", "/"), bytes]));
  if (![...files.keys()].some((name) => /\.(?:sty|cls)$/iu.test(name))) throw new Error("The ZIP has no .sty or .cls file. Choose the LaTeX style files the journal or conference provides.");
  return files;
}

/** The kept files as one ZIP, for the workspace. */
export const packStyleFiles = (files: Map<string, Uint8Array>) => zipSync(Object.fromEntries(files), { level: 6 });

/**
 * The files as LaTeX needs them, next to main.tex: the main file's folder, with styles from other folders added when
 * their names are free. Their contents are never changed.
 */
export function placeStyleFiles(files: Map<string, Uint8Array>, main: string) {
  const path = [...files.keys()].sort((a, b) => a.length - b.length).find((name) => posix.basename(name) === main);
  if (!path) throw new Error(`The uploaded style files no longer include ${main}. Upload them again.`);
  const folder = posix.dirname(path);
  const placed = new Map<string, Uint8Array>();
  const place = (name: string, bytes: Uint8Array) => { if (!reserved.test(name) && !placed.has(name)) placed.set(name, bytes); };
  for (const [name, bytes] of files) {
    if (folder === ".") place(name, bytes);
    else if (name.startsWith(`${folder}/`)) place(name.slice(folder.length + 1), bytes);
  }
  for (const [name, bytes] of files) if (/\.(?:sty|cls|bst|bbx|cbx|def|cfg|clo|fd)$/iu.test(name)) place(posix.basename(name), bytes);
  return placed;
}

function frontMatterOf(documentClass: string): FrontMatterKind {
  if (/^IEEEtran/iu.test(documentClass)) return "ieee";
  if (/^(?:elsarticle|cas-[sd]c)$/iu.test(documentClass)) return "elsevier";
  return /^llncs$/iu.test(documentClass) ? "springer" : "article";
}

/**
 * Finds options that go one at a time: each creates the same command, which nothing else does and the style then uses.
 * With none of them the command is missing, and with two LaTeX stops because it exists already.
 */
function exclusiveOptions(source: string) {
  const bodies: { option: string; body: string }[] = [];
  let rest = "";
  let last = 0;
  for (const match of source.matchAll(/\\DeclareOptionX?\s*\{([A-Za-z0-9_-]+)\}\s*\{/gu)) {
    const start = match.index + match[0].length;
    if (match.index < last) continue;
    let end = start;
    for (let depth = 1; end < source.length; end++) {
      if (source[end] === "\\") end++;
      else if (source[end] === "{") depth++;
      else if (source[end] === "}" && --depth === 0) break;
    }
    bodies.push({ option: match[1], body: source.slice(start, end) });
    rest += source.slice(last, match.index);
    last = end + 1;
  }
  rest += source.slice(last);
  const creators = new Map<string, Set<string>>();
  for (const { option, body } of bodies) {
    for (const [, command] of body.matchAll(/\\newcommand\*?\s*\{?\\([A-Za-z@]+)/gu)) creators.set(command, (creators.get(command) ?? new Set()).add(option));
  }
  const groups = [...creators].filter(([command, options]) => options.size > 1
    && new RegExp(`\\\\${command}(?![A-Za-z@])`, "u").test(rest)
    && !new RegExp(`\\\\(?:def|gdef|let|newcommand\\*?|providecommand\\*?)\\s*\\{?\\\\${command}(?![A-Za-z@])`, "u").test(rest)).map(([, options]) => [...options]);
  // An option belongs to one group, and one that the style chooses itself needs no choice.
  const byDefault = [...rest.matchAll(/\\ExecuteOptions\s*\{([^}]*)\}/gu)].flatMap(([, options]) => options.split(",").map((each) => each.trim()));
  return groups.filter((group, index) => !group.some((option) => byDefault.includes(option) || groups.slice(0, index).some((other) => other.includes(option))));
}

/** The chosen options, plus the usual one of each group that the style can't do without. */
function completeOptions(source: string, options: string) {
  const given = options.split(",").map((option) => option.trim()).filter(Boolean);
  return [...given, ...exclusiveOptions(source).filter((group) => !group.some((option) => given.includes(option))).map(([usual]) => usual)].join(",");
}

/** Finds the styles in the files, and how the kit's own example loads them. */
export function inspectStyleFiles(files: Map<string, Uint8Array>): LatexStyleKit {
  const examples = [...files].filter(([name]) => /\.tex$/iu.test(name)).map(([, bytes]) => withoutComments(decode(bytes)))
    .filter((tex) => tex.includes("\\documentclass"));
  const list = (options?: string) => (options ?? "").split(",").map((option) => option.trim()).filter(Boolean).join(",");
  const found = [...files].filter(([name]) => /\.(?:sty|cls)$/iu.test(name)).flatMap(([path, bytes]) => {
    const main = posix.basename(path);
    const name = nameOf(main);
    const isClass = /\.cls$/iu.test(main);
    let used = 0;
    let options = "";
    let documentClass = isClass ? name : "article";
    let classOptions = "";
    for (const tex of examples) {
      const [, exampleOptions, exampleClass] = /\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/u.exec(tex) ?? [];
      if (isClass) {
        if (exampleClass?.trim() !== name) continue;
        used = 2;
        options = list(exampleOptions);
        break;
      }
      const load = [...tex.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/gu)]
        .find(([, , packages]) => packages.split(",").some((each) => each.trim() === name));
      if (!load) continue;
      used = 1;
      options = list(load[1]);
      documentClass = exampleClass?.trim() || "article";
      classOptions = list(exampleOptions);
      break;
    }
    const source = withoutComments(decode(bytes));
    const declared = [...source.matchAll(/\\DeclareOptionX?\s*\{([A-Za-z0-9_-]+)\}/gu)].map(([, option]) => option);
    const oneOf = exclusiveOptions(source);
    options = completeOptions(source, options);
    const takesOptions = /\\(?:DeclareOption|ProcessOptions|ProcessKey|DeclareKeys|ProcessPgf|CurrentOption|LoadClassWithOptions)/u.test(source);
    // Some styles mark the final version with a command, which their example shows, often commented out.
    const finalCommand = /\\(?:def|gdef|newcommand|renewcommand|let)\s*\{?\\([A-Za-z]{0,40}(?:finalcopy|finalversion|cameraready))\}?\s*(?=[{=%\n])/u.exec(source)?.[1];
    // Font packages come from the example. Without one, old styles say in their comments how to load them.
    const loading = examples.length ? examples.join("\n") : /\\rmdefault\b/u.test(source) ? "" : decode(bytes);
    const loaded = new Set([...loading.matchAll(/\\usepackage\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/gu)].flatMap(([, packages]) => packages.split(",").map((each) => each.trim())));
    const fonts = fontPackages.filter((each) => loaded.has(each));
    const settings = latexStyleSettingsSchema.safeParse({ main, options, documentClass, classOptions, ...(fonts.length && { fonts }),
      ...(finalCommand && examples.some((tex) => new RegExp(`\\\\${finalCommand}(?![A-Za-z])`, "u").test(tex)) && { finalCommand }),
      frontMatter: frontMatterOf(documentClass), twoColumn: /\btwocolumn\b/u.test(classOptions) });
    // A name with a year is the event's own style, rather than a package shipped along with it.
    return settings.success ? [{ settings: settings.data, options: [...new Set(declared)], oneOf, takesOptions, finalCommand, rank: used * 4 + (/\d{2}/u.test(name) ? 2 : 0) + (isClass ? 1 : 0) }] : [];
  }).sort((a, b) => b.rank - a.rank);
  if (!found.length) throw new Error("The names of the .sty and .cls files contain characters SciDoc can't use.");
  const notes = [
    ...([...files.keys()].some((name) => /checklist/iu.test(posix.basename(name)))
      ? ["The style files include a checklist. SciDoc doesn't add it, so check whether your submission needs it."] : []),
    ...(examples.length ? [] : ["These files came without the journal's example paper, which shows how to load them. If you have the full ZIP, import that instead."]),
  ];
  return { styles: found.map(({ rank, ...style }) => style), notes };
}

/** Fonts that older styles ask for by a name XeTeX doesn't know, with the matching font it does. */
const legacyFonts: [family: string, font: string, mentions: RegExp][] = [
  ["ptm", "texgyretermes", /\bptm\b|\{times\}|mathptm|IEEEtran/u],
  ["phv", "texgyreheros", /\bphv\b|\{times\}|helvet|IEEEtran/u],
  ["pcr", "texgyrecursor", /\bpcr\b|\{times\}|courier|IEEEtran/u],
  ["ppl", "texgyrepagella", /\bppl\b|mathpa|\{palatino\}/u],
  ["pbk", "texgyrebonum", /\bpbk\b|bookman/u],
  ["pnc", "texgyreschola", /\bpnc\b|newcent/u],
];

function fontPreamble(files: Map<string, Uint8Array>, { main, documentClass, fonts: packages = [] }: LatexStyleSettings) {
  const source = [`{${documentClass}} {${main}} ${packages.map((each) => `{${each}}`).join(" ")}`, ...[...files].filter(([name]) => /\.(?:sty|cls|def|cfg|clo)$/iu.test(name)).map(([, bytes]) => withoutComments(decode(bytes)))].join("\n");
  const fonts = legacyFonts.filter(([, , mentions]) => mentions.test(source));
  const shapes = [["m", "n", "regular", ""], ["m", "it", "italic", ""], ["m", "sc", "regular", "+smcp;"], ["b", "n", "bold", ""], ["b", "it", "bolditalic", ""], ["b", "sc", "bold", "+smcp;"]];
  if (!fonts.length) return "";
  return [
    "% The style names its fonts as pdfLaTeX does. This gives XeTeX the same designs under the same names.",
    "\\ifdefined\\XeTeXversion",
    ...fonts.flatMap(([family, font]) => [
      `  \\DeclareFontFamily{TU}{${family}}{}`,
      ...shapes.map(([series, shape, file, features]) => `  \\DeclareFontShape{TU}{${family}}{${series}}{${shape}}{<->"[${font}-${file}.otf]:${features}\\UnicodeFontTeXLigatures"}{}`),
      ...["m", "b"].map((series) => `  \\DeclareFontShape{TU}{${family}}{${series}}{sl}{<->ssub*${family}/${series}/it}{}`),
      ...["n", "it", "sl", "sc"].map((shape) => `  \\DeclareFontShape{TU}{${family}}{bx}{${shape}}{<->ssub*${family}/b/${shape}}{}`),
    ]),
    "\\fi",
  ].join("\n");
}

const numericStyles = new Set<CitationStyle>(["vancouver", "american-medical-association", "ieee", "nature", "american-chemical-society"]);

/** The class and style, exactly as the journal's own example loads them. */
export function styleOpening(files: Map<string, Uint8Array>, settings: LatexStyleSettings, citationStyle?: CitationStyle) {
  const options = (value: string) => value ? `[${value}]` : "";
  const isClass = settings.main.endsWith(".cls");
  // A style saved with a needed choice missing still exports.
  const source = [...files].find(([name]) => posix.basename(name) === settings.main)?.[1];
  const chosen = source ? completeOptions(withoutComments(decode(source)), settings.options) : settings.options;
  return [
    ...[fontPreamble(files, settings)].filter(Boolean),
    ...(!isClass && citationStyle && numericStyles.has(citationStyle) ? ["\\PassOptionsToPackage{numbers,compress}{natbib}"] : []),
    isClass ? `\\documentclass${options(chosen)}{${nameOf(settings.main)}}` : `\\documentclass${options(settings.classOptions)}{${settings.documentClass}}`,
    ...(isClass ? [] : [`\\usepackage${options(chosen)}{${nameOf(settings.main)}}`]),
    ...(settings.fonts?.length ? [`\\usepackage{${settings.fonts.join(",")}}`] : []),
    ...(settings.finalCommand ? [`\\${settings.finalCommand}`] : []),
  ].join("\n");
}

/** The kit's BibTeX style, or the one that suits the class or the manuscript's citation style. */
export function styleBibliography(files: Map<string, Uint8Array>, { main, documentClass }: LatexStyleSettings, citationStyle: CitationStyle) {
  const kit = [...files.keys()].filter((name) => /\.bst$/iu.test(name)).map((name) => nameOf(posix.basename(name)));
  const numeric = numericStyles.has(citationStyle);
  const own = kit.find((name) => name === nameOf(main)) ?? (kit.length === 1 ? kit[0] : undefined);
  if (own && /^[A-Za-z0-9_.-]+$/u.test(own)) return own;
  if (/^IEEEtran/iu.test(documentClass)) return "IEEEtran";
  if (documentClass === "elsarticle") return numeric ? "elsarticle-num" : "elsarticle-harv";
  if (documentClass === "llncs") return "splncs04";
  const usesNatbib = [...files].some(([name, bytes]) => /\.(?:sty|cls)$/iu.test(name) && /\\(?:RequirePackage|usepackage|LoadClass)[^\n]*natbib/u.test(withoutComments(decode(bytes))));
  return usesNatbib ? numeric ? "unsrtnat" : "plainnat" : numeric ? "unsrt" : "plain";
}

/**
 * The Pandoc template around an imported style. Unlike Pandoc's own, it changes nothing the style sets: no paragraph
 * spacing, fonts, margins, or line-breaking settings, only the commands the text needs.
 */
export const styleTemplate = (opening: string) => String.raw`${opening.replaceAll("$", "$$")}
\usepackage{iftex}
\ifPDFTeX
  \usepackage[utf8]{inputenc}
  \usepackage[T1]{fontenc}
  \usepackage{textcomp}
\else
  \renewcommand{\encodingdefault}{TU}
\fi
\usepackage{amsmath,amssymb}
\usepackage{xcolor}
$if(babel-lang)$
\usepackage[$babel-lang$,shorthands=off]{babel}
$endif$
$if(highlighting-macros)$
$highlighting-macros$
$endif$
$if(tables)$
\usepackage{longtable,booktabs,array,multirow,calc}
\newcounter{none}
$endif$
$if(graphics)$
\usepackage{graphicx}
\makeatletter
\newsavebox\pandoc@box
\newcommand*\pandocbounded[1]{% scales an image down to fit the text
  \sbox\pandoc@box{#1}%
  \Gscale@div\@tempa{\textheight}{\dimexpr\ht\pandoc@box+\dp\pandoc@box\relax}%
  \Gscale@div\@tempb{\linewidth}{\wd\pandoc@box}%
  \ifdim\@tempb\p@<\@tempa\p@\let\@tempa\@tempb\fi
  \ifdim\@tempa\p@<\p@\scalebox{\@tempa}{\usebox\pandoc@box}\else\usebox{\pandoc@box}\fi}
\makeatother
$endif$
$if(strikeout)$
\usepackage{soul}
$endif$
$for(header-includes)$
$header-includes$
$endfor$
\makeatletter
% Without natbib, the style's own \cite does the work.
\@ifpackageloaded{natbib}{}{%
  \providecommand{\citep}[2][]{\if\relax\detokenize{#1}\relax\cite{#2}\else\cite[#1]{#2}\fi}%
  \providecommand{\citealp}{\citep}%
  \providecommand{\citetext}[1]{#1}}
\@ifpackageloaded{hyperref}{}{\usepackage{hyperref}\hypersetup{hidelinks}}
\makeatother
\providecommand{\tightlist}{\setlength{\itemsep}{0pt}\setlength{\parskip}{0pt}}
$if(title-meta)$
\hypersetup{pdftitle={$title-meta$}}
$endif$

\begin{document}

$body$

$if(scidoc-cites)$
\bibliographystyle{$biblio-style$}
\bibliography{references}
$endif$

\end{document}
`;

// Measuring -----------------------------------------------------------------------------------------------------------

/** Stand-ins in the sample manuscript, swapped for commands that report how the style sets them. */
export const probeWords = { title: "Scidocprobetitle", author: "Scidocprobeauthor", abstract: "Scidocprobeabstract" };

const lengths = ["paperwidth", "paperheight", "textwidth", "textheight", "oddsidemargin", "topmargin", "headheight", "headsep", "footskip", "columnwidth",
  "columnsep", "parindent", "parskip", "abovecaptionskip", "belowcaptionskip", "textfloatsep", "leftmargini", "abovedisplayskip", "baselineskip", "emergencystretch"];

const probeCommands = String.raw`\makeatletter
\newcommand{\scidocreport}[2]{\typeout{SCIDOCPROBE #1=#2}}
\DeclareRobustCommand{\scidocprobe}[1]{\scidocreport{#1.size}{\f@size}\scidocreport{#1.leading}{\the\baselineskip}\scidocreport{#1.family}{\f@family}\scidocreport{#1.series}{\f@series}\scidocreport{#1.shape}{\f@shape}\scidocreport{#1.left}{\the\leftskip}\scidocreport{#1.right}{\the\rightskip}#1}
\providecommand{\texorpdfstring}[2]{#1}
\makeatother
`;

const probeBody = String.raw`
\section{\texorpdfstring{\scidocprobe{h1}}{h1}}
Text \scidocprobe{body}.
\makeatletter
${lengths.map((name) => `\\scidocreport{${name}}{\\the\\${name}}`).join("\n")}
\scidocreport{columns}{\if@twocolumn 2\else 1\fi}
\makeatother
\subsection{\texorpdfstring{\scidocprobe{h2}}{h2}}
Text.
\subsubsection{\texorpdfstring{\scidocprobe{h3}}{h3}}
Text.\footnote{\scidocprobe{footnote}}
\begin{figure}[ht]\centering\rule{1cm}{1cm}\caption{\scidocprobe{figurecaption}}\end{figure}
\begin{table}[ht]\caption{\scidocprobe{tablecaption}}\centering\begin{tabular}{l}\scidocprobe{table}\end{tabular}\end{table}
`;

/** Adds the measuring commands to a document. */
export function addProbes(tex: string) {
  let probed = tex;
  for (const [name, word] of Object.entries(probeWords)) probed = probed.replaceAll(word, `\\scidocprobe{${name}}`);
  // The title also labels the PDF, where commands don't belong.
  probed = probed.replace(/^\\hypersetup\{pdftitle=.*$/gmu, "");
  const end = probed.search(/^\\bibliographystyle\{|^\\end\{document\}/mu);
  return `${probed.slice(0, end)}${probeBody}${probed.slice(end)}`.replace("\\begin{document}", () => `${probeCommands}\\begin{document}`);
}

export function readProbes(log: string) {
  const values = new Map<string, string>();
  // TeX wraps log lines at 79 characters.
  for (const [, name, value] of log.replace(/(?<=^.{79})\r?\n/gmu, "").matchAll(/^SCIDOCPROBE ([a-z0-9.]+)=(.*)$/gmu)) if (!values.has(name)) values.set(name, value.trim());
  return values;
}

const measureNames: Record<string, string> = { h1: "level 1 headings", h2: "level 2 headings", h3: "level 3 headings", body: "body text", title: "the title", author: "the authors",
  abstract: "the abstract", figurecaption: "figure captions", tablecaption: "table captions", footnote: "footnotes", table: "table text" };

export function compareProbes(alone: Map<string, string>, exported: Map<string, string>) {
  const differences: string[] = [];
  for (const [name, value] of alone) {
    if (exported.get(name) === value) continue;
    const [part, property] = name.split(".");
    differences.push(`${property ? `The ${property} of ${measureNames[part] ?? part}` : `\\${part}`} is ${exported.get(name) ?? "missing"} instead of ${value}.`);
  }
  return differences;
}

/** Problems that don't stop LaTeX but would change what readers see. */
export function logProblems(log: string) {
  const text = log.replace(/(?<=^.{79})\r?\n/gmu, "");
  const unique = (pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map(([, value]) => value))];
  const fonts = unique(/Font shape `([^']+)' undefined/gu).filter((shape) => !/\/(?:sc|scit|scsl|ui)$/u.test(shape));
  const characters = unique(/Missing character: There is no (\S+)/gu);
  const wide = Math.max(0, ...unique(/Overfull \\hbox \(([\d.]+)pt too wide\)/gu).map(Number));
  return [
    ...(fonts.length ? [`Fonts replaced by another: ${fonts.join(", ")}.`] : []),
    ...(characters.length ? [`Characters the font doesn't have: ${characters.slice(0, 10).join(" ")}.`] : []),
    ...(/(?:Citation|Reference) `[^']*'[^\n]*undefined/u.test(text) ? ["Some citations or cross-references have no target."] : []),
    ...(/Float too large for page/u.test(text) ? ["A table or figure is taller than the page, so part of it is cut off."] : []),
    // TeX lets a word it can't hyphenate stick out a little. Beyond that, it shows.
    ...(wide > 20 ? [`Some text or a table runs ${(wide / 72.27 * 2.54).toFixed(1)} cm past the margin.`] : []),
  ];
}

/** The nearest document style, for the editor and Word. */
export function approximateStyle(values: Map<string, string>): DocumentStyle {
  const points = (name: string) => Number.parseFloat(values.get(name) ?? "") || 0;
  const cm = (tex: number) => Math.min(5, Math.max(1, Math.round(tex / 72.27 * 2.54 * 100) / 100));
  const fontOf = (part: string): DocumentFont => {
    const family = values.get(`${part}.family`) ?? "";
    if (/^(?:phv|qhv|lmss|cmss)/u.test(family)) return "arial";
    if (/^(?:ppl|qpl)/u.test(family)) return "palatino";
    return /^(?:lm|cm)/u.test(family) ? "latin-modern" : "times";
  };
  const size = points("body.size") || 10;
  const width = points("paperwidth");
  const paper = Math.abs(width - 614.295) < 3 ? "letter" as const : "a4" as const;
  const top = 72.27 + points("topmargin") + points("headheight") + points("headsep");
  const heading = (part: string) => {
    const shape = values.get(`${part}.shape`) ?? "";
    const centered = /fil/u.test(values.get(`${part}.left`) ?? "") && /fil/u.test(values.get(`${part}.right`) ?? "");
    return { size: Math.min(24, Math.max(8, Math.round((points(`${part}.size`) || size) * 2) / 2)), bold: /^(?:b|sb|eb)/u.test(values.get(`${part}.series`) ?? ""),
      italic: /^(?:it|sl|scit)/u.test(shape), smallCaps: /^sc/u.test(shape), align: centered ? "center" as const : "left" as const };
  };
  return documentStyleSchema.parse({
    bodyFont: fontOf("body"), headingFont: fontOf("h1"), fontSize: size < 10.5 ? 10 : size < 11.5 ? 11 : 12,
    lineSpacing: Math.min(3, Math.max(1, Math.round(points("body.leading") / (size * 1.2) * 100) / 100)), paper,
    margin: { top: cm(top), bottom: cm(points("paperheight") - top - points("textheight")), sides: cm((width - points("textwidth")) / 2) },
    headings: [heading("h1"), heading("h2"), heading("h3")],
    headingColor: "#000000", subheadingColor: "#000000", linkColor: "#000000", tableHeaderColor: "#ffffff",
  });
}
