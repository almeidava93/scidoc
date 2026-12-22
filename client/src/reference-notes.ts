import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import type { Doc } from "yjs";
import { liveDraft } from "../../shared/live-draft.ts";
import type { Reference } from "../../shared/manuscript.ts";
import type { NoteAction, NotesFile, ReferenceNote } from "../../shared/reference-notes.ts";
import { duplicateReference } from "./references.ts";
import { newCommentId } from "./shell/comments.ts";

/** In a live draft, changes to notes are announced with this setting so other windows reload them. */
export const liveNotesSignal = "notesRevision";

type SaveResult = { note: ReferenceNote } | { conflict: "changed" | "deleted" } | { failed: true };
/** What an open note offers: saving what was typed now, and its text as it is. */
type OpenNote = { flush: () => Promise<boolean>; json: () => JSONContent };
type Status = "pending" | "failed";

async function post(action: NoteAction) {
  return fetch("/api/reference-notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action) });
}

/** The project's reference notes, loaded once and again whenever another window may have changed them. */
export function useReferenceNotes(document: Doc | undefined, references: Reference[]) {
  const [notes, setNotes] = useState<ReferenceNote[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [statuses, setStatuses] = useState<Record<string, Status>>({});
  const latest = useRef(0);
  const unsaved = useRef(new Set<string>());
  const open = useRef(new Map<string, OpenNote>());

  const announce = useCallback(() => {
    if (document) liveDraft(document).settings.set(liveNotesSignal, newCommentId());
  }, [document]);

  /** Takes the server's notes, keeping newer text saved meanwhile and notes with typing not saved yet. */
  const take = useCallback((file: NotesFile) => {
    setNotes((current) => {
      const known = new Map(current.map((note) => [note.id, note]));
      const next = file.notes.map((note) => {
        const mine = known.get(note.id);
        if (!mine || mine.revision < note.revision) return note;
        return JSON.stringify(mine.reference) === JSON.stringify(note.reference) ? mine : { ...mine, reference: note.reference };
      });
      const listed = new Set(file.notes.map(({ id }) => id));
      return [...next, ...current.filter(({ id }) => !listed.has(id) && unsaved.current.has(id))];
    });
    setLoaded(true);
    setError("");
  }, []);

  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const response = await fetch("/api/reference-notes", { cache: "no-store" });
      const file = await response.json();
      if (!response.ok) throw new Error(file.error);
      if (request === latest.current) take(file);
      return (file as NotesFile).notes;
    } catch {
      if (request === latest.current) setError("Could not load the reference notes.");
      return null;
    }
  }, [take]);

  /** Applies a change other than to a note's text. Answers with every note, or null when it failed. */
  const act = useCallback(async (action: Exclude<NoteAction, { action: "save" }>) => {
    latest.current++;
    try {
      const response = await post(action);
      const file = await response.json();
      if (!response.ok) throw new Error(file.error);
      take(file);
      announce();
      return (file as NotesFile).notes;
    } catch (reason) {
      setError(reason instanceof Error && reason.message ? reason.message : "Could not save the reference notes.");
      return null;
    }
  }, [take, announce]);

  const report = useCallback((id: string, status: Status | "saved") => {
    if (status === "saved") unsaved.current.delete(id);
    else unsaved.current.add(id);
    setStatuses((current) => {
      if (status === "saved" ? !(id in current) : current[id] === status) return current;
      const { [id]: _, ...rest } = current;
      return status === "saved" ? rest : { ...rest, [id]: status };
    });
  }, []);

  const save = useCallback(async (id: string, revision: number, text: JSONContent): Promise<SaveResult> => {
    try {
      const response = await post({ action: "save", id, revision, document: text });
      const body = await response.json();
      if (response.status === 409) return { conflict: body.reason };
      if (!response.ok) return { failed: true };
      announce();
      return { note: body };
    } catch {
      return { failed: true };
    }
  }, [announce]);

  const saved = useCallback((note: ReferenceNote) => {
    setNotes((current) => current.map((entry) => entry.id === note.id && entry.revision < note.revision ? note : entry));
  }, []);

  const drop = useCallback((id: string) => {
    report(id, "saved");
    setNotes((current) => current.filter((note) => note.id !== id));
  }, [report]);

  const register = useCallback((id: string, note: OpenNote) => {
    open.current.set(id, note);
    return () => { if (open.current.get(id) === note) open.current.delete(id); };
  }, []);

  /** Saves whatever is typed and not saved yet. Answers whether everything is saved. */
  const flush = useCallback(async () => (await Promise.all([...open.current.values()].map((note) => note.flush()))).every(Boolean), []);

  /** Deletes a note and answers with it as it was, so it can be put back. */
  const remove = useCallback(async (note: ReferenceNote) => {
    const typed = open.current.get(note.id);
    await typed?.flush();
    const text = typed?.json() ?? note.document;
    report(note.id, "saved");
    return await act({ action: "delete", id: note.id }) ? { ...note, document: text } : null;
  }, [act, report]);

  useEffect(() => {
    void load();
    const refresh = () => { if (window.document.visibilityState === "visible") void load(); else void flush(); };
    const leave = () => void flush();
    window.addEventListener("focus", refresh);
    window.addEventListener("blur", leave);
    window.document.addEventListener("visibilitychange", refresh);
    const settings = document ? liveDraft(document).settings : null;
    const observe = (event: { keysChanged: Set<string> }) => { if (event.keysChanged.has(liveNotesSignal)) void load(); };
    settings?.observe(observe);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("blur", leave);
      window.document.removeEventListener("visibilitychange", refresh);
      settings?.unobserve(observe);
    };
  }, [document, load, flush]);

  /**
   * Each note's library entry. A reference that was removed and imported again may have another ID, so its note
   * finds it by DOI or PMID too.
   */
  const entries = useMemo(() => {
    const byId = new Map(references.map((reference) => [reference.id, reference]));
    const found = new Map<string, Reference>();
    for (const note of notes) {
      const entry = byId.get(note.referenceId) ?? duplicateReference(references, note.reference);
      if (entry) found.set(note.id, entry);
    }
    return found;
  }, [notes, references]);
  /** The note about each library entry, by the entry's ID. */
  const noted = useMemo(() => new Map([...entries].map(([noteId, reference]) => [reference.id, noteId])), [entries]);

  // The notes keep a copy of their reference for when the library loses it.
  useEffect(() => {
    const outdated = notes.flatMap((note) => {
      const entry = entries.get(note.id);
      return entry?.id === note.referenceId && JSON.stringify(entry) !== JSON.stringify(note.reference) ? [{ id: note.id, reference: entry }] : [];
    });
    if (!outdated.length) return;
    const timeout = window.setTimeout(() => void act({ action: "references", references: outdated }), 300);
    return () => window.clearTimeout(timeout);
  }, [notes, entries, act]);

  const states = Object.values(statuses);
  return { notes, loaded, error, entries, noted, pending: states.length > 0, failed: states.includes("failed"),
    load, act, report, save, saved, drop, register, flush, remove };
}

export type ReferenceNotes = ReturnType<typeof useReferenceNotes>;
