import { type FormEvent, useEffect, useRef, useState } from "react";
import type { Reference } from "../../shared/manuscript.ts";

/**
 * Edits a library entry in place: the usual bibliographic fields, or the whole entry as CSL JSON
 * for anything else. Only the fields the user changes are rewritten, so details SciDoc has no
 * field for, such as editors or a structured date, are kept. The citation key never changes,
 * so every citation of the entry stays linked.
 */

const types: [string, string][] = [
  ["article-journal", "Journal article"], ["article", "Preprint or article"], ["book", "Book"], ["chapter", "Book chapter"],
  ["paper-conference", "Conference paper"], ["report", "Report"], ["thesis", "Thesis"], ["webpage", "Webpage"],
  ["dataset", "Dataset"], ["software", "Software"], ["document", "Other document"],
];

type Field = "type" | "title" | "authors" | "issued" | "container" | "volume" | "issue" | "page" | "publisher" | "place" | "DOI" | "PMID" | "URL";
type Fields = Record<Field, string>;
type Name = { family?: unknown; given?: unknown; literal?: unknown };

const text = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value) : "";

function nameLine(name: Name) {
  if (text(name.literal)) return text(name.literal);
  return [text(name.family), text(name.given)].filter(Boolean).join(", ");
}

/** "Family, Given" is a person; a line without a comma is an organization or a name to print as written. */
function parseName(line: string) {
  const [family, ...given] = line.split(",");
  return given.length ? { family: family.trim(), given: given.join(",").trim() } : { literal: line.trim() };
}

function dateText(value: unknown) {
  const parts = value && typeof value === "object" && "date-parts" in value ? (value as { "date-parts": unknown })["date-parts"] : undefined;
  if (Array.isArray(parts) && Array.isArray(parts[0])) {
    return parts[0].map((part: unknown, index: number) => index ? String(part).padStart(2, "0") : String(part)).join("-");
  }
  return value && typeof value === "object" && "raw" in value ? text((value as { raw: unknown }).raw) : "";
}

function fieldsOf(reference: Reference): Fields {
  const names = Array.isArray(reference.author) ? reference.author as Name[] : [];
  return {
    type: reference.type, title: text(reference.title), authors: names.map(nameLine).filter(Boolean).join("\n"),
    issued: dateText(reference.issued), container: text(reference["container-title"]), volume: text(reference.volume),
    issue: text(reference.issue), page: text(reference.page), publisher: text(reference.publisher),
    place: text(reference["publisher-place"]), DOI: text(reference.DOI), PMID: text(reference.PMID), URL: text(reference.URL),
  };
}

const plain: Partial<Record<Field, string>> = {
  title: "title", container: "container-title", volume: "volume", issue: "issue", page: "page", publisher: "publisher",
  place: "publisher-place", DOI: "DOI", PMID: "PMID", URL: "URL",
};

/** The entry with the changed fields written back; an emptied field is removed. */
function applyFields(reference: Reference, before: Fields, after: Fields): Reference {
  const next: Record<string, unknown> = { ...reference };
  for (const field of Object.keys(after) as Field[]) {
    if (after[field] === before[field]) continue;
    const value = after[field].trim();
    if (field === "type") next.type = value;
    else if (field === "authors") {
      const lines = value.split("\n").map((line) => line.trim()).filter(Boolean);
      if (lines.length) next.author = lines.map(parseName);
      else delete next.author;
    } else if (field === "issued") {
      if (value) next.issued = { "date-parts": [value.split("-").map(Number)] };
      else delete next.issued;
    } else {
      const key = plain[field] as string;
      if (value) next[key] = value;
      else delete next[key];
    }
  }
  return next as Reference;
}

export function ReferenceEditor({ reference, onSave, onCancel }: {
  reference: Reference; onSave: (reference: Reference) => void; onCancel: () => void;
}) {
  const [initial] = useState(() => fieldsOf(reference));
  const [fields, setFields] = useState(initial);
  const [json, setJson] = useState<string | null>(null);
  const [error, setError] = useState("");
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => { first.current?.focus(); }, []);

  const change = (field: Field, value: string) => setFields((current) => ({ ...current, [field]: value }));
  const input = (field: Field, label: string, extra: { placeholder?: string; inputMode?: "numeric" } = {}) => (
    <label>{label}<input name={field} value={fields[field]} onChange={(event) => change(field, event.target.value)} {...extra} /></label>
  );

  function save(event: FormEvent) {
    event.preventDefault();
    if (json !== null) {
      let parsed: unknown;
      try { parsed = JSON.parse(json); } catch { return setError("The CSL JSON is not valid JSON."); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return setError("The CSL JSON must be one object.");
      const entry = parsed as Record<string, unknown>;
      if (entry.id !== reference.id) return setError(`Keep the citation key "${reference.id}" as the id, so citations stay linked.`);
      if (typeof entry.type !== "string" || !entry.type) return setError("The entry needs a type, such as \"article-journal\".");
      return onSave(entry as Reference);
    }
    if (fields.issued.trim() && !/^\d{4}(?:-(?:0?[1-9]|1[0-2])(?:-(?:0?[1-9]|[12]\d|3[01]))?)?$/u.test(fields.issued.trim())) {
      return setError("Enter the date as a year, or as YYYY-MM or YYYY-MM-DD.");
    }
    onSave(applyFields(reference, initial, fields));
  }

  const known = types.some(([value]) => value === fields.type);
  return (
    <form className="reference-fields reference-editor" aria-label={`Edit ${initial.title || reference.id}`} onSubmit={save}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); } }}>
      <p className="reference-key">Citation key <code>{reference.id}</code></p>
      {json === null ? <>
        <label>Type<select name="type" className="reference-editor-type" value={fields.type} onChange={(event) => change("type", event.target.value)}>
          {!known && <option value={fields.type}>{fields.type}</option>}
          {types.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Title<input ref={first} name="title" value={fields.title} onChange={(event) => change("title", event.target.value)} /></label>
        <label>Authors, one per line as Family, Given; an organization as written
          <textarea name="authors" rows={3} value={fields.authors} onChange={(event) => change("authors", event.target.value)} /></label>
        {input("issued", "Date", { placeholder: "YYYY, YYYY-MM or YYYY-MM-DD" })}
        {input("container", fields.type === "webpage" ? "Website" : fields.type === "chapter" ? "Book title" : "Journal or container")}
        <div className="reference-editor-row">
          {input("volume", "Volume")}
          {input("issue", "Issue")}
          {input("page", "Pages")}
        </div>
        <div className="reference-editor-row">
          {input("publisher", "Publisher")}
          {input("place", "Place")}
        </div>
        {input("DOI", "DOI")}
        <div className="reference-editor-row">
          {input("PMID", "PMID", { inputMode: "numeric" })}
          {input("URL", "URL")}
        </div>
      </> : (
        <label>CSL JSON<textarea name="csl" rows={14} spellCheck={false} value={json} onChange={(event) => setJson(event.target.value)} /></label>
      )}
      {error && <p role="alert" className="reference-error">{error}</p>}
      <div className="reference-editor-actions">
        <button type="button" className="link-button" onClick={() => {
          setError("");
          setJson(json === null ? JSON.stringify(applyFields(reference, initial, fields), null, 2) : null);
        }}>{json === null ? "Edit as CSL JSON" : "Back to the form"}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary-button">Save</button>
      </div>
    </form>
  );
}
