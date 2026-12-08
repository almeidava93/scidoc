import { type FormEvent, useEffect, useRef, useState } from "react";
import type { Reference } from "../../shared/manuscript.ts";
import { pubmedId, pubmedUrl } from "../../shared/pubmed.ts";
import { duplicateReference, referenceInfo } from "./references.ts";

export function PubMedSearch({ references, onAdd }: {
  references: Reference[];
  onAdd: (reference: Reference) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Reference[]>([]);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!query.trim() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setFeedback("Searching PubMed…");
    setResults([]);
    setError("");
    try {
      const params = new URLSearchParams({ q: query.trim() });
      const response = await fetch(`/api/references/pubmed?${params}`, { signal: controller.signal });
      if (response.status === 404) {
        throw new Error("This preview is running an older SciDoc server. Open the latest preview or restart SciDoc to search PubMed.");
      }
      if (!response.headers.get("content-type")?.includes("application/json")) {
        throw new Error("PubMed search could not be completed. Try again in a moment.");
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "PubMed search failed.");
      const found: Reference[] = data.references;
      setResults(found);
      setFeedback(found.length ? `${found.length} PubMed ${found.length === 1 ? "result" : "results"}.` : "No PubMed results.");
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
    <section className="pubmed-search" aria-label="PubMed">
      <form className="pubmed-form" onSubmit={search}>
        <label>
          Search PubMed
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
            placeholder="Title, author, keyword, PMID, or PubMed link" />
        </label>
        <button type="submit" disabled={!query.trim() || pending}>Search</button>
      </form>
      {feedback && <p role="status">{feedback}</p>}
      {error && <p role="alert" className="reference-error">{error}</p>}
      {results.length > 0 && (
        <ul className="reference-results pubmed-results" aria-label="PubMed results">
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
