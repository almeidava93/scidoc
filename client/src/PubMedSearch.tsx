import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { Reference } from "../../shared/manuscript.ts";
import { pubmedId, pubmedUrl } from "../../shared/pubmed.ts";
import { duplicateReference, referenceInfo } from "./references.ts";

export function PubMedSearch({ references, onAdd, webpage, report }: {
  references: Reference[];
  onAdd: (reference: Reference) => void;
  webpage: ReactNode;
  report: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState("pubmed");
  const label = mode === "pubmed" ? "PubMed" : "DOI";
  const [results, setResults] = useState<Reference[]>([]);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mode === "webpage" || mode === "report" || !query.trim() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setFeedback(`Searching ${label}…`);
    setResults([]);
    setError("");
    try {
      const params = new URLSearchParams({ q: query.trim() });
      const response = await fetch(`/api/references/${mode}?${params}`, { signal: controller.signal });
      if (response.status === 404) {
        throw new Error(`This preview is running an older SciDoc server. Open the latest preview or restart SciDoc to search ${label}.`);
      }
      if (!response.headers.get("content-type")?.includes("application/json")) {
        throw new Error(`${label} search could not be completed. Try again in a moment.`);
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? `${label} search failed.`);
      const found: Reference[] = data.references;
      setResults(found);
      setFeedback(found.length ? `${found.length} ${label} ${found.length === 1 ? "result" : "results"}.` : `No ${label} results.`);
    } catch (reason) {
      if (!controller.signal.aborted) {
        setFeedback("");
        setError(reason instanceof Error ? reason.message : "PubMed search failed.");
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <section className="pubmed-search" aria-label="Online reference lookup">
      <label>Source <select aria-label="Source" value={mode} disabled={pending} onChange={(event) => {
        setMode(event.target.value);
        setQuery(""); setResults([]); setFeedback(""); setError("");
      }}>
        <option value="pubmed">PubMed</option>
        <option value="doi">DOI</option>
        <option value="webpage">Webpage</option>
        <option value="report">Report or PDF</option>
      </select></label>
      {mode === "webpage" ? webpage : mode === "report" ? report : (
      <form className="pubmed-form" onSubmit={search}>
        <label>
          {mode === "pubmed" ? "Search PubMed" : "DOI or DOI link"}
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
            placeholder={mode === "pubmed" ? "Title, author, keyword, PMID, or PubMed link" : "10.1038/s44401-026-00123-x"} />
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
                  <small>{[authors, year].filter(Boolean).join(" · ")}</small>
                  {pmid && <small><a href={pubmedUrl(pmid)} target="_blank" rel="noreferrer">PMID {pmid}</a></small>}
                  {typeof reference.DOI === "string" && <small>DOI {reference.DOI}</small>}
                </div>
                <button type="button" className="pubmed-add" disabled={added} onClick={() => onAdd(reference)}>
                  {added ? "In library" : "Add to library"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
