import { type Editor, useEditorState } from "@tiptap/react";
import { type ChangeEvent, useEffect, useId, useRef, useState } from "react";
import type { CitationItem, Reference } from "../../shared/manuscript.ts";
import { changeCitation, citationCount, type CitationTarget } from "./CitationNode.tsx";
import { ReferenceEditor } from "./ReferenceEditor.tsx";
import { PubMedSearch } from "./PubMedSearch.tsx";
import { referenceInfo, searchReferences } from "./references.ts";
import { WebpageEntry } from "./WebpageEntry.tsx";
import { ReportEntry } from "./ReportEntry.tsx";
import { Icon } from "./shell/Icon.tsx";

function LocatorHelp() {
  const description = useId();
  const [visible, setVisible] = useState(false);

  return (
    <span className="locator-help" onPointerLeave={(event) => {
      if (event.pointerType !== "touch" && !event.currentTarget.contains(document.activeElement)) setVisible(false);
    }}>
      Citation group
      <button
        type="button"
        className="locator-help-button"
        aria-label="About locator type and locator"
        aria-describedby={description}
        onPointerEnter={(event) => { if (event.pointerType !== "touch") setVisible(true); }}
        onFocus={() => setVisible(true)}
        onBlur={() => setVisible(false)}
        onClick={() => setVisible(true)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && visible) {
            event.preventDefault();
            event.stopPropagation();
            setVisible(false);
          }
        }}
      >
        ⓘ
      </button>
      <span id={description} role="tooltip" className="locator-tip" hidden={!visible}>
        <strong>Locator type</strong> is the kind of location, such as Page, Chapter, or Section.
        {" "}<strong>Locator</strong> is the specific place, such as pages 12–14, chapter 3, or section 2.1.
        {" "}Leave Locator blank to cite the whole work.
      </span>
    </span>
  );
}

