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

export function storedPmid(reference: Reference) {
  return pubmedId(String(reference.PMID ?? "")) || pubmedId(readString(reference.URL))
    || (reference.id.startsWith("pmid:") ? pubmedId(reference.id) : undefined);
}

export function storedDoi(reference: Reference) {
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

/** A reference's family names: an organisation's name as written, or a person's family name or whole name. */
function familyNames(reference: Reference) {
  const names = Array.isArray(reference.author) && reference.author.length ? reference.author : reference.editor;
  return Array.isArray(names) ? names.flatMap((name: unknown) => {
    if (!name || typeof name !== "object") return [];
    if ("literal" in name && typeof name.literal === "string") return [name.literal];
    const family = "family" in name ? readString(name.family) : "";
    return family ? [family] : "given" in name && readString(name.given) ? [readString(name.given)] : [];
  }) : [];
}

/**
 * How people know a reference: "Silva, 2021", "Silva & Chen, 2021" or "Silva et al., 2021"; its publisher, or else
 * its title cut short, when it has no authors. Citation keys are SciDoc's, not the author's, so the drawer shows this instead.
 */
export function referenceLabel(reference: Reference) {
  const names = familyNames(reference);
  const { title, year } = referenceInfo(reference);
  // A report without authors goes by who issued it, such as the World Health Organization.
  const issuer = readString(reference.publisher) || readString(reference.authority);
  const who = names.length > 2 ? `${names[0]} et al.` : names.length ? names.join(" & ")
    : issuer || (title.length > 40 ? `${title.slice(0, 38).trimEnd()}…` : title);
  return `${who}, ${year || "n.d."}`;
}

/** A reference's short byline in the library: lead authors, year and where it appeared. */
export function referenceByline(reference: Reference) {
  const names = familyNames(reference);
  const { year } = referenceInfo(reference);
  const who = names.length > 2 ? `${names[0]} et al.` : names.join(" & ");
  const venue = readString(reference["container-title"]) || readString(reference.publisher);
  const kind = reference.genre === "Preprint" ? `${readString(reference.publisher) || "Preprint"} preprint` : venue;
  return [who, year, kind].filter(Boolean).join(" · ");
}
