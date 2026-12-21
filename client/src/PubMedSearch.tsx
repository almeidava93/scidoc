import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { Reference } from "../../shared/manuscript.ts";
import { pubmedId, pubmedUrl } from "../../shared/pubmed.ts";
import { looksLikePreprintId, type PreprintServer, preprintServerLabels, preprintServers, type PublishedVersion } from "../../shared/preprints.ts";
import { duplicateReference, referenceInfo } from "./references.ts";

type Found = Reference & { published?: PublishedVersion };
const modes = ["pubmed", "preprints", "doi", "webpage", "report"] as const;
const sourceKey = "scidoc-reference-source";
const labels: Record<string, string> = { pubmed: "PubMed", preprints: "preprint", doi: "DOI" };

/** A search result as a library entry: without what only the search needs. */
const entry = ({ published: _, ...reference }: Found): Reference => reference;

export function PubMedSearch({ references, onAdd, webpage, report }: {
  references: Reference[];
  onAdd: (reference: Reference) => void;
  webpage: ReactNode;
  report: ReactNode;
}) {
  const [query, setQuery] = useState("");
  // The last source chosen, so a physicist keeps arXiv and a clinician PubMed.
  const [mode, setMode] = useState<string>(() => {
    const saved = localStorage.getItem(sourceKey) ?? "";
    return (modes as readonly string[]).includes(saved) ? saved : "pubmed";
  });
  const [server, setServer] = useState<string>(() => localStorage.getItem(`${sourceKey}-server`) ?? "all");
  const [searched, setSearched] = useState("pubmed");
  const label = labels[searched] ?? "PubMed";
  const [results, setResults] = useState<Found[]>([]);
  const [fetching, setFetching] = useState<string | null>(null);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mode === "webpage" || mode === "report" || !query.trim() || request.current) return;
    // An arXiv id or a bioRxiv or medRxiv link finds that preprint, whichever source is chosen.
    const source = mode === "pubmed" && looksLikePreprintId(query) ? "preprints" : mode;
    const name = labels[source];
    setSearched(source);
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setFeedback(source === "preprints" ? "Searching preprint servers…" : `Searching ${name}…`);
    setResults([]);
    setError("");
    try {
      const params = new URLSearchParams({ q: query.trim() });
      if (source === "preprints") params.set("servers", server === "all" ? preprintServers.join(",") : server);
      const response = await fetch(`/api/references/${source}?${params}`, { signal: controller.signal });
      if (response.status === 404) {
        throw new Error(`This preview is running an older SciDoc server. Open the latest preview or restart SciDoc to search ${name}${source === "preprints" ? "s" : ""}.`);
      }
      if (!response.headers.get("content-type")?.includes("application/json")) {
        throw new Error(`${name} search could not be completed. Try again in a moment.`);
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? `${name} search failed.`);
      const found: Found[] = data.references;
      setResults(found);
      setFeedback(found.length ? `${found.length} ${name} ${found.length === 1 ? "result" : "results"}.` : `No ${name} results.`);
    } catch (reason) {
      if (!controller.signal.aborted) {
        setFeedback("");
        setError(reason instanceof Error ? reason.message : `${name} search failed.`);
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  /** The journal article a preprint became, looked up in PubMed or by DOI, added in its place. */
  async function addPublished(preprint: Found) {
    const published = preprint.published;
    if (!published || fetching) return;
    setFetching(preprint.id);
    setError("");
    try {
      const [kind, id] = published.pmid ? ["pubmed", published.pmid] : ["doi", published.doi ?? ""];
      const response = await fetch(`/api/references/${kind}?${new URLSearchParams({ q: id })}`);
      const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() : {};
      const article: Reference | undefined = data.references?.[0];
      if (!response.ok || !article) throw new Error(data.error ?? "The published version could not be found. Add the preprint, or search for the article.");
      onAdd(article);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The published version could not be found.");
    } finally {
      setFetching(null);
    }
  }

  return (
    <section className="pubmed-search" aria-label="Online reference lookup">
      <div className="pubmed-source">
      <label>Source <select aria-label="Source" value={mode} disabled={pending} onChange={(event) => {
        setMode(event.target.value);
        localStorage.setItem(sourceKey, event.target.value);
        setQuery(""); setResults([]); setFeedback(""); setError("");
      }}>
        <option value="pubmed">PubMed</option>
        <option value="preprints">Preprints</option>
        <option value="doi">DOI</option>
        <option value="webpage">Webpage</option>
        <option value="report">Report or PDF</option>
      </select></label>
      {mode === "preprints" && <label>Server <select aria-label="Preprint server" value={server} disabled={pending} onChange={(event) => {
        setServer(event.target.value);
        localStorage.setItem(`${sourceKey}-server`, event.target.value);
      }}>
        <option value="all">arXiv, bioRxiv and medRxiv</option>
        {preprintServers.map((name: PreprintServer) => <option key={name} value={name}>{preprintServerLabels[name]}</option>)}
      </select></label>}
      </div>
      {mode === "webpage" ? webpage : mode === "report" ? report : (
      <form className="pubmed-form" onSubmit={search}>
        <label>
          {mode === "pubmed" ? "Search PubMed" : mode === "preprints" ? "Search preprints" : "DOI or DOI link"}
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
            placeholder={mode === "pubmed" ? "Title, author, keyword, PMID, or PubMed link"
              : mode === "preprints" ? "Title, author, keyword, arXiv id, or preprint link" : "10.1038/s44401-026-00123-x"} />
        </label>
        <button type="submit" disabled={!query.trim() || pending}>Search</button>
      </form>
      )}
      {feedback && <p role="status">{feedback}</p>}
      {error && <p role="alert" className="reference-error">{error}</p>}
      {results.length > 0 && (
        <ul className="reference-results pubmed-results" aria-label={`${label} results`}>
          {results.map((reference) => {
            const { title, authors, year } = referenceInfo(reference);
            const added = Boolean(duplicateReference(references, reference));
            const pmid = pubmedId(String(reference.PMID ?? ""));
            return (
              <li key={reference.id}>
                <div>
                  <strong>{title}</strong>
                  <small>{[authors, year, reference.genre === "Preprint" && `${reference.publisher} preprint`].filter(Boolean).join(" · ")}</small>
                  {pmid && <small><a href={pubmedUrl(pmid)} target="_blank" rel="noreferrer">PMID {pmid}</a></small>}
                  {typeof reference.DOI === "string" && <small>DOI {reference.DOI}</small>}
                  {reference.published && <small className="preprint-published">Published: {reference.published.label}</small>}
                </div>
                <div className="pubmed-actions">
                  <button type="button" className="pubmed-add" disabled={added} onClick={() => onAdd(entry(reference))}>
                    {added ? "In library" : reference.published ? "Add preprint" : "Add to library"}
                  </button>
                  {reference.published && <button type="button" className="pubmed-add" disabled={fetching !== null}
                    onClick={() => void addPublished(reference)}>{fetching === reference.id ? "Finding…" : "Add published version"}</button>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
