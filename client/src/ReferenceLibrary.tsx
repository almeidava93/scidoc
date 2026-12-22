import { PanelClose } from "./shell/SidePanel.tsx";
import { type Editor, useEditorState } from "@tiptap/react";
import { type DragEvent, useEffect, useId, useRef, useState } from "react";
import { type CitationItem, type CitationStyle, citationStyleSchema, type Reference } from "../../shared/manuscript.ts";
import { changeCitation, citationCount, citationCounts, type CitationTarget } from "./CitationNode.tsx";
import { ReferenceEditor } from "./ReferenceEditor.tsx";
import { PubMedSearch } from "./PubMedSearch.tsx";
import { looksLikeBibTeX, referenceByline, referenceInfo, referenceLabel, searchReferences } from "./references.ts";
import { WebpageEntry } from "./WebpageEntry.tsx";
import { ReportEntry } from "./ReportEntry.tsx";
import { Icon } from "./shell/Icon.tsx";
import { citationStyleLabels } from "./shell/Toolbar.tsx";

type Tab = "library" | "add";

/** What pasted bibliography text would add, read before anything is added. */
type PastePreview = { added: Reference[]; duplicates: number; warnings: string[] } | { error: string };

/**
 * A box for BibTeX, RIS, CSL JSON, PubMed or EndNote XML text. It shows what it would add, with the entries
 * already in the library and any problems, and adds them only when asked.
 */
function PasteImport({ text, onText, references, onAdd }: {
  text: string; onText: (text: string) => void; references: Reference[]; onAdd: (added: Reference[]) => void;
}) {
  const [preview, setPreview] = useState<PastePreview | null>(null);
  useEffect(() => {
    if (!text.trim()) { setPreview(null); return; }
    let current = true;
    const timer = window.setTimeout(async () => {
      try {
        const { importBibliography, pastedFormat } = await import("./bibliography.ts");
        const format = pastedFormat(text);
        if (!format) throw new Error("This doesn't look like BibTeX, RIS, CSL JSON, PubMed or EndNote XML.");
        const result = await importBibliography(text, format, references);
        if (current) setPreview(result);
      } catch (reason) {
        if (current) setPreview({ error: reason instanceof Error ? reason.message : "This text could not be read." });
      }
    }, 250);
    return () => { current = false; window.clearTimeout(timer); };
  }, [text, references]);
  const count = preview && "added" in preview ? preview.added.length : 0;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return (
    <div className="reference-paste">
      <label>
        Paste BibTeX, RIS or CSL JSON
        <textarea value={text} rows={6} spellCheck={false} onChange={(event) => onText(event.target.value)}
          placeholder={"@article{silva2021,\n  title = {…},\n  author = {Silva, Ana},\n  year = {2021}\n}"} />
      </label>
      {preview && "error" in preview && <p role="alert" className="reference-error">{preview.error}</p>}
      {preview && "added" in preview && <>
        <p role="status">
          {[count ? plural(count, "new reference") : "No new references", preview.duplicates ? `${preview.duplicates} already in your library` : ""]
            .filter(Boolean).join(" · ")}
        </p>
        {preview.added.length > 0 && <ul className="reference-paste-list" aria-label="References to add">
          {preview.added.map((reference) => {
            const { title, authors, year } = referenceInfo(reference);
            return <li key={reference.id}><strong>{title}</strong><small>{[authors, year].filter(Boolean).join(" · ")}</small></li>;
          })}
        </ul>}
        {preview.warnings.filter((warning) => !/duplicate/u.test(warning)).length > 0 && <ul className="reference-error" aria-label="Paste warnings">
          {preview.warnings.filter((warning) => !/duplicate/u.test(warning)).map((warning) => <li key={warning}>{warning}</li>)}
        </ul>}
      </>}
      <button type="button" className="save-button" disabled={!count} onClick={() => {
        if (preview && "added" in preview) onAdd(preview.added);
      }}>{count ? `Add ${plural(count, "reference")}` : "Add references"}</button>
    </div>
  );
}

function LocatorHelp() {
  const description = useId();
  const [visible, setVisible] = useState(false);

  return (
    <span className="locator-help" onPointerLeave={(event) => {
      if (event.pointerType !== "touch" && !event.currentTarget.contains(document.activeElement)) setVisible(false);
    }}>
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
        Each reference can point to a place in the work: choose page, chapter, or section, then type it, such as
        12–14, 3, or 2.1. Leave it blank to cite the whole work.
      </span>
    </span>
  );
}

