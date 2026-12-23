import { z } from "zod";
import type { DocumentStyle } from "./document-style.ts";

/**
 * A journal's or conference's own LaTeX style. The profile keeps the uploaded files as one ZIP (`latexStyle`), and
 * these settings say how to load them. PDF and LaTeX exports use the files as they are.
 */
const optionList = z.string().trim().max(200).regex(/^[A-Za-z0-9=.,_ -]*$/u);
const macroName = z.string().regex(/^[A-Za-z0-9_-]{1,60}$/u);

/** How a style takes the title, authors, and abstract. */
export const frontMatterKinds = { article: "Standard", ieee: "IEEE", elsevier: "Elsevier", springer: "Springer LNCS" } as const;
export type FrontMatterKind = keyof typeof frontMatterKinds;

/** Packages that only choose fonts. Many conferences' examples load one beside the style. */
export const fontPackages = ["times", "mathptmx", "helvet", "courier", "palatino", "mathpazo", "bookman", "newcent"] as const;

export const latexStyleSettingsSchema = z.strictObject({
  /** The class or package to load, from the uploaded files. */
  main: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(?:sty|cls)$/u),
  options: optionList.default(""),
  /** The class under a package, such as article, and its options. */
  documentClass: macroName.default("article"),
  classOptions: optionList.default(""),
  frontMatter: z.enum(Object.keys(frontMatterKinds) as [FrontMatterKind, ...FrontMatterKind[]]).default("article"),
  twoColumn: z.boolean().default(false),
  /** The font packages the kit's example loads with the style. */
  fonts: z.array(z.enum(fontPackages)).max(fontPackages.length).optional(),
  /** A command that marks the final version, such as iclrfinalcopy, in styles that have one instead of an option. */
  finalCommand: z.string().regex(/^[A-Za-z]{0,40}(?:finalcopy|finalversion|cameraready)$/u).optional(),
});
export type LatexStyleSettings = z.infer<typeof latexStyleSettingsSchema>;

/** What SciDoc found in the uploaded files. */
export type LatexStyleKit = {
  /** Classes and packages that could be the style, likeliest first, with the settings SciDoc suggests and what each lets authors choose. */
  styles: {
    settings: LatexStyleSettings;
    /** The options it declares. */
    options: string[];
    /** Options of which the style needs exactly one, such as the tracks of a conference, with its first as the usual one. */
    oneOf: string[][];
    /** Whether it reads options at all, declared in a way SciDoc can list or not. */
    takesOptions: boolean;
    finalCommand?: string;
  }[];
  notes: string[];
};

/** The result of exporting a sample with the style and measuring it against the style on its own. */
export type LatexStyleReport = {
  /** The same measurements, no replaced fonts, and nothing missing. */
  matches: boolean;
  /** How many settings were compared. */
  compared: number;
  problems: string[];
  notes: string[];
  /** The closest settings for the editor and Word. */
  style: DocumentStyle;
  twoColumn: boolean;
};
