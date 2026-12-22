import { DOMSerializer } from "@tiptap/pm/model";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { type CSSProperties, type MouseEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CitationStyle, Reference } from "../../shared/manuscript.ts";
import { noteDocument, noteSchema, type ReferenceNote } from "../../shared/reference-notes.ts";
import type { Target } from "../../shared/structure.ts";
import { CitationEdit, type CitationTarget } from "./CitationNode.tsx";
import { updateCitationPreview } from "./citation-preview.ts";
import { editorKeys, noteEditorExtensions } from "./editor-extensions.ts";
import { ReferenceEditor } from "./ReferenceEditor.tsx";
import type { ReferenceNotes } from "./reference-notes.ts";
import { highlightWords, indexNotes, searchNotes } from "./note-search.ts";
import { referenceInfo, referenceLabel } from "./references.ts";
import { PopupMenu } from "./shell/ContextMenu.tsx";
import { Icon } from "./shell/Icon.tsx";
import { setNoteTargets } from "./structure.ts";

export type ActiveNote = { id: string; editor: Editor };
/** A note to go to; the count makes asking for the same one again a new request. */
export type NoteRequest = { id: string; count: number };

/** Switches the page between the manuscript and the reference notes. */
export function ViewSwitch({ notes, count, onChange }: { notes: boolean; count: number; onChange: (notes: boolean) => void }) {
  return (
    <fieldset className="view-switch">
      <legend className="visually-hidden">Show</legend>
      <button type="button" aria-pressed={!notes} onClick={() => onChange(false)}>Manuscript</button>
      <button type="button" aria-pressed={notes} title="Reference notes" aria-label={count ? `Notes (${count})` : "Notes"} onClick={() => onChange(true)}>
        Notes{count > 0 && <span className="view-switch-count">{count}</span>}
      </button>
    </fieldset>
  );
}

const byLatest = (a: ReferenceNote, b: ReferenceNote) => b.updatedAt.localeCompare(a.updatedAt);
const shownReference = (notes: ReferenceNotes, note: ReferenceNote) => notes.entries.get(note.id) ?? note.reference;

/** The notes in the left panel, where the outline is for the manuscript. A search lists what it found, best first. */
export function NoteList({ notes, found, active, onOpen }: {
  notes: ReferenceNotes; found: string[] | null; active: string | null; onOpen: (id: string) => void;
}) {
  const listed = found ? found.flatMap((id) => notes.notes.find((note) => note.id === id) ?? [])
    : [...notes.notes].sort((a, b) => referenceLabel(shownReference(notes, a)).localeCompare(referenceLabel(shownReference(notes, b))));
  return (
    <nav className="outline" aria-label="Reference notes">
      {listed.length === 0 ? <p>{found ? "No notes match." : "Notes on your references appear here."}</p> : <ul>
        {listed.map((note) => {
          const reference = shownReference(notes, note);
          return <li key={note.id} className={note.id === active ? "current" : undefined}>
            <button type="button" className="note-link" title={referenceInfo(reference).title} aria-current={note.id === active ? "true" : undefined}
              onClick={() => onOpen(note.id)}>{referenceLabel(reference)}</button>
          </li>;
        })}
      </ul>}
    </nav>
  );
}

function editedOn(iso: string) {
  const date = new Date(iso);
  const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((day(new Date()) - day(date)) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function referenceLink(reference: Reference) {
  if (typeof reference.DOI === "string" && reference.DOI.trim()) {
    return { label: "DOI", href: `https://doi.org/${encodeURI(reference.DOI.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//u, ""))}` };
  }
  const url = typeof reference.URL === "string" ? URL.parse(reference.URL) : null;
  return url && ["http:", "https:"].includes(url.protocol) ? { label: "Link", href: url.href } : null;
}

export type NoteSettings = {
  references: Reference[]; citationStyle: CitationStyle; targets: Target[];
  proofing: { enabled: boolean; language: string; words: string[] };
};

/** A note's text as plain markup, until it is close enough to the screen to need an editor. */
function NotePreview({ note }: { note: ReferenceNote }) {
  const area = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    area.current?.replaceChildren(DOMSerializer.fromSchema(noteSchema).serializeFragment(noteDocument(note.document).content));
  }, [note.document]);
  return <div className="paper"><div ref={area} className="tiptap" /></div>;
}

