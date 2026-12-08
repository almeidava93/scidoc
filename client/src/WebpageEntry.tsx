import { type FormEvent, useState } from "react";
import type { Reference } from "../../shared/manuscript.ts";
import { duplicateReference } from "./references.ts";

export function WebpageEntry({ onAdd, references }: { onAdd: (reference: Reference) => void; references: Reference[] }) {
  const [error, setError] = useState("");
  const [added, setAdded] = useState("");
  const [pending, setPending] = useState(false);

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
        <label>Webpage URL<input name="url" type="url" placeholder="https://example.org/page" required /></label>
        <label>Page title<input name="title" required /></label>
        <label>Website name<input name="site" /></label>
        <label>Author or organization (one per line)<textarea name="author" rows={2} /></label>
        <label>Publication date<input name="issued" type="date" /></label>
        <label>Access date<input name="accessed" type="date" /></label>
        <button type="submit" disabled={pending}>Add webpage to library</button>
      </form>
      {error && <p role="alert" className="reference-error">{error}</p>}
      {added && <p role="status">{added}</p>}
    </div>
  );
}
