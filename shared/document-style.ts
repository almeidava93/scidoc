import { z } from "zod";

/**
 * How a manuscript looks: one set of settings that the editor, Word, LaTeX, and PDF all follow. It is kept in
 * a journal profile; a profile without one uses the house style for exports and SciDoc's standard editor look.
 */
const color = z.string().regex(/^#[0-9a-f]{6}$/iu);

/**
 * Fonts every output can show: `css` for the editor, `word` for Word, and for LaTeX the OpenType files that
 * XeTeX loads (`tex`, and `math` to go with it) and the family pdfLaTeX uses (`nfss`).
 */
export const documentFonts = {
  palatino: { label: "Palatino", css: '"TeX Gyre Pagella", "Palatino Linotype", Palatino, "Book Antiqua", serif', word: "Palatino Linotype",
    tex: "texgyrepagella", math: "texgyrepagella-math.otf", nfss: "qpl" },
  times: { label: "Times", css: '"TeX Gyre Termes", "Times New Roman", Times, serif', word: "Times New Roman",
    tex: "texgyretermes", math: "texgyretermes-math.otf", nfss: "qtm" },
  "latin-modern": { label: "Latin Modern (Cambria in Word)", css: '"Latin Modern Roman", "CMU Serif", Cambria, Georgia, serif', word: "Cambria",
    tex: "lmroman10", math: "latinmodern-math.otf", nfss: "lmr" },
  arial: { label: "Arial", css: '"TeX Gyre Heros", Arial, Helvetica, sans-serif', word: "Arial",
    tex: "texgyreheros", math: "texgyrepagella-math.otf", nfss: "qhv" },
} as const;
export type DocumentFont = keyof typeof documentFonts;
const font = z.enum(Object.keys(documentFonts) as [DocumentFont, ...DocumentFont[]]);

/** Sizes LaTeX's article class supports, in points. */
export const bodySizes = [10, 11, 12] as const;

/** Paper sizes in millimetres. */
export const papers = {
  a4: { label: "A4", width: 210, height: 297 },
  letter: { label: "US Letter", width: 215.9, height: 279.4 },
} as const;

const centimetres = z.number().min(1).max(5);

/** How one level of headings looks. Its colour comes from the style's heading colours. */
const headingLookSchema = z.strictObject({
  /** In points, in half-point steps, as Word stores sizes. Left out, it follows the text size. */
  size: z.number().min(8).max(24).multipleOf(0.5).optional(),
  bold: z.boolean(),
  italic: z.boolean(),
  smallCaps: z.boolean(),
  align: z.enum(["left", "center"]),
});
export type HeadingLook = z.infer<typeof headingLookSchema>;
export type HeadingLooks = [HeadingLook, HeadingLook, HeadingLook];

export const documentStyleSchema = z.strictObject({
  bodyFont: font,
  headingFont: font,
  fontSize: z.union([z.literal(10), z.literal(11), z.literal(12)]),
  lineSpacing: z.number().min(1).max(3),
  paper: z.enum(["a4", "letter"]),
  /** In centimetres: one number for all four margins, or the top, bottom, and side margins. */
  margin: z.union([centimetres, z.strictObject({ top: centimetres, bottom: centimetres, sides: centimetres })]),
  /** Heading levels 1 to 3. Left out, they are bold, with the third also italic. */
  headings: z.tuple([headingLookSchema, headingLookSchema, headingLookSchema]).optional(),
  /** Main headings and the abstract's label. */
  headingColor: color,
  /** The title, subheadings, and captions. */
  subheadingColor: color,
  linkColor: color,
  tableHeaderColor: color,
});
export type DocumentStyle = z.infer<typeof documentStyleSchema>;

/** SciDoc's house style, which exports use when a profile sets no style. */
export const houseStyle: DocumentStyle = {
  bodyFont: "palatino", headingFont: "arial", fontSize: 11, lineSpacing: 1.15, paper: "a4", margin: 2.5,
  headingColor: "#24634c", subheadingColor: "#1f2321", linkColor: "#24634c", tableHeaderColor: "#eef2ef",
};

const black = { headingColor: "#000000", subheadingColor: "#000000", linkColor: "#000000" };

/** Styles to start from. */
export const stylePresets: { id: string; name: string; style: DocumentStyle }[] = [
  { id: "submission", name: "Double-spaced submission", style: { bodyFont: "times", headingFont: "times", fontSize: 12, lineSpacing: 2,
    paper: "letter", margin: 2.54, ...black, tableHeaderColor: "#f2f2f2" } },
  { id: "classic", name: "Classic LaTeX", style: { bodyFont: "latin-modern", headingFont: "latin-modern", fontSize: 10, lineSpacing: 1,
    paper: "a4", margin: 3.81, ...black, linkColor: "#1a4f8a", tableHeaderColor: "#f2f2f2" } },
  { id: "modern", name: "Modern sans", style: { bodyFont: "arial", headingFont: "arial", fontSize: 10, lineSpacing: 1.15,
    paper: "a4", margin: 2.5, headingColor: "#1a4f8a", subheadingColor: "#1f2933", linkColor: "#1a4f8a", tableHeaderColor: "#e8eff7" } },
];

/** The style's margins in centimetres. */
export function marginsOf({ margin }: DocumentStyle) {
  const { top, bottom, sides } = typeof margin === "number" ? { top: margin, bottom: margin, sides: margin } : margin;
  return { top, bottom, sides };
}

/** The look of heading levels 1 to 3. */
export function headingLooks({ headings }: DocumentStyle): HeadingLooks {
  const usual: HeadingLook = { bold: true, italic: false, smallCaps: false, align: "left" };
  return headings ?? [usual, usual, { ...usual, italic: true }];
}

/** The built-in style these settings match, if any. */
export function presetOf(style: DocumentStyle) {
  const settings = (of: DocumentStyle) => JSON.stringify([
    ...(Object.keys(houseStyle) as (keyof DocumentStyle)[]).filter((key) => key !== "margin").map((key) => of[key]),
    marginsOf(of), headingLooks(of).map(({ size, bold, italic, smallCaps, align }) => [size, bold, italic, smallCaps, align]),
  ]);
  return stylePresets.find((preset) => settings(preset.style) === settings(style));
}

/** CSS variables that give the editor's page this style; styles.css reads them on `.page.styled`. */
export function styleVariables(style: DocumentStyle): Record<string, string> {
  const margins = marginsOf(style);
  const headings = headingLooks(style).flatMap(({ size, bold, italic, smallCaps, align }, index) => Object.entries({
    size: size ? `${size}pt` : `${style.fontSize + (index === 0 ? 2 : 0)}pt`,
    weight: bold ? "700" : "400",
    slant: italic ? "italic" : "normal",
    caps: smallCaps ? "small-caps" : "normal",
    align,
  }).map(([name, value]) => [`--doc-h${index + 1}-${name}`, value]));
  return {
    ...Object.fromEntries(headings),
    "--doc-body-font": documentFonts[style.bodyFont].css,
    "--doc-heading-font": documentFonts[style.headingFont].css,
    "--doc-size": `${style.fontSize}pt`,
    // Single spacing in LaTeX is 1.2 times the font size.
    "--doc-line": String(Math.round(style.lineSpacing * 120) / 100),
    "--doc-paper-width": `${papers[style.paper].width}mm`,
    "--doc-paper-height": `${papers[style.paper].height}mm`,
    "--doc-margin-top": `${margins.top}cm`,
    "--doc-margin-bottom": `${margins.bottom}cm`,
    "--doc-margin-sides": `${margins.sides}cm`,
    "--doc-heading": style.headingColor,
    "--doc-subheading": style.subheadingColor,
    "--doc-link": style.linkColor,
    "--doc-table-header": style.tableHeaderColor,
  };
}