export function ReferenceLibrary({ editor, references, onImport, onRemove, onUpdate, onClose, target }: {
  editor: Editor;
  references: Reference[];
  onImport: (added: Reference[]) => void;
  /** Replaces a library entry with an edited copy; its citation key stays the same. */
  onUpdate: (reference: Reference) => void;
  /** Removes a reference from the library and from every citation of it. */
  onRemove: (referenceId: string) => void;
  onClose: () => void;
  target?: CitationTarget;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<CitationItem[]>(target?.node.attrs.items ?? []);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const filter = useRef<HTMLInputElement>(null);
  // The library keeps references in the order they were added; the newest come first, ready to cite.
  const results = [...searchReferences(references, query)].reverse();
  // The panel is not modal, so follow the selection as the author moves around the manuscript.
  const canInsert = useEditorState({ editor, selector: ({ editor }) =>
    editor.state.selection.$from.parent.type.contentMatch.matchType(editor.schema.nodes.citation) !== null });

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.show();
    // Opened to cite, so typing filters the library straight away.
    if (!target) filter.current?.focus();
  }, [target]);

  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || importing) return;

    setImporting(true);
    setError("");
    setWarnings([]);
    setMessage("");
    try {
      const [source, { importBibliography }] = await Promise.all([file.text(), import("./bibliography.ts")]);
      if (!dialog.current?.open) return;
      const { added, warnings } = await importBibliography(source, file.name, references);
      if (!dialog.current?.open) return;
      if (added.length) onImport(added);
      setMessage(`Imported ${added.length} ${added.length === 1 ? "reference" : "references"}.`);
      setWarnings(warnings);
    } catch (reason) {
      setError(`Could not import ${file.name}: ${reason instanceof Error ? reason.message : "Invalid bibliography file."}`);
    } finally {
      setImporting(false);
    }
  }

  function insert() {
    const items = selection.map(({ referenceId, locator, label }) => (
      locator?.trim() ? { referenceId, locator: locator.trim(), label: label ?? "page" } : { referenceId }
    ));
    const applied = target ? changeCitation(editor, target, items)
      : editor.commands.insertContent({ type: "citation", attrs: { items } });
    if (applied) {
      dialog.current?.close();
      editor.commands.focus();
    } else if (target) {
      setError("This citation changed while you were editing it. Close the picker and try again.");
    }
  }

  return (
    <dialog ref={dialog} className="side-panel reference-library" aria-labelledby="reference-library-title" onClose={onClose} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); event.currentTarget.close(); } }}>
      <header className="reference-header">
        <h2 id="reference-library-title">{target ? "Edit citation" : "Reference library"}</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <PubMedSearch references={references} onAdd={(reference) => { onImport([reference]); setQuery(""); }}
        webpage={<WebpageEntry references={references} onAdd={(reference) => { onImport([reference]); setQuery(""); }} />}
        report={<ReportEntry references={references} onAdd={(reference) => { onImport([reference]); setQuery(""); }} />} />
      <div className="reference-fields">
        <label>Import bibliography<input type="file" accept=".bib,.bibtex,.ris,.json,.nbib,.xml" onChange={readFile} disabled={importing} /></label>
        <label>Filter library<input ref={filter} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Title, author, year, DOI, PMID, or key" /></label>
      </div>
      {importing && <p role="status">Importing…</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert" className="reference-error">{error}</p>}
      {warnings.length > 0 && <ul className="reference-error" aria-label="Import warnings">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      <ul className="reference-results" aria-label="References">
        {results.map((reference) => {
          const { title, authors, year } = referenceInfo(reference);
          const checked = selection.some(({ referenceId }) => referenceId === reference.id);
          if (editing === reference.id) {
            return (
              <li key={reference.id}>
                <ReferenceEditor reference={reference} onCancel={() => setEditing(null)} onSave={(updated) => {
                  onUpdate(updated);
                  setEditing(null);
                  setMessage(`Saved changes to ${referenceInfo(updated).title}.`);
                }} />
              </li>
            );
          }
          if (removing === reference.id) {
            const cited = citationCount(editor.state.doc, reference.id);
            return (
              <li key={reference.id} className="reference-remove">
                <span>
                  <strong>Remove “{title}” from the library?</strong>
                  <small>{cited ? `It is cited ${cited === 1 ? "once" : `${cited} times`}. Those citations are removed from the text too.` : "It is not cited in the manuscript."}</small>
                </span>
                <button type="button" className="danger-button" onClick={() => {
                  onRemove(reference.id);
                  setSelection((current) => current.filter(({ referenceId }) => referenceId !== reference.id));
                  setRemoving(null);
                  setMessage(`Removed ${title}.`);
                }}>Remove</button>
                <button type="button" onClick={() => setRemoving(null)}>Cancel</button>
              </li>
            );
          }
          return (
            <li key={reference.id} className="reference-row">
              <label>
                <input type="checkbox" checked={checked} onChange={(event) => {
                  const selected = event.target.checked;
                  setSelection((current) => selected
                    ? [...current, { referenceId: reference.id, label: "page" }]
                    : current.filter(({ referenceId }) => referenceId !== reference.id));
                }} />
                <span><strong>{title}</strong><small>{[authors, year, reference.id].filter(Boolean).join(" · ")}</small></span>
              </label>
              <button type="button" className="reference-delete" aria-label={`Edit ${title}`} title="Edit details"
                disabled={!editor.isEditable} onClick={() => { setMessage(""); setRemoving(null); setEditing(reference.id); }}>
                <Icon name="pencil" size={14} />
              </button>
              <button type="button" className="reference-delete" aria-label={`Remove ${title} from the library`} title="Remove from library"
                disabled={!editor.isEditable} onClick={() => { setMessage(""); setEditing(null); setRemoving(reference.id); }}>
                <Icon name="trash" size={14} />
              </button>
            </li>
          );
        })}
      </ul>
      {!results.length && <p>{references.length ? "No matching references in the library." : "Look up a reference, add a webpage, or import a bibliography file."}</p>}
      {selection.length > 0 && (
        <fieldset className="citation-selection">
          <legend><LocatorHelp /></legend>
          {selection.map((item) => (
            <div className="citation-locator" key={item.referenceId}>
              <span>{item.referenceId}</span>
              <label>
                Locator type
                <select aria-label={`Locator type for ${item.referenceId}`} value={item.label ?? "page"} onChange={(event) => {
                  const label = event.target.value;
                  setSelection((current) => current.map((entry) => entry.referenceId === item.referenceId ? { ...entry, label } : entry));
                }}>
                  <option value="page">Page</option>
                  <option value="chapter">Chapter</option>
                  <option value="section">Section</option>
                </select>
              </label>
              <label>
                Locator
                <input aria-label={`Locator for ${item.referenceId}`} value={item.locator ?? ""} onChange={(event) => {
                  const locator = event.target.value;
                  setSelection((current) => current.map((entry) => entry.referenceId === item.referenceId ? { ...entry, locator } : entry));
                }} />
              </label>
              <button type="button" aria-label={`Remove ${item.referenceId} from citation group`} onClick={() => {
                setSelection((current) => current.filter(({ referenceId }) => referenceId !== item.referenceId));
              }}>Remove</button>
            </div>
          ))}
        </fieldset>
      )}
      <footer className="reference-footer">
        {!target && !canInsert && <small>Place the cursor in manuscript text before inserting a citation.</small>}
        <button type="button" className="save-button" disabled={(!target && (!selection.length || !canInsert)) || importing} onClick={insert}>
          {target ? selection.length ? "Update citation" : "Remove citation" : "Insert citation"}
        </button>
      </footer>
    </dialog>
  );
}
