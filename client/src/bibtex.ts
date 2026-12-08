import { plugins } from "@citation-js/core";
import "@citation-js/plugin-bibtex";
import type { Reference } from "../../shared/manuscript.ts";

export function importBibTeX(source: string, existing: Reference[]) {
  const entries = plugins.input.data(source, "@biblatex/text");
  if (!entries.length) throw new Error("This file contains no BibTeX entries.");

  const knownTypes = plugins.config.get("@bibtex").types.biblatex.source;
  const seen = new Set(existing.map(({ id }) => id));
  const warnings = new Set<string>();
  const candidates = entries.filter(({ label, type }) => {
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
  const converted = candidates.length ? plugins.input.chain(candidates, {
    forceType: "@biblatex/entries+list", generateGraph: false, maxChainLength: 3, strict: true, target: "@csl/list+object",
  }) : [];

  const added: Reference[] = [];
  for (const entry of converted) {
    const id = String(entry.id);
    if (seen.has(id)) {
      warnings.add(`${id}: duplicate key. Kept the existing entry.`);
      continue;
    }
    if (!entry.title?.trim() && !entry.author?.length && !entry.editor?.length && !entry.DOI && !entry.URL) {
      warnings.add(`${id}: missing bibliographic information. Add a title, author, DOI, or URL.`);
      continue;
    }
    added.push({ ...entry, id });
    seen.add(id);
  }
  return { added, warnings: [...warnings] };
}
