import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { Reference } from "../shared/manuscript.ts";
import { type PreprintServer, preprintServers, type PublishedVersion } from "../shared/preprints.ts";

/**
 * Preprint search: arXiv through its own API, bioRxiv and medRxiv through Europe PMC, which indexes both and links
 * a preprint to the journal article it became. Results are CSL "article" records with the server as publisher and
 * "Preprint" as genre, which is how citation styles recognise preprints.
 */

const arxivApi = "https://export.arxiv.org/api/query";
const europePmc = "https://www.ebi.ac.uk/europepmc/webservices/rest/search";

export type Preprint = Reference & { published?: PublishedVersion };

class PreprintQueryError extends Error {}
/** A server asking for fewer requests: arXiv answers 429 to more than one every few seconds. */
class PreprintBusyError extends Error {}

/** An arXiv identifier in an id, "arXiv:" id or arxiv.org link, without its version. */
export function arxivId(text: string) {
  const value = text.trim();
  const match = /^(?:arxiv:\s*)?((?:\d{4}\.\d{4,5})|(?:[a-z-]+(?:\.[A-Z]{2})?\/\d{7}))(?:v\d+)?$/iu.exec(value)
    ?? /^(?:https?:\/\/)?(?:www\.|export\.)?arxiv\.org\/(?:abs|pdf|html)\/((?:\d{4}\.\d{4,5})|(?:[a-z-]+(?:\.[A-Z]{2})?\/\d{7}))(?:v\d+)?(?:\.pdf)?\/?(?:[?#].*)?$/iu.exec(value);
  return match?.[1];
}

/** The DOI of a bioRxiv or medRxiv preprint, from its DOI, DOI link or page link, without its version. */
export function rxivDoi(text: string) {
  const value = text.trim();
  const page = /^(?:https?:\/\/)?(?:www\.)?(?:bio|med)rxiv\.org\/content\/(10\.\d{4,9}\/[^\s?#]+?)(?:v\d+)?(?:\.(?:full|abstract|supplementary-material)[^\s?#]*)?\/?(?:[?#].*)?$/iu.exec(value);
  if (page) return page[1];
  const doi = /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?(10\.(?:1101|64898)\/\d{4}\.\d{2}\.\d{2}\.\d+)(?:v\d+)?$/iu.exec(value);
  return doi?.[1];
}

const entity = (text: string) => text
  .replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, "\"").replace(/&apos;/gu, "'")
  .replace(/&#(\d+);/gu, (_, code: string) => String.fromCodePoint(Number(code)))
  .replace(/&#x([\da-f]+);/giu, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
  .replace(/&amp;/gu, "&");
const tag = (xml: string, name: string) => {
  const found = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "u").exec(xml)?.[1];
  return found === undefined ? undefined : entity(found).replace(/\s+/gu, " ").trim();
};

/** A name as arXiv gives it, "Ana B. Silva", as CSL family and given names. */
function personName(name: string) {
  const parts = name.trim().split(/\s+/u);
  if (parts.length === 1) return { literal: parts[0] };
  const particles = new Set(["da", "de", "del", "der", "di", "dos", "du", "la", "le", "van", "von"]);
  let start = parts.length - 1;
  while (start > 1 && particles.has(parts[start - 1].toLowerCase())) start--;
  return { family: parts.slice(start).join(" "), given: parts.slice(0, start).join(" ") };
}

function dateParts(date: string | undefined) {
  const match = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/u.exec(date ?? "");
  return match ? { "date-parts": [match.slice(1).filter(Boolean).map(Number)] } : undefined;
}

/** The entries of an arXiv Atom feed as preprints. */
export function arxivEntries(xml: string): Preprint[] {
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gu)].flatMap(([, entry]) => {
    const id = arxivId((tag(entry, "id") ?? "").replace(/^https?:\/\/arxiv\.org\/abs\//u, ""));
    const title = tag(entry, "title");
    if (!id || !title) return [];
    const doi = tag(entry, "arxiv:doi");
    const journal = tag(entry, "arxiv:journal_ref");
    return [{
      id: `arxiv:${id}`,
      type: "article",
      genre: "Preprint",
      publisher: "arXiv",
      number: `arXiv:${id}`,
      title,
      author: [...entry.matchAll(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gu)].map(([, name]) => personName(entity(name))),
      issued: dateParts(tag(entry, "published")),
      URL: `https://arxiv.org/abs/${id}`,
      DOI: `10.48550/arXiv.${id}`,
      ...(doi && { published: { doi, label: journal || `DOI ${doi}` } }),
    }];
  });
}

const europeAuthor = z.object({ firstName: z.string().optional(), lastName: z.string().optional(), collectiveName: z.string().optional() });
const europeRecord = z.object({
  id: z.string(),
  doi: z.string().optional(),
  title: z.string(),
  firstPublicationDate: z.string().optional(),
  pubYear: z.string().optional(),
  authorList: z.object({ author: z.array(europeAuthor) }).optional(),
  bookOrReportDetails: z.object({ publisher: z.string().optional() }).optional(),
  commentCorrectionList: z.object({
    commentCorrection: z.array(z.object({ source: z.string().optional(), id: z.string().optional(), reference: z.string().optional(), type: z.string().optional() })),
  }).optional(),
});
const europeResults = z.object({ resultList: z.object({ result: z.array(z.unknown()) }) });

/** A Europe PMC preprint record as a preprint, with the journal article it became when Europe PMC knows it. */
function europeEntry(raw: unknown): Preprint[] {
  const parsed = europeRecord.safeParse(raw);
  if (!parsed.success) return [];
  const record = parsed.data;
  const server = record.bookOrReportDetails?.publisher;
  if (!server || !/^(?:bio|med)rxiv$/iu.test(server)) return [];
  const doi = record.doi?.toLowerCase();
  const article = record.commentCorrectionList?.commentCorrection.find(({ type, source, id }) => type === "Preprint of" && source === "MED" && id);
  return [{
    id: doi ? `doi:${doi}` : `ppr:${record.id}`,
    type: "article",
    genre: "Preprint",
    publisher: server.toLowerCase() === "biorxiv" ? "bioRxiv" : "medRxiv",
    title: record.title.replace(/\.$/u, ""),
    author: (record.authorList?.author ?? []).map(({ firstName, lastName, collectiveName }) => (
      collectiveName ? { literal: collectiveName } : { family: lastName ?? "", given: firstName ?? "" })),
    issued: dateParts(record.firstPublicationDate ?? record.pubYear),
    ...(doi && { DOI: doi, URL: `https://doi.org/${doi}` }),
    ...(article?.id && { published: { pmid: article.id, label: (article.reference ?? "").replace(/\s+/gu, " ").trim() || `PMID ${article.id}` } }),
  }];
}

/** Results from several servers, taking turns, so no server's results crowd out another's. */
function interleave(lists: Preprint[][]) {
  const merged: Preprint[] = [];
  for (let index = 0; lists.some((list) => index < list.length); index++) {
    for (const list of lists) if (index < list.length) merged.push(list[index]);
  }
  return merged;
}

export function createPreprintSearch(fetcher = fetch) {
  // arXiv asks for no more than one request every three seconds.
  let nextArxiv = 0;
  async function arxiv(parameters: Record<string, string>, signal: AbortSignal) {
    const now = Date.now();
    const start = Math.max(now, nextArxiv);
    nextArxiv = start + 3000;
    if (start > now) await delay(start - now, undefined, { signal });
    const url = new URL(arxivApi);
    url.search = new URLSearchParams(parameters).toString();
    const response = await fetcher(url, { signal });
    if (response.status === 429 || response.status === 503) throw new PreprintBusyError("arXiv is limiting requests right now. Try again in a minute.");
    if (!response.ok) throw new Error(`arXiv HTTP ${response.status}`);
    return arxivEntries(await response.text());
  }
  async function europe(query: string, servers: PreprintServer[], signal: AbortSignal) {
    const names = servers.map((server) => `PUBLISHER:"${server === "biorxiv" ? "bioRxiv" : "medRxiv"}"`).join(" OR ");
    const url = new URL(europePmc);
    url.search = new URLSearchParams({ query: `(${query}) AND SRC:PPR AND (${names})`, format: "json", resultType: "core", pageSize: "10" }).toString();
    const response = await fetcher(url, { signal });
    if (!response.ok) throw new Error(`Europe PMC HTTP ${response.status}`);
    return europeResults.parse(await response.json()).resultList.result.flatMap(europeEntry);
  }

  return async (raw: string, servers: PreprintServer[] = [...preprintServers], signal = AbortSignal.timeout(15_000)): Promise<Preprint[]> => {
    const query = raw.trim();
    if (!query) throw new PreprintQueryError("Enter a title, author, keyword, arXiv id, or preprint link.");
    if (query.length > 500) throw new PreprintQueryError("Use a shorter search.");
    // An identifier finds that one preprint, whichever servers are chosen.
    const arxivIdentifier = arxivId(query);
    if (arxivIdentifier) return arxiv({ id_list: arxivIdentifier, max_results: "1" }, signal);
    const doi = rxivDoi(query);
    if (doi) return europe(`DOI:"${doi}"`, ["biorxiv", "medrxiv"], signal);
    if (/^(?:https?:\/\/|www\.)/iu.test(query)) throw new PreprintQueryError("Paste an arXiv, bioRxiv or medRxiv link, or enter words to search for.");

    const words = query.replace(/["\\]/gu, " ").trim();
    const rxiv = servers.filter((server) => server !== "arxiv");
    const searches = [
      ...(servers.includes("arxiv") ? [arxiv({ search_query: `all:"${words}"`, max_results: "10", sortBy: "relevance" }, signal)] : []),
      ...(rxiv.length ? [europe(query, rxiv, signal)] : []),
    ];
    const settled = await Promise.allSettled(searches);
    const found = settled.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    if (!found.length) throw settled.find((result) => result.status === "rejected")?.reason ?? new Error("No preprint server answered.");
    return interleave(found);
  };
}

const search = createPreprintSearch();

export async function preprintRoute(request: IncomingMessage, response: ServerResponse, query: string, servers: string) {
  const send = (status: number, value: unknown) => {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
      .end(JSON.stringify(value));
  };
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    send(405, { error: "Use GET to search preprints." });
    return;
  }
  const chosen = servers.split(",").filter((server): server is PreprintServer => (preprintServers as readonly string[]).includes(server));
  const controller = new AbortController();
  response.on("close", () => controller.abort());
  try {
    const references = await search(query, chosen.length ? chosen : [...preprintServers], AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
    send(200, { references });
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error instanceof PreprintQueryError) send(400, { error: error.message });
    else if (error instanceof PreprintBusyError) send(503, { error: error.message });
    else send(502, { error: "The preprint servers did not return results. Check your connection and try again." });
  }
}
