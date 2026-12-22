import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { Reference } from "../shared/manuscript.ts";
import { pubmedDate, pubmedId, pubmedUrl } from "../shared/pubmed.ts";

const eutils = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/";
const pmidSchema = z.string().regex(/^[1-9]\d{0,11}$/);
const matches = z.object({ esearchresult: z.object({ idlist: z.array(pmidSchema) }) });
const summaries = z.object({ result: z.record(z.string(), z.unknown()) });
const record = z.object({
  title: z.string().min(1),
  authors: z.array(z.object({ name: z.string(), authtype: z.string().optional() })).optional(),
  fulljournalname: z.string().optional(),
  source: z.string().optional(),
  pubdate: z.string().optional(),
  epubdate: z.string().optional(),
  volume: z.string().optional(),
  issue: z.string().optional(),
  pages: z.string().optional(),
  articleids: z.array(z.object({ idtype: z.string(), value: z.string() })).optional(),
});

function summaryReference(pmid: string, item: z.infer<typeof record>): Reference {
  const author = item.authors?.map(({ name, authtype }) => {
    if (authtype === "CollectiveName") return { literal: name };
    const parts = /^(.+) ([A-Z]{1,5})(?: (Jr|Sr|II|III|IV))?$/.exec(name);
    return parts ? { family: parts[1], given: parts[2].split("").map((letter) => `${letter}.`).join(" "), suffix: parts[3] }
      : { family: name };
  });
  const doi = item.articleids?.find(({ idtype }) => idtype === "doi")?.value;
  return {
    id: `pmid:${pmid}`,
    type: "article-journal",
    PMID: pmid,
    URL: pubmedUrl(pmid),
    title: item.title,
    author,
    issued: pubmedDate(item.pubdate || item.epubdate || ""),
    DOI: doi || undefined,
    "container-title": item.fulljournalname || item.source || undefined,
    volume: item.volume || undefined,
    issue: item.issue || undefined,
    page: item.pages || undefined,
  };
}

class PubMedQueryError extends Error {}

export type NcbiRequest = (resource: "esearch" | "esummary" | "efetch", parameters: Record<string, string>, signal: AbortSignal) => Promise<Response>;

/** Requests to PubMed, their starts paced across browser windows to stay below NCBI's unkeyed limit. */
export function createNcbi(fetcher = fetch): NcbiRequest {
  let nextStart = 0;
  return async (resource, parameters, signal) => {
    const url = new URL(`${resource}.fcgi`, eutils);
    url.search = new URLSearchParams({ db: "pubmed", tool: "SciDoc", ...parameters }).toString();
    const now = Date.now();
    const start = Math.max(now, nextStart);
    nextStart = start + 350;
    if (start > now) await delay(start - now, undefined, { signal });
    const response = await fetcher(url, { signal });
    if (!response.ok) throw new Error(`PubMed HTTP ${response.status}`);
    return response;
  };
}

/** Everything that asks PubMed shares one pace. */
export const ncbi = createNcbi();

export function createPubMedSearch(fetcher?: typeof fetch) {
  const paced = fetcher ? createNcbi(fetcher) : ncbi;
  const request = async (resource: "esearch" | "esummary", parameters: Record<string, string>, signal: AbortSignal): Promise<unknown> =>
    (await paced(resource, { retmode: "json", ...parameters }, signal)).json();

  return async (raw: string, signal = AbortSignal.timeout(12_000)): Promise<Reference[]> => {
    const query = raw.trim();
    if (!query) throw new PubMedQueryError("Enter a title, author, keyword, PMID, or PubMed link.");
    const directId = pubmedId(query);
    if (!directId && /^(?:https?:\/\/|pubmed\.ncbi\.nlm\.nih\.gov\/|(?:www\.)?ncbi\.nlm\.nih\.gov\/)/i.test(query)) {
      throw new PubMedQueryError("Paste a PubMed article link, or enter a PMID or search term.");
    }
    const ids = directId ? [directId] : matches.parse(await request("esearch", {
      term: query, retmax: "10", sort: "relevance",
    }, signal)).esearchresult.idlist;
    if (!ids.length) return [];

    const { result } = summaries.parse(await request("esummary", { id: ids.join(",") }, signal));
    return ids.flatMap((pmid) => {
      const item = record.safeParse(result[pmid]);
      return item.success ? [summaryReference(pmid, item.data)] : [];
    });
  };
}

const search = createPubMedSearch();

export async function pubmedRoute(request: IncomingMessage, response: ServerResponse, query: string) {
  const send = (status: number, value: unknown) => {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
      .end(JSON.stringify(value));
  };
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    send(405, { error: "Use GET to search PubMed." });
    return;
  }
  const controller = new AbortController();
  response.on("close", () => controller.abort());
  try {
    const references = await search(query, AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]));
    send(200, { references });
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error instanceof PubMedQueryError) {
      send(400, { error: error.message });
    } else {
      send(502, { error: "PubMed did not return results. Check your connection and try again." });
    }
  }
}
