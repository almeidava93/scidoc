import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { parseDoi } from "./doi.ts";
import { ncbi, type NcbiRequest } from "./pubmed.ts";
import { decodeXml } from "./xml.ts";

/**
 * The abstracts of papers, for the AI chat to read: from PubMed by PMID or DOI, or else from the DOI registries,
 * Crossref and DataCite, which have the ones publishers and preprint servers register.
 *
 * GET /api/references/abstract?pmid=…&doi=…  Either or both. { abstract, source }, or { abstract: null } without one.
 */

export type FoundAbstract = { abstract: string; source: string };
const longest = 10_000;

/** The text of an abstract, without its markup; the parts of a structured one start with their names. */
function plain(markup: string) {
  return decodeXml(markup.replace(/<(?:jats:)?title[^>]*>\s*abstract\s*<\/(?:jats:)?title>/giu, " ")
    .replace(/<\/(?:jats:)?title>/giu, ": ").replace(/<\/(?:jats:)?p>/giu, "\n").replace(/<[^>]*>/gu, ""))
    .replace(/[^\S\n]+/gu, " ").replace(/\s*\n\s*/gu, "\n").trim().slice(0, longest);
}

/** The abstract in PubMed's XML for one article, checked to be the article asked for. */
export function pubmedAbstract(xml: string, wanted: { pmid: string; doi?: string }) {
  // The papers an article cites have their own identifiers further down.
  const article = xml.split("<ReferenceList>")[0] ?? "";
  if (/<PMID[^>]*>(\d+)<\/PMID>/u.exec(article)?.[1] !== wanted.pmid) return null;
  if (wanted.doi && !decodeXml(article).toLowerCase().includes(`>${wanted.doi}<`)) return null;
  const abstract = /<Abstract>([\s\S]*?)<\/Abstract>/u.exec(article)?.[1] ?? "";
  const parts = [...abstract.matchAll(/<AbstractText([^>]*)>([\s\S]*?)<\/AbstractText>/gu)].map(([, attributes, text]) => {
    const label = /\bLabel="([^"]*)"/u.exec(attributes ?? "")?.[1];
    return `${label ? `${decodeXml(label)}: ` : ""}${plain(text ?? "")}`;
  });
  return parts.join("\n").trim().slice(0, longest) || null;
}

const matches = z.object({ esearchresult: z.object({ idlist: z.array(z.string().regex(/^\d+$/u)) }) });
const crossref = z.object({ message: z.object({ abstract: z.string().optional() }) });
const datacite = z.object({ data: z.object({ attributes: z.object({
  descriptions: z.array(z.object({ description: z.string().nullish(), descriptionType: z.string().nullish() })).nullish() }) }) });

export function createAbstractLookup(fetcher = fetch, pubmed: NcbiRequest = ncbi) {
  async function fromPubMed(pmid: string, doi: string | undefined, signal: AbortSignal) {
    const response = await pubmed("efetch", { id: pmid, retmode: "xml" }, signal);
    return pubmedAbstract(await response.text(), { pmid, doi });
  }
  async function registry(url: string, signal: AbortSignal): Promise<unknown> {
    const response = await fetcher(url, { headers: { Accept: "application/json" }, redirect: "error", signal });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`The DOI registry returned HTTP ${response.status}.`);
    return response.json();
  }

  return async ({ pmid, doi }: { pmid?: string; doi?: string }, signal = AbortSignal.timeout(15_000)): Promise<FoundAbstract | null> => {
    // One source being down doesn't stop the others. When none has it, that is worth knowing only if all answered.
    let failure: unknown = null;
    const attempt = async (source: string, look: () => Promise<string | null | undefined>) => {
      try {
        const abstract = await look();
        return abstract ? { abstract, source } : null;
      } catch (error) {
        if (signal.aborted) throw error;
        failure = error;
        return null;
      }
    };
    const path = doi?.split("/").map(encodeURIComponent).join("/");
    const found = (pmid ? await attempt("PubMed", () => fromPubMed(pmid, undefined, signal)) : null)
      ?? (doi && !pmid ? await attempt("PubMed", async () => {
        const response = await pubmed("esearch", { term: `"${doi.replaceAll('"', "")}"[doi]`, retmode: "json", retmax: "2" }, signal);
        const { idlist } = matches.parse(await response.json()).esearchresult;
        return idlist.length === 1 ? fromPubMed(idlist[0], doi, signal) : null;
      }) : null)
      ?? (path ? await attempt("Crossref", async () => {
        const work = await registry(`https://api.crossref.org/works/${path}`, signal);
        return work ? plain(crossref.parse(work).message.abstract ?? "") : null;
      }) : null)
      ?? (path ? await attempt("DataCite", async () => {
        const work = await registry(`https://api.datacite.org/dois/${path}`, signal);
        return work ? plain(datacite.parse(work).data.attributes.descriptions?.find(({ descriptionType }) => descriptionType === "Abstract")?.description ?? "") : null;
      }) : null);
    if (!found && failure) throw failure;
    return found;
  };
}

const lookup = createAbstractLookup();

export async function abstractRoute(request: IncomingMessage, response: ServerResponse, parameters: URLSearchParams) {
  const send = (status: number, body: unknown) => response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
  }).end(JSON.stringify(body));
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return send(405, { error: "Use GET to look up an abstract." });
  }
  const pmid = /^[1-9]\d{0,11}$/u.exec(parameters.get("pmid") ?? "")?.[0];
  const doi = parseDoi(parameters.get("doi") ?? "");
  if (!pmid && !doi) return send(400, { error: "Give a PMID or a DOI." });
  const controller = new AbortController();
  response.on("close", () => controller.abort());
  try {
    send(200, await lookup({ pmid, doi }, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])) ?? { abstract: null });
  } catch {
    if (!controller.signal.aborted) send(502, { error: "The abstract could not be looked up. Check your connection and try again." });
  }
}