/** A note's editor. It saves itself about a second after the last change. */
function NoteBody({ note, notes, settings, label, focus, onReady, onChanged, openLink }: {
  note: ReferenceNote; notes: ReferenceNotes; settings: NoteSettings; label: string; focus: number;
  onReady: (editor: Editor | null) => void; onChanged: () => void; openLink: () => void;
}) {
  const { report, save, saved, register, load, act, drop } = notes;
  const [conflict, setConflict] = useState<"changed" | "deleted" | null>(null);
  const revision = useRef(note.revision);
  const dirty = useRef(false);
  const blocked = useRef(false);
  const saving = useRef<Promise<boolean> | null>(null);
  const timer = useRef(0);
  const gone = useRef(false);
  const flushRef = useRef<() => Promise<boolean>>(async () => true);
  const linkRef = useRef(openLink);
  linkRef.current = openLink;
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;

  const schedule = useCallback((delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flushRef.current(), delay);
  }, []);
  const markDirty = useCallback(() => {
    dirty.current = true;
    report(note.id, "pending");
    changedRef.current();
    if (!blocked.current) schedule(1000);
  }, [note.id, report, schedule]);

  const editor = useEditor({
    extensions: noteEditorExtensions,
    content: note.document,
    onUpdate: markDirty,
    editorProps: {
      handleKeyDown: editorKeys(() => linkRef.current()),
      attributes: { "aria-label": `Note on ${label}`, "aria-multiline": "true", role: "textbox" },
    },
  }, []);

  const stop = useCallback((reason: "changed" | "deleted") => {
    blocked.current = true;
    window.clearTimeout(timer.current);
    setConflict(reason);
  }, []);

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    while (saving.current) await saving.current;
    if (!dirty.current) return true;
    if (blocked.current || !editor || editor.isDestroyed) return false;
    dirty.current = false;
    saving.current = (async () => {
      const result = await save(note.id, revision.current, editor.getJSON());
      if ("note" in result) {
        revision.current = result.note.revision;
        saved(result.note);
        if (dirty.current) schedule(1000);
        else report(note.id, "saved");
        return true;
      }
      // Deleted from here while it was being saved.
      if (gone.current) { report(note.id, "saved"); return true; }
      dirty.current = true;
      report(note.id, "failed");
      if ("conflict" in result) stop(result.conflict);
      else schedule(5000);
      return false;
    })();
    try { return await saving.current; } finally { saving.current = null; }
  }, [editor, note.id, report, save, saved, schedule, stop]);
  flushRef.current = flush;

  // Before the page is drawn, so nothing keeps acting on the editor of a note that has gone.
  useLayoutEffect(() => {
    if (!editor) return;
    gone.current = false;
    onReady(editor);
    const unregister = register(note.id, { flush: () => flushRef.current(), json: () => editor.getJSON() });
    return () => { gone.current = true; window.clearTimeout(timer.current); unregister(); onReady(null); };
  }, [editor, note.id, register, onReady]);

  // Another window saved this note: take its text, unless there is typing here that isn't saved.
  useEffect(() => {
    if (!editor || saving.current || note.revision <= revision.current) return;
    if (dirty.current) { stop("changed"); return; }
    revision.current = note.revision;
    editor.commands.setContent(note.document, { emitUpdate: false });
  }, [editor, note, stop]);

  useEffect(() => { if (editor) updateCitationPreview(editor, { references: settings.references, style: settings.citationStyle }); },
    [editor, settings.references, settings.citationStyle]);
  useEffect(() => { if (editor) setNoteTargets(editor, settings.targets); }, [editor, settings.targets]);
  useEffect(() => { editor?.commands.setProofing(settings.proofing); }, [editor, settings.proofing]);
  useEffect(() => { editor?.view.dom.setAttribute("aria-label", `Note on ${label}`); }, [editor, label]);
  useEffect(() => { if (editor && focus) editor.commands.focus("end", { scrollIntoView: false }); }, [editor, focus]);

  async function keepMine() {
    if (conflict === "deleted") {
      if (!editor || !await act({ action: "restore", note: { ...note, document: editor.getJSON() } })) return;
      dirty.current = false;
      report(note.id, "saved");
      revision.current = note.revision;
    } else {
      const latest = (await load())?.find(({ id }) => id === note.id);
      if (!latest) return;
      revision.current = latest.revision;
    }
    blocked.current = false;
    setConflict(null);
    await flush();
  }

  async function takeOther() {
    if (conflict === "deleted") { drop(note.id); return; }
    const latest = (await load())?.find(({ id }) => id === note.id);
    if (!latest || !editor) return;
    dirty.current = false;
    blocked.current = false;
    revision.current = latest.revision;
    editor.commands.setContent(latest.document, { emitUpdate: false });
    report(note.id, "saved");
    setConflict(null);
  }

  return <>
    {conflict && <div className="notice error note-conflict" role="alert">
      <span>{conflict === "deleted" ? "This note was deleted in another window." : "This note was changed in another window, so your recent edits here are not saved."}</span>
      <button type="button" onClick={() => void takeOther()}>{conflict === "deleted" ? "Discard it" : "Use the other version"}</button>
      <button type="button" onClick={() => void keepMine()}>{conflict === "deleted" ? "Keep it" : "Keep my version"}</button>
    </div>}
    <EditorContent className="paper" editor={editor} />
  </>;
}

