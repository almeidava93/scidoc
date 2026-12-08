import { type FormEvent, useEffect, useRef, useState } from "react";
import type { Reference } from "../../shared/manuscript.ts";
import { duplicateReference } from "./references.ts";

export function WebpageEntry({ onAdd, references }: { onAdd: (reference: Reference) => void; references: Reference[] }) {
  const [error, setError] = useState("");
  const [added, setAdded] = useState("");
  const [pending, setPending] = useState(false);
  const [retrieving, setRetrieving] = useState(false);
  const [retrieval, setRetrieval] = useState("");
  const request = useRef<{ url: string; controller: AbortController } | null>(null);
  const attempted = useRef("");
  const autofilled = useRef(new Map<string, string>());

  function clearRetrievedFields(form: HTMLFormElement) {
    for (const [key, value] of autofilled.current) {
      const field = form.elements.namedItem(key);
      if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.value === value) field.value = "";
    }
    autofilled.current.clear();
    setRetrieval("");
  }

  useEffect(() => () => request.current?.controller.abort(), []);

  async function retrieve(form: HTMLFormElement, retry = false) {
    const input = form.elements.namedItem("url");
    if (!(input instanceof HTMLInputElement)) return;
    const value = input.value.trim();
    const url = URL.parse(value);
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      if (retry) setRetrieval("Enter a public HTTP or HTTPS webpage URL first.");
      return;
    }
    if (request.current?.url === value || (!retry && attempted.current === value)) return;
    attempted.current = value;
    request.current?.controller.abort();
    const controller = new AbortController();
    request.current = { url: value, controller };
    setRetrieving(true);
    setRetrieval("");
    try {
      const response = await fetch(`/api/references/webpage?${new URLSearchParams({ q: value })}`, { signal: controller.signal });
      if (!response.ok) throw new Error("Lookup failed.");
      const metadata = await response.json();
      if (!form.isConnected || input.value.trim() !== value) return;
      const fill = (key: string, data: unknown) => {
        const field = form.elements.namedItem(key);
        if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
          && !field.value.trim() && typeof data === "string" && data.trim()) {
          field.value = data;
          autofilled.current.set(key, data);
        }
      };
      for (const key of ["title", "site", "author", "issued"]) fill(key, metadata[key]);
      const now = new Date();
      fill("accessed", [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")).join("-"));
      setRetrieval("Available details filled in. Review them before adding the webpage.");
    } catch {
      if (!controller.signal.aborted && input.value.trim() === value) {
        setRetrieval("Could not retrieve webpage details. You can still enter them manually.");
      }
    } finally {
      if (request.current?.controller === controller) {
        request.current = null;
        setRetrieving(false);
      }
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const text = (key: string) => String(fields.get(key) ?? "").trim();
    const date = (key: string) => {
      const value = text(key);
      return value ? { "date-parts": [value.split("-").map(Number)] } : undefined;
    };
    const url = URL.parse(text("url"));
    const title = text("title");
    setError("");
    setAdded("");
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || !title) {
      setError("Enter a page title and an HTTP or HTTPS webpage URL without credentials.");
      return;
    }
    const issued = text("issued");
    if (issued && !/^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/.test(issued)) {
      setError("Use YYYY, YYYY-MM, or YYYY-MM-DD for the publication date.");
      return;
    }

    setPending(true);
    try {
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url.href));
      if (!form.isConnected) return;
      const key = Array.from(new Uint8Array(hash).slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const author = text("author").split("\n").map((name) => name.trim()).filter(Boolean).map((literal) => ({ literal }));
      const reference: Reference = {
        id: `web-${key}`,
        type: "webpage",
        title,
        URL: url.href,
        "container-title": text("site") || undefined,
        author: author.length ? author : undefined,
        issued: date("issued"),
        accessed: date("accessed"),
      };
      if (duplicateReference(references, reference)) {
        setAdded("This webpage is already in the library.");
        return;
      }
      onAdd(reference);
      form.reset();
      attempted.current = "";
      autofilled.current.clear();
      setRetrieval("");
      setAdded("Webpage added to the library.");
    } catch {
      setError("Could not add the webpage. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="webpage-entry">
      <form className="reference-fields" aria-label="Webpage details" onSubmit={submit}>
        <label>Webpage URL<input name="url" type="url" placeholder="https://example.org/page" required onChange={(event) => {
          if (event.currentTarget.form) clearRetrievedFields(event.currentTarget.form);
          attempted.current = "";
        }} onBlur={(event) => {
          const form = event.currentTarget.form;
          if (form) void retrieve(form);
        }} /></label>
        <button type="button" disabled={retrieving} onClick={(event) => {
          if (event.currentTarget.form) void retrieve(event.currentTarget.form, true);
        }}>{retrieving ? "Retrieving details…" : "Retrieve details"}</button>
        <label>Page title<input name="title" required /></label>
        <label>Website name<input name="site" /></label>
        <label>Author or organization (one per line)<textarea name="author" rows={2} /></label>
        <label>Publication date<input name="issued" placeholder="YYYY, YYYY-MM, or YYYY-MM-DD" /></label>
        <label>Access date<input name="accessed" type="date" /></label>
        <button type="submit" disabled={pending}>Add webpage to library</button>
      </form>
      {error && <p role="alert" className="reference-error">{error}</p>}
      {retrieval && <p role="status">{retrieval}</p>}
      {added && <p role="status">{added}</p>}
    </div>
  );
}
