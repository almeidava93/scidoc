import { type AnyExtension, getSchema, type JSONContent } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { z } from "zod";
import { manuscriptExtensions, type Reference } from "./manuscript.ts";

/**
 * Reference notes: short documents about one library reference each, stored beside the manuscript in
 * reference-notes.json. They are never part of the manuscript: exports, word counts and named versions leave
 * them out, and the AI chat reads them only when the author allows it. A .scidoc project file includes them.
 */

/** What only the manuscript has: its document, with the appendix, and comment anchors. */
export const manuscriptOnly = ["doc", "appendix", "comment"];

export const NoteDocument = Document.extend({ content: "block+" });
const noteExtensions: AnyExtension[] = [NoteDocument, ...manuscriptExtensions.filter(({ name }) => !manuscriptOnly.includes(name))];
export const noteSchema = getSchema(noteExtensions);

/** Reads a note's text, throwing when it isn't one the editor could have written. */
export function noteDocument(value: JSONContent) {
  const document = ProseMirrorNode.fromJSON(noteSchema, value);
  if (document.type !== noteSchema.topNodeType) throw new Error("A note must start with a doc node.");
  document.check();
  return document;
}

const noteId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/u);
const timestamp = z.iso.datetime();
const reference = z.looseObject({ id: z.string().min(1), type: z.string().min(1) });
const documentJson = z.custom<JSONContent>((value) => {
  try { return Boolean(noteDocument(value as JSONContent)); } catch { return false; }
}, "The note has content SciDoc cannot read.");

const note = z.strictObject({
  id: noteId,
  /** The library entry the note is about. Editing an entry keeps its ID. */
  referenceId: z.string().min(1),
  createdAt: timestamp,
  /** When the text last changed; the notes are listed by it. */
  updatedAt: timestamp,
  /** Counts changes to the text, so a window never overwrites one it hasn't seen. */
  revision: z.number().int().nonnegative(),
  document: documentJson,
  /** The reference's details, for when the library no longer has it: removed, or an older version restored. */
  reference,
});
export const notesFile = z.strictObject({ version: z.literal(1), notes: z.array(note) }).refine(({ notes }) =>
  new Set(notes.map(({ id }) => id)).size === notes.length && new Set(notes.map(({ referenceId }) => referenceId)).size === notes.length,
"Each reference can have one note.");

export type ReferenceNote = z.infer<typeof note>;
export type NotesFile = z.infer<typeof notesFile>;

export const noteAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), id: noteId, reference }),
  z.strictObject({ action: z.literal("save"), id: noteId, revision: z.number().int().nonnegative(), document: documentJson }),
  z.strictObject({ action: z.literal("delete"), id: noteId }),
  /** Puts back a deleted note, as it was. */
  z.strictObject({ action: z.literal("restore"), note }),
  /** Keeps the notes' copies of their references up to date. It isn't an edit of the notes. */
  z.strictObject({ action: z.literal("references"), references: z.array(z.strictObject({ id: noteId, reference })) }),
]);
export type NoteAction = z.infer<typeof noteAction>;

/** Why a change was refused: the note is newer than the window thought, or gone. */
export class NoteConflict extends Error {
  constructor(readonly reason: "changed" | "deleted") {
    super(reason === "changed" ? "This note changed in another window." : "This note was deleted in another window.");
  }
}

export function emptyNotes(): NotesFile {
  return { version: 1, notes: [] };
}

export function newNote(id: string, about: Reference, now = new Date().toISOString()): ReferenceNote {
  return { id, referenceId: about.id, createdAt: now, updatedAt: now, revision: 0,
    document: { type: "doc", content: [{ type: "paragraph" }] }, reference: about };
}

export function applyNoteAction(file: NotesFile, action: NoteAction, now = new Date().toISOString()): NotesFile {
  const { notes } = file;
  switch (action.action) {
    case "create":
      // A reference has one note: asking for another gives the one there is.
      if (notes.some(({ id, referenceId }) => id === action.id || referenceId === action.reference.id)) return file;
      return { version: 1, notes: [...notes, newNote(action.id, action.reference, now)] };
    case "save": {
      const current = notes.find(({ id }) => id === action.id);
      if (!current) throw new NoteConflict("deleted");
      if (current.revision !== action.revision) throw new NoteConflict("changed");
      return { version: 1, notes: notes.map((entry) => entry === current
        ? { ...entry, document: action.document, revision: entry.revision + 1, updatedAt: now } : entry) };
    }
    case "delete":
      return { version: 1, notes: notes.filter(({ id }) => id !== action.id) };
    case "restore":
      if (notes.some(({ id, referenceId }) => id === action.note.id || referenceId === action.note.referenceId)) throw new NoteConflict("changed");
      return { version: 1, notes: [...notes, action.note] };
    case "references": {
      const updated = new Map(action.references.map((entry) => [entry.id, entry.reference]));
      return { version: 1, notes: notes.map((entry) => ({ ...entry, reference: updated.get(entry.id) ?? entry.reference })) };
    }
  }
}

/** The image files the notes show. */
export function noteFigures(file: NotesFile) {
  const figures = new Set<string>();
  for (const { document } of file.notes) {
    noteDocument(document).descendants((node) => { if (node.type.name === "figure") figures.add(node.attrs.data.asset); });
  }
  return figures;
}
