import { plugins } from "@citation-js/core";
import "@citation-js/plugin-bibtex";
import "@citation-js/plugin-ris";
import { z } from "zod";
import type { Reference } from "../../shared/manuscript.ts";
import { pubmedId } from "../../shared/pubmed.ts";
import { duplicateReference } from "./references.ts";
import { parseNbib } from "./nbib.ts";
import { parseEndNoteXml } from "./endnote.ts";

const item = z.looseObject({
  id: z.union([z.string(), z.number()]).optional(),
  type: z.string().min(1),
  title: z.string().optional(),
  author: z.array(z.object({}).passthrough()).optional(),
  editor: z.array(z.object({}).passthrough()).optional(),
  DOI: z.string().optional(),
  URL: z.string().optional(),
});

function bibTeX(source: string, warnings: Set<string>) {
  const knownTypes = plugins.config.get("@bibtex").types.biblatex.source;
  const candidates = plugins.input.data(source, "@biblatex/text").filter(({ label, type }) => {
    if (!label.trim()) {
      warnings.add("Skipped an entry without a citation key.");
      return false;
    }
    if (!Object.hasOwn(knownTypes, type)) {
      warnings.add(`${label}: unsupported entry type @${type}.`);
      return false;
    }
    return true;
  });
  return candidates.length ? plugins.input.chain(candidates, {
    forceType: "@biblatex/entries+list", generateGraph: false, maxChainLength: 3, strict: true, target: "@csl/list+object",
  }) : [];
}

function recordsFrom(source: string, filename: string, warnings: Set<string>): unknown[] {
  const extension = filename.split(".").at(-1)?.toLowerCase();
  switch (extension) {
    case "bib":
    case "bibtex":
      return bibTeX(source, warnings);
    case "ris":
      return plugins.input.data(source, "@ris/file").map((entry) => plugins.input.data(entry, "@ris/record"));
    case "nbib":
      return parseNbib(source);
    case "xml":
      return parseEndNoteXml(source);
    case "json": {
      const value: unknown = JSON.parse(source);
      return Array.isArray(value) ? value : [value];
    }
    default:
      throw new Error("Choose a BibTeX (.bib), RIS (.ris), CSL JSON (.json), PubMed (.nbib), or EndNote XML (.xml) file.");
  }
}

async function stableKey(entry: z.infer<typeof item>) {
  if (entry.id !== undefined && String(entry.id).trim()) return String(entry.id).trim();
  const pmid = pubmedId(String(entry.PMID ?? "")) || pubmedId(entry.URL ?? "");
  if (pmid) return `pmid:${pmid}`;
  const doi = entry.DOI?.trim().toLowerCase();
  if (doi) return `doi:${doi}`;
  const fields = [entry.type, entry.title, entry.author, entry.editor, entry.issued, entry["container-title"], entry.URL];
  const bytes = new TextEncoder().encode(JSON.stringify(fields));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return `ref:${Array.from(new Uint8Array(hash).slice(0, 12), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The kind of bibliography in pasted text, as a file name importBibliography reads: BibTeX, RIS, CSL JSON,
 * PubMed or EndNote XML. Undefined when it is none of them.
 */
export function pastedFormat(text: string) {
  const start = text.trimStart();
  if (/^@\w+\s*[{(]/u.test(start) || /^%.*\n\s*@\w+\s*[{(]/u.test(start)) return "pasted.bib";
  if (/^TY {2}- /mu.test(start)) return "pasted.ris";
  if (/^PMID- /mu.test(start)) return "pasted.nbib";
  if (start.startsWith("[") || start.startsWith("{")) return "pasted.json";
  if (start.startsWith("<")) return "pasted.xml";
}

export async function importBibliography(source: string, filename: string, existing: Reference[]) {
  const warnings = new Set<string>();
  let duplicates = 0;
  const records = recordsFrom(source, filename, warnings);
  if (!records.length && !warnings.size) throw new Error("This file contains no bibliography entries.");
  const added: Reference[] = [];
  for (const [index, raw] of records.entries()) {
    const parsed = item.safeParse(raw);
    if (!parsed.success) {
      warnings.add(`Entry ${index + 1}: invalid bibliography record.`);
      continue;
    }
    const entry = parsed.data;
    const id = await stableKey(entry);
    if (!entry.title?.trim() && !entry.author?.length && !entry.editor?.length && !entry.DOI && !entry.URL) {
      warnings.add(`${entry.id ?? `Entry ${index + 1}`}: missing bibliographic information. Add a title, author, DOI, or URL.`);
      continue;
    }
    const candidate = { ...entry, id };
    const duplicate = duplicateReference(existing, candidate) ?? duplicateReference(added, candidate);
    if (duplicate) {
      duplicates++;
      warnings.add(`${id}: ${id === duplicate.id ? "duplicate key" : "duplicate reference"}. Kept the existing entry.`);
      continue;
    }
    added.push(candidate);
  }
  return { added, duplicates, warnings: [...warnings] };
}