export function ReferenceLibrary({ editor, into, noted, onNote, pick = false, references, citationStyle, onCitationStyle, onImport, onRemove, onUpdate, onClose, target }: {
  /** The manuscript's editor, whose citations are counted. */
  editor: Editor;
  /** Where citing puts the citation: the manuscript, or the reference note with the cursor. */
  into: Editor | null;
  /** The references that have a note. */
  noted: ReadonlyMap<string, string>;
  /** Opens the note on a reference, starting one if it has none. */
  onNote: (reference: Reference) => void;
  /** Choosing the reference a new note is about, instead of citing. */
  pick?: boolean;
  references: Reference[];
  citationStyle: CitationStyle;
  onCitationStyle: (style: string) => void;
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
  // What a citation cited when opened for editing shows in its tray rather than the list, while it stays in it.
  const [cited] = useState(() => new Set((target?.node.attrs.items as CitationItem[] | undefined)?.map(({ referenceId }) => referenceId)));
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const filter = useRef<HTMLInputElement>(null);
  // The library is where citing happens; an empty one has nothing to cite yet, so the drawer opens on adding.
  const [tab, setTab] = useState<Tab>(target || references.length ? "library" : "add");
  const [pasted, setPasted] = useState("");
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [dragging, setDragging] = useState(false);
  const tabs = useId();
  const counts = useEditorState({ editor, selector: ({ editor }) => citationCounts(editor.state.doc) });
  /** The reference added last on its own, which can get a note straight away. */
  const [justAdded, setJustAdded] = useState<Reference | null>(null);
  // The library keeps references in the order they were added; the newest come first, ready to cite.
  const results = [...searchReferences(references, query)].reverse();
  const byId = new Map(references.map((reference) => [reference.id, reference]));
  const labelOf = (referenceId: string) => {
    const reference = byId.get(referenceId);
    return reference ? referenceLabel(reference) : referenceId;
  };
  // The panel is not modal, so follow the selection as the author moves around the manuscript.
  const canInsert = useEditorState({ editor: into, selector: ({ editor }) =>
    editor !== null && !editor.isDestroyed && editor.state.selection.$from.parent.type.contentMatch.matchType(editor.schema.nodes.citation) !== null });

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.show();
    // Opened to cite, so typing filters the library straight away.
    if (!target && tab === "library") filter.current?.focus();
  }, [target, tab]);

  /**
   * New references go into the library, which shows them first, marked as new; a single one is ticked, ready to cite.
   * The drawer then shows the library, except after a search result, so several results can be added in turn.
   */
  function added(list: Reference[], note: string, stay = false) {
    if (list.length) onImport(list);
    if (pick && list.length === 1) { onNote(list[0]); return; }
    setJustAdded(list.length === 1 ? list[0] : null);
    setQuery("");
    setFresh(new Set(list.map(({ id }) => id)));
    if (list.length === 1 && !target && !pick) {
      setSelection((current) => [...current, ...list.filter(({ id }) => !current.some(({ referenceId }) => referenceId === id))
        .map(({ id }) => ({ referenceId: id, label: "page" }))]);
    }
    setMessage(note);
    if (!stay) setTab("library");
  }

  async function readFile(file: File | undefined) {
    if (!file || importing) return;

    setImporting(true);
    setError("");
    setWarnings([]);
    setMessage("");
    try {
      const [source, { importBibliography }] = await Promise.all([file.text(), import("./bibliography.ts")]);
      if (!dialog.current?.open) return;
      const { added: found, warnings } = await importBibliography(source, file.name, references);
      if (!dialog.current?.open) return;
      setWarnings(warnings);
      added(found, `Imported ${found.length} ${found.length === 1 ? "reference" : "references"}.`);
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
    if (!into) return;
    const applied = target ? changeCitation(into, target, items)
      : into.commands.insertContent({ type: "citation", attrs: { items } });
    if (applied) {
      dialog.current?.close();
      into.commands.focus();
    } else if (target) {
      setError("This citation changed while you were editing it. Close the picker and try again.");
    }
  }

  return (
    <dialog ref={dialog} className="side-panel reference-library" aria-labelledby="reference-library-title" onClose={onClose} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); event.currentTarget.close(); } }}>
      <header className="reference-header">
        <h2 id="reference-library-title" className={target || pick ? undefined : "visually-hidden"}>{target ? "Edit citation" : pick ? "New note" : "Reference library"}</h2>
        <PanelClose onClose={() => dialog.current?.close()} />
      </header>
      {/* A setting for the whole manuscript, apart from finding and citing; editing one citation doesn't need it. */}
      {!target && !pick && <label className="reference-style">Citation style
        <select className="reference-style-select" value={citationStyle} onChange={(event) => onCitationStyle(event.target.value)}>
          {citationStyleSchema.options.map((style) => <option key={style} value={style}>{citationStyleLabels[style]}</option>)}
        </select>
      </label>}
      <div className="reference-tabs" role="tablist" aria-label="Reference library">
        <button type="button" role="tab" id={`${tabs}-library`} aria-controls={`${tabs}-library-panel`} aria-selected={tab === "library"}
          onClick={() => setTab("library")}>Library <span className="reference-tab-count">{references.length}</span></button>
        <button type="button" role="tab" id={`${tabs}-add`} aria-controls={`${tabs}-add-panel`} aria-selected={tab === "add"}
          onClick={() => setTab("add")}><Icon name="plus" size={14} /> Add references</button>
      </div>
      {importing && <p role="status">Importing…</p>}
      {message && <p role="status">{message}{justAdded && !target && references.some(({ id }) => id === justAdded.id) && <>
        {" "}<button type="button" className="link-button" onClick={() => onNote(justAdded)}>{noted.has(justAdded.id) ? "Open note" : "Add note"}</button></>}</p>}
      {error && <p role="alert" className="reference-error">{error}</p>}
      {warnings.length > 0 && <ul className="reference-error" aria-label="Import warnings">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      <div className="reference-tab-panel" role="tabpanel" id={`${tabs}-library-panel`} aria-labelledby={`${tabs}-library`} hidden={tab !== "library"}>
        <div className="reference-fields">
          <label>Filter library<input ref={filter} type="search" value={query} placeholder="Title, author, year, DOI, PMID, or key"
            onChange={(event) => setQuery(event.target.value)}
            onPaste={(event) => {
              // BibTeX pasted here is meant to be imported, not searched for.
              const text = event.clipboardData.getData("text/plain");
              if (!looksLikeBibTeX(text)) return;
              event.preventDefault();
              setPasted(text);
              setTab("add");
            }} /></label>
        </div>
        {pick && references.length > 0 && <p className="reference-hint">Choose the reference to write about, or add a new one.</p>}
        {target && <p className="reference-hint">Tick another reference to add it to this citation.</p>}
        <ul className="reference-results" aria-label="References">
          {results.map((reference) => {
            const { title, authors, year } = referenceInfo(reference);
            const checked = selection.some(({ referenceId }) => referenceId === reference.id);
            if (checked && cited.has(reference.id)) return null;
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
                    <small>{cited ? `It is cited ${cited === 1 ? "once" : `${cited} times`}. Those citations are removed from the text too.` : "It is not cited in the manuscript."}{noted.has(reference.id) && " Your note on it is kept."}</small>
                  </span>
                  <button type="button" className="danger-button" onClick={() => {
                    onRemove(reference.id);
                    setSelection((current) => current.filter(({ referenceId }) => referenceId !== reference.id));
                    setRemoving(null);
                    setJustAdded(null);
                    setMessage(`Removed ${title}.`);
                  }}>Remove</button>
                  <button type="button" onClick={() => setRemoving(null)}>Cancel</button>
                </li>
              );
            }
            if (pick) {
              return (
                <li key={reference.id} className={`reference-row${fresh.has(reference.id) ? " reference-new" : ""}`}>
                  <button type="button" className="reference-pick" onClick={() => onNote(reference)}>
                    <strong className="reference-title">{title}</strong>
                    <small>{referenceByline(reference)}</small>
                    {noted.has(reference.id) && <small>Has a note: open it</small>}
                  </button>
                </li>
              );
            }
            return (
              <li key={reference.id} className={`reference-row${fresh.has(reference.id) ? " reference-new" : ""}`}
                title={[title, authors, year, reference.id].filter(Boolean).join("\n")}>
                <label>
                  <input type="checkbox" checked={checked} onChange={(event) => {
                    const selected = event.target.checked;
                    setSelection((current) => selected
                      ? [...current, { referenceId: reference.id, label: "page" }]
                      : current.filter(({ referenceId }) => referenceId !== reference.id));
                  }} />
                  <span>
                    <strong className="reference-title">{title}</strong>
                    <small>{referenceByline(reference)}</small>
                    <small className="reference-cited">
                      {fresh.has(reference.id) && <span className="reference-new-tag">New</span>}
                      {counts[reference.id] ? `Cited ${counts[reference.id] === 1 ? "once" : `${counts[reference.id]}×`}` : "Not cited"}
                    </small>
                  </span>
                </label>
                {!target && <>
                  <button type="button" className={`reference-delete reference-note${noted.has(reference.id) ? " has-note" : ""}`}
                    aria-label={`${noted.has(reference.id) ? "Open the note on" : "Add a note on"} ${title}`} title={noted.has(reference.id) ? "Open note" : "Add note"}
                    onClick={() => onNote(reference)}>
                    <Icon name="note" size={14} />
                  </button>
                  <button type="button" className="reference-delete" aria-label={`Edit ${title}`} title="Edit details"
                    disabled={!editor.isEditable} onClick={() => { setMessage(""); setRemoving(null); setEditing(reference.id); }}>
                    <Icon name="pencil" size={14} />
                  </button>
                  <button type="button" className="reference-delete" aria-label={`Remove ${title} from the library`} title="Remove from library"
                    disabled={!editor.isEditable} onClick={() => { setMessage(""); setEditing(null); setRemoving(reference.id); }}>
                    <Icon name="trash" size={14} />
                  </button>
                </>}
              </li>
            );
          })}
        </ul>
        {!results.length && (references.length ? <p>No matching references in the library.</p> : (
          <p className="reference-empty">No references yet. <button type="button" className="link-button" onClick={() => setTab("add")}>Add references</button> by searching PubMed or preprints, from a file, or by pasting BibTeX.</p>
        ))}
      </div>
      <div className="reference-tab-panel reference-add" role="tabpanel" id={`${tabs}-add-panel`} aria-labelledby={`${tabs}-add`} hidden={tab !== "add"}>
        <section aria-labelledby={`${tabs}-search`}>
          <h3 id={`${tabs}-search`}>Search online</h3>
          <PubMedSearch references={references}
            onAdd={(reference) => added([reference], `Added “${referenceInfo(reference).title}” to the library${target || pick ? "" : ", ticked to cite"}.`, true)}
            webpage={<WebpageEntry references={references} onAdd={(reference) => added([reference], `Added ${referenceInfo(reference).title}.`)} />}
            report={<ReportEntry references={references} onAdd={(reference) => added([reference], `Added ${referenceInfo(reference).title}.`)} />} />
        </section>
        <section aria-labelledby={`${tabs}-file`}>
          <h3 id={`${tabs}-file`}>Import a file</h3>
          <label className={`reference-drop${dragging ? " is-dragging" : ""}`}
            onDragOver={(event: DragEvent) => { event.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event: DragEvent) => { event.preventDefault(); setDragging(false); void readFile(event.dataTransfer.files[0]); }}>
            <span>Import bibliography</span>
            <small>Choose or drop a BibTeX (.bib), RIS, CSL JSON, PubMed (.nbib) or EndNote XML file</small>
            <input type="file" accept=".bib,.bibtex,.ris,.json,.nbib,.xml" disabled={importing} onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              void readFile(file);
            }} />
          </label>
        </section>
        <section aria-labelledby={`${tabs}-paste`}>
          <h3 id={`${tabs}-paste`}>Paste</h3>
          <PasteImport text={pasted} onText={setPasted} references={references} onAdd={(list) => {
            setPasted("");
            added(list, `Added ${list.length} ${list.length === 1 ? "reference" : "references"}.`);
          }} />
        </section>
      </div>
      {/*
        The citation being built stays in view above its button, whatever the list's scroll: each reference by its
        authors and year, with its locator. Editing a citation starts here, with what it already cites.
      */}
      {tab === "library" && !editing && !pick && <footer className="reference-footer">
        {(selection.length > 0 || target) && <fieldset className="citation-selection">
          <legend>{target ? "In this citation" : "In the new citation"} <LocatorHelp /></legend>
          {!selection.length && <p className="reference-hint">Nothing: updating removes the citation.</p>}
          <ul className="citation-tray">
            {selection.map((item) => {
              const name = labelOf(item.referenceId);
              return (
                <li className="citation-locator" key={item.referenceId} title={byId.get(item.referenceId) ? referenceInfo(byId.get(item.referenceId) as Reference).title : item.referenceId}>
                  <span className="citation-tray-name">{name}</span>
                  <select aria-label={`Locator type for ${name}`} value={item.label ?? "page"} onChange={(event) => {
                    const label = event.target.value;
                    setSelection((current) => current.map((entry) => entry.referenceId === item.referenceId ? { ...entry, label } : entry));
                  }}>
                    <option value="page">p.</option>
                    <option value="chapter">ch.</option>
                    <option value="section">sec.</option>
                  </select>
                  <input aria-label={`Locator for ${name}`} placeholder="—" value={item.locator ?? ""} onChange={(event) => {
                    const locator = event.target.value;
                    setSelection((current) => current.map((entry) => entry.referenceId === item.referenceId ? { ...entry, locator } : entry));
                  }} />
                  <button type="button" className="citation-tray-remove" aria-label={`Remove ${name} from the citation`} title="Remove from the citation" onClick={() => {
                    setSelection((current) => current.filter(({ referenceId }) => referenceId !== item.referenceId));
                  }}><Icon name="close" size={12} /></button>
                </li>
              );
            })}
          </ul>
        </fieldset>}
        <div className="reference-footer-actions">
          {!target && !canInsert && <small>{into === editor ? "Place the cursor in manuscript text" : "Place the cursor in a note"} before inserting a citation.</small>}
          <button type="button" className="save-button" disabled={(!target && (!selection.length || !canInsert)) || importing} onClick={insert}>
            {target ? selection.length ? "Update citation" : "Remove citation" : selection.length > 1 ? `Insert citation (${selection.length})` : "Insert citation"}
          </button>
        </div>
      </footer>}
    </dialog>
  );
}