function NoteCard({ note, notes, settings, cited, hidden, active, request, canvas, canAdd, onActive, onChanged, onUpdateReference, onAddReference, onDelete, openLink, onEditCitation }: {
  note: ReferenceNote; notes: ReferenceNotes; settings: NoteSettings; cited: number; hidden: boolean; active: boolean; request: number;
  canvas: HTMLElement | null; canAdd: boolean;
  onActive: (note: ActiveNote | null, id: string) => void; onChanged: () => void; onUpdateReference: (reference: Reference) => void;
  onAddReference: (reference: Reference) => void; onDelete: (note: ReferenceNote) => void; openLink: () => void;
  onEditCitation: (target: CitationTarget) => void;
}) {
  const card = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const editor = useRef<Editor | null>(null);
  const actions = useRef<HTMLButtonElement>(null);
  const entry = notes.entries.get(note.id);
  const reference = entry ?? note.reference;
  const { title, authors, year } = referenceInfo(reference);
  const label = referenceLabel(reference);
  const names = authors.split(", ");
  const source = [reference["container-title"], reference.publisher].find((value) => typeof value === "string" && value) as string | undefined;
  const link = referenceLink(reference);

  // Dozens of notes would make dozens of editors: each starts when its note comes near the screen, and then stays,
  // with its undo history.
  useEffect(() => {
    if (near || !card.current || !canvas) return;
    const observer = new IntersectionObserver((entries) => { if (entries.some(({ isIntersecting }) => isIntersecting)) setNear(true); },
      { root: canvas, rootMargin: "800px 0px" });
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [near, canvas]);

  // Going to a note puts the cursor at its end, once: not again when a search hides and shows it later.
  const [focus, setFocus] = useState(0);
  const shown = request > 0 && !hidden;
  useLayoutEffect(() => {
    if (!shown) return;
    setNear(true);
    setFocus((current) => Math.max(current, request));
  }, [shown, request]);

  const ready = useCallback((next: Editor | null) => {
    editor.current = next;
    if (!next) onActive(null, note.id);
  }, [note.id, onActive]);
  const activate = () => { if (editor.current) onActive({ id: note.id, editor: editor.current }, note.id); };

  return (
    <article ref={card} className={`note-card${active ? " is-active" : ""}`} aria-label={`${title} (${label})`} data-note={note.id} hidden={hidden}
      onFocusCapture={activate} onPointerDownCapture={activate}>
      <header className="note-header">
        {editing && entry ? <ReferenceEditor reference={entry} onCancel={() => setEditing(false)}
          onSave={(updated) => { onUpdateReference(updated); setEditing(false); }} /> : <>
          <div className="note-heading">
            <h2 className="note-title">{title}</h2>
            <button ref={actions} type="button" className="icon-button" aria-label={`Actions for the note on ${label}`} title="Actions" aria-haspopup="menu"
              aria-expanded={menu !== null} onClick={(event) => setMenu(event.currentTarget.getBoundingClientRect())}><Icon name="more" /></button>
          </div>
          <p className="note-byline">
            {[names.length > 6 ? `${names.slice(0, 6).join(", ")}, et al.` : authors, year, source].filter(Boolean).join(" · ")}
            {link && <>{" · "}<a href={link.href} target="_blank" rel="noreferrer">{link.label}</a></>}
          </p>
          <p className="note-meta">
            {entry ? cited ? `Cited ${cited === 1 ? "once" : `${cited}×`}` : "Not cited" : <span className="note-missing">Not in the library</span>}
            {" · "}Edited {editedOn(note.updatedAt)}
            {!entry && <button type="button" className="link-button" disabled={!canAdd} onClick={() => onAddReference(note.reference)}>Add back to library</button>}
          </p>
        </>}
      </header>
      <CitationEdit.Provider value={onEditCitation}>
        {near ? <NoteBody note={note} notes={notes} settings={settings} label={label} focus={focus} onReady={ready} onChanged={onChanged} openLink={openLink} />
          : <NotePreview note={note} />}
      </CitationEdit.Provider>
      {/* Outside the notes, whose zoom would move it. */}
      {menu && createPortal(<PopupMenu className="context-menu" label={`Note on ${label}`} button={menu} x={menu.left} y={menu.bottom + 4} onClose={() => setMenu(null)} restoreFocus={() => actions.current?.focus()}
        items={[
          { label: "Edit reference", disabled: !entry, onSelect: () => setEditing(true) },
          { label: "Delete note", onSelect: () => onDelete(note) },
        ]} />, document.body)}
    </article>
  );
}

/**
 * Every reference note, one after the other: each as tall as its text, the most recently edited first. The order is
 * settled when the view opens, so a note doesn't move while it is being written.
 */
export function ReferenceNotesView({ visible, notes, settings, citations, active, request, zoom, searchBox, canAdd, setCanvas, onFound, onActive, onChanged, onNew,
  onUpdateReference, onAddReference, onOpenTarget, openLink, onEditCitation }: {
  visible: boolean; notes: ReferenceNotes; settings: NoteSettings; citations: Record<string, number>; active: string | null;
  request: NoteRequest | null; zoom: number; searchBox: RefObject<HTMLInputElement | null>; canAdd: boolean;
  setCanvas: (canvas: HTMLElement | null) => void;
  /** The notes a search found, best match first, or null without a search. */
  onFound: (ids: string[] | null) => void;
  onActive: (note: ActiveNote | null, id: string) => void; onChanged: () => void; onNew: () => void;
  onUpdateReference: (reference: Reference) => void; onAddReference: (reference: Reference) => void;
  /** Goes to a place in the manuscript that a cross-reference points at. */
  onOpenTarget: (href: string) => void;
  openLink: () => void; onEditCitation: (target: CitationTarget) => void;
}) {
  const [canvas, setOwnCanvas] = useState<HTMLElement | null>(null);
  const [order, setOrder] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [deleted, setDeleted] = useState<ReferenceNote | null>(null);
  const undo = useRef<HTMLButtonElement>(null);
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const handled = useRef(0);
  const showCanvas = useCallback((element: HTMLElement | null) => { setOwnCanvas(element); setCanvas(element); }, [setCanvas]);
  const latest = useRef({ notes: notes.notes, active });
  latest.current = { notes: notes.notes, active };
  const cardOf = useCallback((id: string) => canvas?.querySelector<HTMLElement>(`[data-note="${id}"]`), [canvas]);

  // Opening the view sorts the notes, and keeps the note last used where it was on the screen.
  useLayoutEffect(() => {
    if (!visible) return;
    const { notes, active } = latest.current;
    const card = active && cardOf(active);
    anchor.current = active && card ? { id: active, top: card.getBoundingClientRect().top } : null;
    setOrder([...notes].sort(byLatest).map(({ id }) => id));
  }, [visible, cardOf]);
  // After the cards have moved into their order: go to the note asked for, or back to the one last used.
  useLayoutEffect(() => {
    const was = anchor.current;
    anchor.current = null;
    const wanted = request && request.count !== handled.current ? cardOf(request.id) : null;
    if (request && wanted && !wanted.hidden) {
      handled.current = request.count;
      wanted.scrollIntoView({ block: "start" });
      return;
    }
    const card = was && cardOf(was.id);
    if (was && card && canvas) canvas.scrollTop += card.getBoundingClientRect().top - was.top;
  });
  // A note that is new to the view goes to the top.
  useLayoutEffect(() => {
    const added = notes.notes.filter(({ id }) => !order.includes(id));
    if (added.length) setOrder([...added.sort(byLatest).map(({ id }) => id), ...order]);
  }, [notes.notes, order]);


  // What matches is worked out when the search changes, so a note never disappears or moves while it is being edited.
  const index = useRef<{ from: unknown[]; value: ReturnType<typeof indexNotes> } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Edits to the notes must not run the search again.
  const results = useMemo(() => {
    if (!query.trim()) return null;
    const from = [notes.notes, notes.entries];
    if (!index.current?.from.every((part, position) => part === from[position])) {
      index.current = { from, value: indexNotes(notes.notes.map((note) => ({ note, reference: shownReference(notes, note) }))) };
    }
    return searchNotes(index.current.value, query);
  }, [query, visible]);
  const found = useMemo(() => results && new Map(results.ids.map((id, position) => [id, position])), [results]);
  useEffect(() => onFound(results?.ids ?? null), [results, onFound]);
  useEffect(() => { if (results && visible && canvas) return highlightWords(canvas, results.words); }, [results, visible, canvas]);

  // Going to a note the search left out ends the search.
  const foundNow = useRef(found);
  foundNow.current = found;
  useLayoutEffect(() => {
    if (!request || !foundNow.current || foundNow.current.has(request.id)) return;
    beforeSearch.current = null;
    setQuery("");
  }, [request]);

  // Results show from the best one. Ending the search goes back to where the page was, or stays at a note used meanwhile.
  const beforeSearch = useRef<{ top: number; active: string | null } | null>(null);
  function search(value: string) {
    const card = active && cardOf(active);
    if (canvas && value.trim() && !query.trim()) beforeSearch.current = { top: canvas.scrollTop, active };
    if (!value.trim() && beforeSearch.current && card && active !== beforeSearch.current.active && !card.hidden) {
      anchor.current = { id: active, top: card.getBoundingClientRect().top };
      beforeSearch.current = null;
    }
    setQuery(value);
  }
  useLayoutEffect(() => {
    if (!canvas) return;
    if (results) canvas.scrollTop = 0;
    else if (beforeSearch.current) {
      canvas.scrollTop = beforeSearch.current.top;
      beforeSearch.current = null;
    }
  }, [results, canvas]);

  const byId = new Map(notes.notes.map((note) => [note.id, note]));
  const listed = order.flatMap((id) => byId.get(id) ?? []);
  if (found) listed.sort((a, b) => (found.get(a.id) ?? found.size) - (found.get(b.id) ?? found.size));
  const matches = found ? listed.filter(({ id }) => found.has(id)).length : 0;

  async function remove(note: ReferenceNote) {
    const removed = await notes.remove(note);
    if (!removed) return;
    onChanged();
    setDeleted(removed);
    window.requestAnimationFrame(() => undo.current?.focus());
  }

  async function putBack() {
    if (!deleted || !await notes.act({ action: "restore", note: deleted })) return;
    onChanged();
    setDeleted(null);
  }

  function followTarget(event: MouseEvent) {
    const link = (event.target as HTMLElement).closest?.<HTMLAnchorElement>("[data-cross-reference] a");
    if (!link) return;
    event.preventDefault();
    onOpenTarget(link.getAttribute("href") ?? "");
  }

  return (
    <main className={`canvas notes-canvas${visible ? "" : " view-hidden"}`} aria-label="Reference notes" tabIndex={-1}
      ref={showCanvas} onClickCapture={followTarget}>
      <div className="notes-column" style={{ "--zoom": zoom / 100 } as CSSProperties}>
        {notes.notes.length > 0 && <div className="notes-tools">
          <input ref={searchBox} className="notes-search" type="search" aria-label="Search notes" placeholder="Search notes" value={query} onChange={(event) => search(event.target.value)} />
          <button type="button" className="notes-new" onClick={onNew}><Icon name="plus" size={14} /> New note</button>
        </div>}
        {notes.error && <p role="alert" className="notice error">{notes.error}</p>}
        {deleted && <p role="status" className="notice note-deleted">
          <span>Deleted the note on {referenceLabel(shownReference(notes, deleted))}.</span>
          <button ref={undo} type="button" onClick={() => void putBack()}>Undo</button>
          <button type="button" className="icon-button" aria-label="Dismiss" onClick={() => setDeleted(null)}><Icon name="close" size={14} /></button>
        </p>}
        {notes.loaded && notes.notes.length === 0 && <div className="notes-empty">
          <p className="notes-hint">Keep notes on the references you find, before you know where they fit.</p>
          <button type="button" className="save-button" onClick={onNew}>New note</button>
        </div>}
        {notes.notes.length > 0 && <p role="status" className="notes-hint notes-found">
          {found && (matches === 0 ? "No notes match." : matches === 1 ? "1 note matches" : `${matches} notes match`)}
        </p>}
        {listed.map((note) => <NoteCard key={note.id} note={note} notes={notes} settings={settings} canvas={canvas} canAdd={canAdd}
          cited={citations[notes.entries.get(note.id)?.id ?? note.referenceId] ?? 0} hidden={Boolean(found && !found.has(note.id))}
          active={note.id === active} request={request?.id === note.id ? request.count : 0} onActive={onActive} onChanged={onChanged}
          onUpdateReference={onUpdateReference} onAddReference={onAddReference} onDelete={(entry) => void remove(entry)}
          openLink={openLink} onEditCitation={onEditCitation} />)}
      </div>
    </main>
  );
}
