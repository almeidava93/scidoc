import type { Reference } from "../../shared/manuscript.ts";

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
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function searchReferences(references: Reference[], query: string) {
  const terms = searchable(query.trim()).split(/\s+/).filter(Boolean);
  if (!terms.length) return references;
  return references.filter((reference) => {
    const { title, authors, year } = referenceInfo(reference);
    const text = searchable([reference.id, title, authors, year, readString(reference.DOI)].join(" "));
    return terms.every((term) => text.includes(term));
  });
}
