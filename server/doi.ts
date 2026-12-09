import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { cslReference } from "./csl-reference.ts";

const format = "application/vnd.citationstyles.csl+json";
const metadata = z.looseObject({ type: z.string().min(1), title: z.string().min(1), DOI: z.string().optional() });

export function parseDoi(input: string) {
  let value = input.trim().replace(/^doi:\s*/i, "");
  const url = URL.parse(value);
  if (url) {
    if (!["https:", "http:"].includes(url.protocol) || !["doi.org", "dx.doi.org"].includes(url.hostname)) return;
    try { value = decodeURIComponent(url.pathname.slice(1)); } catch { return; }
  }
  const invalidSegment = value.split("/").some((segment) => segment === "." || segment === "..");
  const hasControl = Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
  if (/^10\.\d{4,9}\/\S+$/i.test(value) && !invalidSegment && !hasControl) return value.toLowerCase();
}

export async function lookupDoi(doi: string, fetcher = fetch) {
  const path = doi.split("/").map(encodeURIComponent).join("/");
  const urls = [
    `https://api.crossref.org/works/${path}/transform/${format}`,
    `https://data.crosscite.org/${format}/${path}`,
  ];
  const signal = AbortSignal.timeout(12_000);
  for (const url of urls) {
    const response = await fetcher(url, { headers: { Accept: format }, redirect: "error", signal });
    if (response.status === 404 || response.status === 406) continue;
    if (!response.ok) throw new Error(`DOI registry returned HTTP ${response.status}.`);
    const csl = metadata.parse(await response.json());
    return cslReference({ ...csl, id: `doi:${doi}`, DOI: doi });
  }
}

export async function doiRoute(request: IncomingMessage, response: ServerResponse, query: string) {
  const send = (status: number, body: unknown) => response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
  }).end(JSON.stringify(body));
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    send(405, { error: "Use GET to look up a DOI." });
    return;
  }
  const doi = parseDoi(query);
  if (!doi) {
    send(400, { error: "Enter a DOI or a doi.org link." });
    return;
  }
  try {
    const reference = await lookupDoi(doi);
    send(200, { references: reference ? [reference] : [] });
  } catch {
    send(502, { error: "The DOI registries did not return citation metadata. Try again in a moment." });
  }
}
