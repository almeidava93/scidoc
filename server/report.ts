import type { IncomingMessage, ServerResponse } from "node:http";
import { loadBuffer } from "cheerio";
import { extractWebpageMetadata, fetchHtml, publicUrl } from "./webpage.ts";

const iris = "https://iris.who.int";
const bitstream = /^\/server\/api\/core\/bitstreams\/([a-f0-9-]{36})(?:\/content)?\/?$/iu;
const whoPublication = /^\/europe\/publications\/i\/item\/WHO-EURO-\d{4}-[\d-]+$/iu;

type IrisRecord = {
  metadata?: Record<string, { value?: string }[]>;
  _links?: { bundle?: { href?: string }; item?: { href?: string } };
  handle?: string;
};

function first(record: IrisRecord, name: string) {
  return record.metadata?.[name]?.map(({ value }) => value?.trim()).find(Boolean) ?? "";
}

function irisLink(value: string | undefined, pattern: RegExp) {
  const parsed = value && URL.parse(value);
  if (!parsed || parsed.origin !== iris || !pattern.test(parsed.pathname)) throw new Error("The repository returned an invalid metadata link.");
  return parsed.href;
}

export function irisReport(record: IrisRecord, sourceUrl: string, landingUrl?: string) {
  const title = first(record, "dc.title");
  if (!title) throw new Error("The repository record has no report title.");
  const publisher = first(record, "dc.publisher").replace(/^World Health Organization\. Regional Office for Europe$/u, "WHO Regional Office for Europe");
  const contributor = first(record, "dc.contributor.author");
  const issued = first(record, "dc.date.issued").slice(0, 4);
  const number = first(record, "dc.identifier.govdoc");
  const rights = first(record, "dc.rights");
  const licenseURL = first(record, "dc.rights.uri");
  const stable = first(record, "dc.identifier.uri") || (record.handle ? `${iris}/handle/${record.handle}` : "");
  return {
    type: "report", title, author: contributor && !publisher.toLowerCase().includes("world health organization")
      && contributor !== first(record, "dc.publisher") ? contributor : "",
    publisher, place: first(record, "dc.coverage.spatial"), issued: /^\d{4}/u.test(issued) ? issued : "",
    number, url: landingUrl || stable || sourceUrl, sourceUrl, license: rights, licenseURL,
  };
}

async function getIrisRecord(url: string, fetcher: typeof fetch) {
  const response = await fetcher(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000), redirect: "error" });
  if (!response.ok) throw new Error("The repository did not return report metadata.");
  return await response.json() as IrisRecord;
}

export async function lookupIrisReport(id: string, sourceUrl: string, landingUrl?: string, fetcher: typeof fetch = fetch) {
  if (!/^[a-f0-9-]{36}$/iu.test(id)) throw new Error("Choose a valid WHO repository PDF link.");
  const record = await getIrisRecord(`${iris}/server/api/core/bitstreams/${id}`, fetcher);
  const bundle = await getIrisRecord(irisLink(record._links?.bundle?.href, /^\/server\/api\/core\/bitstreams\/[a-f0-9-]{36}\/bundle$/iu), fetcher);
  const item = await getIrisRecord(irisLink(bundle._links?.item?.href, /^\/server\/api\/core\/bundles\/[a-f0-9-]{36}\/item$/iu), fetcher);
  return irisReport(item, sourceUrl, landingUrl);
}

export function extractReportLanding(html: Buffer, url: URL) {
  const $ = loadBuffer(html);
  const pdf = $("a[href]").toArray().map((element) => URL.parse($(element).attr("href") ?? "", url))
    .find((link) => link?.origin === iris && bitstream.test(link.pathname));
  const generic = extractWebpageMetadata(html);
  const meta = (name: string) => $(`meta[name="${name}"]`).first().attr("content")?.trim() ?? "";
  const title = generic.title || $("h1").first().text().trim();
  const publisher = meta("citation_publisher") || meta("dc.publisher") || generic.site;
  return { pdfId: pdf && bitstream.exec(pdf.pathname)?.[1],
    report: { type: "report", title, author: generic.author, publisher, place: meta("citation_place"),
      issued: generic.issued, number: meta("citation_technical_report_number"), url: url.href,
      sourceUrl: pdf?.href ?? url.href, license: meta("dc.rights"), licenseURL: meta("dc.rights.uri") } };
}

export async function reportRoute(request: IncomingMessage, response: ServerResponse, query: string) {
  const send = (status: number, body: unknown) => response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(JSON.stringify(body));
  if (request.method !== "GET") return send(405, { error: "Use GET to retrieve report details." });
  const parsed = URL.parse(query.trim());
  if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.port) {
    return send(400, { error: "Enter a public HTTP or HTTPS report URL." });
  }
  try {
    const url = publicUrl(query.trim());
    const match = url.origin === iris ? bitstream.exec(url.pathname) : null;
    if (match) return send(200, await lookupIrisReport(match[1], url.href));
    if (/\.pdf$/iu.test(url.pathname)) {
      return send(200, { type: "report", title: decodeURIComponent(url.pathname.split("/").at(-1) ?? "").replace(/\.pdf$/iu, "").replace(/[-_]+/gu, " "),
        author: "", publisher: "", place: "", issued: "", number: "", url: url.href, sourceUrl: url.href, license: "", licenseURL: "" });
    }
    const html = await fetchHtml(url, AbortSignal.timeout(10_000));
    const { pdfId, report } = extractReportLanding(html, url);
    if (pdfId && (url.hostname === "www.who.int" || url.hostname === "who.int") && whoPublication.test(url.pathname)) {
      return send(200, await lookupIrisReport(pdfId, report.sourceUrl, url.href));
    }
    if (!report.title) throw new Error("The report page has no title.");
    send(200, report);
  } catch (reason) {
    send(502, { error: reason instanceof Error ? reason.message : "Could not retrieve report details. Enter them manually." });
  }
}
