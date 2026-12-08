import { lookup } from "node:dns/promises";
import { type IncomingMessage, request as httpRequest, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { loadBuffer } from "cheerio";
import ipaddr from "ipaddr.js";

class WebpageInputError extends Error {}

export function publicUrl(value: string) {
  const url = URL.parse(value);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.port || url.username || url.password) {
    throw new WebpageInputError("Enter a public HTTP or HTTPS webpage URL.");
  }
  return url;
}

export function isPublicWebAddress(address: string) {
  return ipaddr.isValid(address) && ipaddr.process(address).range() === "unicast";
}

export async function fetchHtml(url: URL, signal: AbortSignal, redirects = 0): Promise<Buffer> {
  const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ""), { all: true, verbatim: true });
  const address = addresses.find(({ address }) => isPublicWebAddress(address));
  if (!address) throw new WebpageInputError("This URL does not point to a public webpage.");
  signal.throwIfAborted();

  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const connection = request(url, {
      agent: false,
      signal,
      headers: { Accept: "text/html, application/xhtml+xml", "Accept-Encoding": "identity", "User-Agent": "SciDoc reference lookup" },
      // Connect to the vetted address without resolving the hostname a second time.
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, [address]);
        else callback(null, address.address, address.family);
      },
    }, (response) => {
      const status = response.statusCode ?? 0;
      const location = response.headers.location;
      if ([301, 302, 303, 307, 308].includes(status) && location && redirects < 4) {
        response.destroy();
        const redirect = URL.parse(location, url);
        if (!redirect) { reject(new Error("Invalid redirect.")); return; }
        try {
          void fetchHtml(publicUrl(redirect.href), signal, redirects + 1).then(resolve, reject);
        } catch (error) { reject(error); }
        return;
      }
      const contentType = response.headers["content-type"] ?? "";
      if (status < 200 || status >= 300 || !/^(text\/html|application\/xhtml\+xml)\b/i.test(contentType)) {
        response.destroy();
        reject(new Error("The URL did not return a readable HTML page."));
        return;
      }
      const chunks: Buffer[] = [];
      let remaining = 2 * 1024 * 1024;
      response.on("data", (chunk: Buffer) => {
        chunks.push(chunk.subarray(0, remaining));
        remaining -= chunk.length;
        if (remaining <= 0) {
          resolve(Buffer.concat(chunks));
          response.destroy();
        }
      });
      response.on("end", () => resolve(Buffer.concat(chunks)));
      response.on("error", reject);
    });
    connection.on("error", reject);
    connection.end();
  });
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function clean(value: unknown) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function objects(value: unknown) {
  const list = Array.isArray(value) ? value : [value];
  return list.map(object);
}

export function extractWebpageMetadata(html: Buffer) {
  const $ = loadBuffer(html);
  const tags = new Map<string, string[]>();
  $("meta[content]").each((_, element) => {
    const tag = $(element);
    for (const key of [tag.attr("name"), tag.attr("property"), tag.attr("itemprop")]) {
      const value = clean(tag.attr("content"));
      if (!key || !value) continue;
      const name = key.toLowerCase();
      const values = tags.get(name);
      if (values) values.push(value);
      else tags.set(name, [value]);
    }
  });
  const meta = (...keys: string[]) => keys.map((key) => tags.get(key)?.[0]).find(Boolean);
  const nodes = $('script[type="application/ld+json"]').toArray().flatMap((element) => {
    try {
      const parsed: unknown = JSON.parse($(element).text());
      return objects(parsed).flatMap((entry) => [entry, ...objects(entry["@graph"]), ...objects(entry.mainEntity)]);
    } catch {
      return [];
    }
  });
  const types = (node: Record<string, unknown>) => [node["@type"]].flat().map((type) => clean(type).split("/").at(-1));
  const work = nodes.find((node) => types(node).some((type) => type?.endsWith("Article") || type === "BlogPosting"))
    ?? nodes.find((node) => types(node).includes("WebPage")) ?? {};
  const site = nodes.find((node) => types(node).includes("WebSite"));
  const names = [work.author].flat().map((author) => {
    const entry = object(author);
    const linked = nodes.find((node) => entry["@id"] && node["@id"] === entry["@id"]);
    return clean(entry.name) || clean(linked?.name) || clean(author);
  }).filter((name) => name && !/^https?:\/\//i.test(name));
  const authors = tags.get("citation_author") ?? (names.length ? names
    : (tags.get("author") ?? tags.get("dc.creator") ?? []).filter((name) => !/^https?:\/\//i.test(name)));
  const published = meta("citation_publication_date", "citation_date", "article:published_time", "datepublished", "dc.date.issued")
    || clean(work.datePublished) || $('time[itemprop="datePublished"]').first().attr("datetime") || "";
  const date = /^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?(?=$|[T\s])/.exec(published);
  return {
    title: meta("citation_title", "og:title", "twitter:title", "dc.title") || clean(work.headline) || clean(work.name) || clean($("title").first().text()),
    site: meta("og:site_name", "application-name") || clean(site?.name) || clean(object(work.isPartOf).name) || clean(object(work.publisher).name),
    author: [...new Set(authors)].join("\n"),
    issued: date ? date.slice(1).filter(Boolean).map((part) => part.padStart(2, "0")).join("-") : "",
  };
}

export async function webpageRoute(request: IncomingMessage, response: ServerResponse, query: string) {
  const send = (status: number, data: unknown) => response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
  }).end(JSON.stringify(data));
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    send(405, { error: "Use GET to retrieve webpage details." });
    return;
  }
  const controller = new AbortController();
  response.once("close", () => controller.abort());
  try {
    const url = publicUrl(query.trim());
    const html = await fetchHtml(url, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
    send(200, extractWebpageMetadata(html));
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error instanceof WebpageInputError) send(400, { error: error.message });
    else send(502, { error: "Could not retrieve webpage details. You can still enter them manually." });
  }
}
