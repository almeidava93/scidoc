import type { Reference } from "../../shared/manuscript.ts";
import { pubmedId } from "../../shared/pubmed.ts";

function readString(value: unknown) {
  return typeof value === "string" ? value : "";
}

export function referenceInfo(reference: Reference) {
  const names = Array.isArray(reference.author) ? reference.author : reference.editor;
  const authors = Array.isArray(names) ? names.flatMap((name: unknown) => {
    if (!name || typeof name !== "object") return [];
    if ("literal" in name && typeof name.literal === "string") return [name.literal];
    return [
      [("given" in name ? readString(name.given) : ""), ("family" in name ? readString(name.family) : "")]
        .filter(Boolean).join(" "),
    ];
  }).filter(Boolean) : [];
  const date = reference.issued;
  const parts = date && typeof date === "object" && "date-parts" in date ? date["date-parts"] : undefined;
  const year = Array.isArray(parts) && Array.isArray(parts[0]) ? parts[0][0] : undefined;
  return {
    title: readString(reference.title).trim() || reference.id,
    authors: authors.join(", "),
    year: typeof year === "number" || typeof year === "string" ? String(year) : "",
  };
}

function searchable(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function storedPmid(reference: Reference) {
  return pubmedId(String(reference.PMID ?? "")) || pubmedId(readString(reference.URL))
    || (reference.id.startsWith("pmid:") ? pubmedId(reference.id) : undefined);
}

function storedDoi(reference: Reference) {
  return readString(reference.DOI).trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, "");
}

export function webpageUrl(reference: Reference) {
  if (reference.type !== "webpage") return;
  const url = URL.parse(readString(reference.URL));
  if (url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href;
}

export function duplicateReference(references: Reference[], candidate: Reference) {
  const pmid = storedPmid(candidate);
  const doi = storedDoi(candidate);
  const webpage = webpageUrl(candidate);
  const report = candidate.type === "report" ? readString(candidate.URL).trim() : "";
  const reportSource = candidate.type === "report" ? readString(candidate.sourceURL).trim() : "";
  return references.find((reference) => reference.id === candidate.id
    || (pmid && storedPmid(reference) === pmid)
    || (doi && storedDoi(reference) === doi)
    || (webpage && webpageUrl(reference) === webpage)
    || (report && reference.type === "report" && readString(reference.URL).trim() === report)
    || (reportSource && reference.type === "report" && readString(reference.sourceURL).trim() === reportSource));
}

export function searchReferences(references: Reference[], query: string) {
  const pmid = pubmedId(query);
  if (pmid && !/^\d+$/.test(query.trim())) return references.filter((reference) => storedPmid(reference) === pmid);
  // Punctuation and "et al." are ignored, so "Tomkins et al. (2022)" finds Tomkins's 2022 paper.
  const terms = searchable(query.replace(/\bet\s+al\b\.?/giu, " ")).split(" ").filter(Boolean);
  if (!terms.length) return references;
  return references.filter((reference) => {
    const { title, authors, year } = referenceInfo(reference);
    const text = ` ${searchable([reference.id, title, authors, year, readString(reference.DOI), readString(reference.URL),
      readString(reference["container-title"]), readString(reference.publisher), readString(reference.number),
      storedPmid(reference)].join(" "))} `;
    // A number matches from the start of a word, so "2022" does not match page 12022.
    return terms.every((term) => text.includes(/^\d/u.test(term) ? ` ${term}` : term));
  });
}

/** Whether pasted text looks like BibTeX entries, rather than words to search for. */
export const looksLikeBibTeX = (text: string) => /^\s*@\w+\s*[{(]/u.test(text) && text.includes(",");
