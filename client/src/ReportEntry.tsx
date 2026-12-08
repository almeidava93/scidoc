import { type FormEvent, useEffect, useRef, useState } from "react";
import type { Reference } from "../../shared/manuscript.ts";
import { duplicateReference } from "./references.ts";

type Fields = { url: string; title: string; author: string; publisher: string; place: string;
  issued: string; number: string; license: string; licenseURL: string; sourceUrl: string };
const empty: Fields = { url: "", title: "", author: "", publisher: "", place: "", issued: "", number: "", license: "", licenseURL: "", sourceUrl: "" };

export function ReportEntry({ onAdd, references }: { onAdd: (reference: Reference) => void; references: Reference[] }) {
  const [fields, setFields] = useState<Fields>(empty);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const attempted = useRef("");
  const request = useRef<AbortController | null>(null);
  const auto = useRef(new Map<keyof Fields, string>());
  useEffect(() => () => request.current?.abort(), []);

  function change(key: keyof Fields, value: string) {
    setFields((current) => ({ ...current, [key]: value }));
    auto.current.delete(key);
    if (key === "url") {
      attempted.current = "";
      request.current?.abort();
      setFields((current) => {
        const next = { ...current, url: value };
        for (const [name, retrieved] of auto.current) if (next[name] === retrieved) next[name] = "";
        auto.current.clear();
        return next;
      });
      setStatus("");
    }
  }

  async function retrieve(retry = false) {
    const url = fields.url.trim();
    if (!url || (!retry && attempted.current === url) || request.current) return;
    attempted.current = url;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setStatus("");
    setError("");
    try {
      const response = await fetch(`/api/references/report?${new URLSearchParams({ q: url })}`, { signal: controller.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not retrieve report details.");
      if (controller.signal.aborted) return;
      setFields((current) => {
        if (current.url.trim() !== url) return current;
        const next = { ...current };
        if (typeof data.url === "string" && data.url.trim()) {
          next.url = data.url;
          auto.current.set("url", data.url);
        }
        for (const key of Object.keys(empty) as (keyof Fields)[]) {
          if (key === "url" || current[key].trim() || typeof data[key] !== "string" || !data[key].trim()) continue;
          next[key] = data[key];
          auto.current.set(key, data[key]);
        }
        return next;
      });
      setStatus("Available report details filled in. Review and correct them before adding.");
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not retrieve report details.");
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setError("");
    setStatus("");
    const url = URL.parse(fields.url.trim());
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || !fields.title.trim()) {
      setError("Enter a report title and an HTTP or HTTPS source URL without credentials.");
      return;
    }
    if (fields.issued && !/^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/u.test(fields.issued)) {
      setError("Use YYYY, YYYY-MM, or YYYY-MM-DD for the publication date.");
      return;
    }
    setPending(true);
    try {
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url.href));
      const key = Array.from(new Uint8Array(hash).slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const author = fields.author.split("\n").map((name) => name.trim()).filter(Boolean).map((literal) => ({ literal }));
      const reference: Reference = {
        id: `report-${key}`, type: "report", title: fields.title.trim(), URL: url.href,
        author: author.length ? author : undefined,
        publisher: fields.publisher.trim() || undefined,
        "publisher-place": fields.place.trim() || undefined,
        number: fields.number.trim() || undefined,
        issued: fields.issued ? { "date-parts": [fields.issued.split("-").map(Number)] } : undefined,
        license: fields.license.trim() || undefined,
        licenseURL: fields.licenseURL.trim() || undefined,
        sourceURL: fields.sourceUrl.trim() || undefined,
      };
      if (duplicateReference(references, reference)) {
        setStatus("This report is already in the library.");
        return;
      }
      onAdd(reference);
      setFields(empty);
      auto.current.clear();
      attempted.current = "";
      setStatus("Report added to the library.");
    } catch {
      setError("Could not add the report. Try again.");
    } finally { setPending(false); }
  }

  const input = (key: keyof Fields, label: string, required = false) => <label>{label}<input name={key} value={fields[key]} required={required}
    onChange={(event) => change(key, event.target.value)} /></label>;
  return <div className="webpage-entry">
    <form className="reference-fields" aria-label="Report details" onSubmit={(event) => void submit(event)}>
      <label>Report or PDF URL<input name="url" type="url" value={fields.url} required placeholder="https://example.org/report.pdf"
        onChange={(event) => change("url", event.target.value)} onBlur={() => void retrieve()} /></label>
      <button type="button" disabled={pending || !fields.url.trim()} onClick={() => void retrieve(true)}>{pending ? "Retrieving details…" : "Retrieve details"}</button>
      {input("title", "Report title", true)}
      <label>Author or organization (optional; leave blank for title-first citation)<textarea name="author" rows={2} value={fields.author}
        onChange={(event) => change("author", event.target.value)} /></label>
      {input("publisher", "Institution or publisher")}
      {input("place", "Publication place")}
      {input("issued", "Publication date (YYYY-MM-DD)")}
      {input("number", "Report number")}
      {input("license", "License or rights")}
      {input("licenseURL", "License URL")}
      {input("sourceUrl", "PDF URL (optional)")}
      <button type="submit" disabled={pending}>Add report to library</button>
    </form>
    {status && <p role="status">{status}</p>}
    {error && <p role="alert" className="reference-error">{error}</p>}
  </div>;
}
