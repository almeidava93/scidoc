import { pubmedDate, pubmedId, pubmedUrl } from "../../shared/pubmed.ts";

export function parseNbib(source: string): unknown[] {
  const records: Map<string, string[]>[] = [];
  let fields = new Map<string, string[]>();
  let current: string[] | undefined;

  function finish() {
    if (fields.size) records.push(fields);
    fields = new Map();
    current = undefined;
  }

  for (const line of source.split(/\r?\n/)) {
    if (!line.trim()) {
      finish();
      continue;
    }
    const match = /^([A-Z][A-Z0-9]{0,3})\s*-\s*(.*)$/.exec(line);
    if (match) {
      const [, tag, value] = match;
      if (tag === "PMID" && fields.has("PMID")) finish();
      current = fields.get(tag) ?? [];
      current.push(value.trim());
      fields.set(tag, current);
    } else if (current && /^\s/.test(line)) {
      current[current.length - 1] += ` ${line.trim()}`;
    } else {
      throw new Error("Invalid PubMed citation file. Expected a tagged .nbib record.");
    }
  }
  finish();

  return records.map((record) => {
    const first = (tag: string) => record.get(tag)?.[0];
    const id = pubmedId(first("PMID") ?? "");
    const names = record.get("FAU") ?? record.get("AU") ?? [];
    const doi = [...(record.get("AID") ?? []), ...(record.get("LID") ?? [])]
      .map((identifier) => /^(10\.\S+)\s+\[doi\]$/i.exec(identifier)?.[1]).find(Boolean);
    return {
      id: id && `pmid:${id}`,
      type: "article-journal",
      PMID: id,
      URL: id && pubmedUrl(id),
      DOI: doi,
      title: first("TI"),
      author: [
        ...names.map((name) => {
          const [family, given] = name.split(/,\s*/, 2);
          return given ? { family, given } : { literal: name };
        }),
        ...(record.get("CN") ?? []).map((literal) => ({ literal })),
      ],
      issued: pubmedDate(first("DP") ?? ""),
      "container-title": first("JT") || first("TA"),
      volume: first("VI"),
      issue: first("IP"),
      page: first("PG"),
    };
  });
}
