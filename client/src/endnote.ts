function value(parent: Element, path: string) {
  return parent.querySelector(path)?.textContent?.trim() ?? "";
}

function names(parent: Element, path: string) {
  return [...parent.querySelectorAll(path)].map((element) => {
    const text = element.textContent?.trim() ?? "";
    const comma = text.indexOf(",");
    return comma < 0 ? { literal: text } : { family: text.slice(0, comma).trim(), given: text.slice(comma + 1).trim() };
  }).filter((name) => Object.values(name).some(Boolean));
}

export function parseEndNoteXml(source: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error("EndNote XML cannot contain a document type or entity declaration.");
  const xml = new DOMParser().parseFromString(source, "application/xml");
  if (xml.querySelector("parsererror") || xml.documentElement.localName !== "xml") {
    throw new Error("Invalid EndNote XML file.");
  }
  const records = [...xml.querySelectorAll("records > record")];
  return records.map((record) => {
    const kind = (record.querySelector("ref-type")?.getAttribute("name") ?? "").toLowerCase();
    const type = kind.includes("journal") || kind.includes("electronic article") ? "article-journal"
      : kind.includes("chapter") || kind.includes("book section") ? "chapter"
      : kind.includes("book") ? "book"
      : kind.includes("conference") ? "paper-conference"
      : kind.includes("web") ? "webpage" : "article";
    const year = Number.parseInt(value(record, "dates > year"), 10);
    const doiText = value(record, "electronic-resource-num, doi");
    const DOI = /10\.\d{4,9}\/[^\s]+/i.exec(doiText)?.[0].replace(/[.,;]+$/, "");
    const title = value(record, "titles > title");
    const container = value(record, "titles > secondary-title, titles > full-title");
    const authors = names(record, "contributors > authors > author");
    const editors = names(record, "contributors > secondary-authors > author");
    const URL = value(record, "urls > related-urls > url, urls > web-urls > url, url");
    return {
      type,
      ...(title && { title }),
      ...(container && { "container-title": container }),
      ...(authors.length && { author: authors }),
      ...(editors.length && { editor: editors }),
      ...(Number.isFinite(year) && year > 0 && { issued: { "date-parts": [[year]] } }),
      ...(DOI && { DOI }),
      ...(URL && { URL }),
      ...(value(record, "volume") && { volume: value(record, "volume") }),
      ...(value(record, "number") && { issue: value(record, "number") }),
      ...(value(record, "pages") && { page: value(record, "pages") }),
      ...(value(record, "publisher") && { publisher: value(record, "publisher") }),
    };
  });
}
