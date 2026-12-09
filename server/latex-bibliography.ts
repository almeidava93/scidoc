import { Cite } from "@citation-js/core";
import "@citation-js/plugin-csl";
import "@citation-js/plugin-bibtex";
import type { CitationStyle, Reference } from "../shared/manuscript.ts";

export type LatexCitations = "biblatex" | "natbib";

/**
 * Gives every reference a key that BibTeX, Biber, and citation-js all accept (letters, digits, underscores). SciDoc IDs such as
 * `doi:10.1234/abc` or `pmid:123` contain characters that citation-js replaces with a generated label,
 * which would silently break the link between `\cite{…}` and the `.bib` entry.
 */
export function bibliographyKeys(references: Reference[]) {
  const keys = new Map<string, string>();
  const used = new Set<string>();
  for (const { id } of references) {
    const safe = id.normalize("NFKD").replace(/[^A-Za-z0-9_]+/gu, "_").replace(/^_+|_+$/gu, "");
    const base = /^[A-Za-z]/u.test(safe) ? safe : `ref_${safe}`.replace(/_$/u, "");
    let key = base;
    for (let suffix = 2; used.has(key.toLowerCase()); suffix += 1) key = `${base}_${suffix}`;
    used.add(key.toLowerCase());
    keys.set(id, key);
  }
  return keys;
}

export function bibliographyFile(references: Reference[], keys: Map<string, string>, mode: LatexCitations) {
  const entries = references.map((reference) => {
    const key = keys.get(reference.id);
    if (!key) throw new Error(`Could not prepare reference "${reference.id}" for LaTeX.`);
    return { ...reference, id: key, "citation-key": key };
  });
  const output: string = new Cite(entries).format(mode === "biblatex" ? "biblatex" : "bibtex");
  for (const key of keys.values()) {
    if (!output.includes(`{${key},`)) throw new Error(`Could not write citation key "${key}" to references.bib.`);
  }
  return output;
}

// Styles from the standard TeX Live distribution, chosen to match each built-in CSL style.
const biblatexStyles: Record<CitationStyle, string> = {
  apa: "apa",
  vancouver: "vancouver",
  "american-medical-association": "numeric-comp",
  ieee: "ieee",
  nature: "nature",
  "american-chemical-society": "chem-acs",
  "elsevier-harvard": "authoryear",
  "chicago-author-date": "chicago-authordate",
  "modern-language-association": "mla",
};

const natbibStyles: Record<CitationStyle, string> = {
  apa: "apalike",
  vancouver: "unsrtnat",
  "american-medical-association": "unsrtnat",
  ieee: "IEEEtran",
  nature: "unsrtnat",
  "american-chemical-society": "unsrtnat",
  "elsevier-harvard": "plainnat",
  "chicago-author-date": "plainnat",
  "modern-language-association": "plainnat",
};

/** Picks a LaTeX bibliography style for a built-in style, or from a custom CSL file's citation format. */
export function latexBibliographyStyle(mode: LatexCitations, style: CitationStyle, customCsl?: string) {
  if (customCsl !== undefined) {
    const declared = /citation-format="([a-z-]+)"/u.exec(customCsl)?.[1];
    const numeric = declared ? ["numeric", "label"].includes(declared) : customCsl.includes('variable="citation-number"');
    if (mode === "biblatex") return numeric ? "numeric-comp" : "authoryear";
    return numeric ? "unsrtnat" : "plainnat";
  }
  return (mode === "biblatex" ? biblatexStyles : natbibStyles)[style];
}
