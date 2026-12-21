import type { AISuggestion } from "./aiCheck.ts";

/**
 * AI suggestions for the plain-text fields beside the main text, such as the title and the abstract (see
 * shared/document-fields.ts). They work like the editor's suggestions, and are listed, accepted and ignored with them
 * (aiCheck.ts), but live here: the fields are not part of the editor's document. `from` and `to` are character
 * offsets in the field's text. Like the editor's, they belong to this window only, and are never saved or shared.
 */

export type FieldSuggestion = AISuggestion & { field: string; id: string };

type Fields = {
  /** The field's text as it is now. */
  read: (field: string) => string;
  /** Changes the field, as typing in it would. */
  write: (field: string, value: string) => void;
  /** Tells the editor to draw again, so what lists suggestions sees the change. */
  changed: () => void;
};

let fields: Fields | null = null;
let entries: FieldSuggestion[] = [];
let nextId = 1;
const subscribers = new Set<() => void>();

function publish() {
  for (const subscriber of subscribers) subscriber();
  fields?.changed();
}

/** The page's title and abstract, as App.tsx keeps them. */
export function connectFields(connection: Fields | null) {
  fields = connection;
}

export function subscribeFieldSuggestions(subscriber: () => void) {
  subscribers.add(subscriber);
  return () => { subscribers.delete(subscriber); };
}

export const fieldSuggestions = () => entries;

/** Where a suggestion's text is in `value` now: where it was, or its one other place; null when it is gone. */
function locate(suggestion: FieldSuggestion, value: string): { from: number; to: number } | null {
  const { original } = suggestion;
  // Text for an empty field fits only while it is still empty.
  if (!original) return value.trim() ? null : { from: 0, to: value.length };
  if (value.slice(suggestion.from, suggestion.to) === original) return { from: suggestion.from, to: suggestion.to };
  const at = value.indexOf(original);
  if (at < 0 || value.indexOf(original, at + 1) >= 0) return null;
  return { from: at, to: at + original.length };
}

/**
 * The field changed: suggestions follow their text, and those whose text was edited go, as in the main text. They
 * were not decided, so nothing is recorded; the chat tells the model they dropped out.
 */
export function fieldChanged(field: string, value: string) {
  let changed = false;
  const next: FieldSuggestion[] = [];
  for (const suggestion of entries) {
    if (suggestion.field !== field) {
      next.push(suggestion);
      continue;
    }
    const place = locate(suggestion, value);
    if (!place) changed = true;
    else {
      if (place.from !== suggestion.from || place.to !== suggestion.to) changed = true;
      next.push({ ...suggestion, ...place });
    }
  }
  if (changed) {
    entries = next;
    publish();
  }
}

/**
 * Places a suggestion for a field: `original` must appear in it once (or be empty, for an empty field). Gives the
 * suggestion, or why it was not placed.
 */
export function placeFieldSuggestion(suggestion: AISuggestion & { field: string }): FieldSuggestion | { problem: string } {
  if (!fields) return { problem: "the document's fields cannot be changed here." };
  const value = fields.read(suggestion.field);
  if (!suggestion.original) {
    if (value.trim()) return { problem: "that field already has text: change it with propose_edit, quoting the part to replace." };
  } else {
    const at = value.indexOf(suggestion.original);
    if (at < 0) return { problem: "that text is not in the field as it is now. Read it again with get_metadata and quote it exactly." };
    if (value.indexOf(suggestion.original, at + 1) >= 0) return { problem: "that text appears more than once in the field. Quote more of it." };
  }
  const at = suggestion.original ? value.indexOf(suggestion.original) : 0;
  const placed: FieldSuggestion = { ...suggestion, from: at, to: suggestion.original ? at + suggestion.original.length : value.length, id: `field-${nextId++}` };
  if (entries.some((other) => other.field === placed.field && placed.from < other.to && other.from < placed.to
    || other.field === placed.field && !placed.original && !other.original)) {
    return { problem: "it overlaps another suggestion for that field. Combine them into one." };
  }
  entries = [...entries, placed];
  publish();
  return placed;
}

const same = (a: AISuggestion, b: AISuggestion) => a.field === b.field && a.original === b.original && a.replacement === b.replacement
  && a.chatEditId === b.chatEditId && a.threadId === b.threadId;

function take(suggestion: AISuggestion) {
  const found = entries.find((entry) => same(entry, suggestion));
  if (found) entries = entries.filter((entry) => entry !== found);
  return found;
}

/** Puts the suggestion into its field; false when its text has changed since. */
export function acceptFieldSuggestion(suggestion: AISuggestion) {
  const found = entries.find((entry) => same(entry, suggestion));
  if (!found || !fields) return false;
  const value = fields.read(found.field);
  const place = locate(found, value);
  if (!place) {
    take(found);
    publish();
    return false;
  }
  take(found);
  const next = value.slice(0, place.from) + found.replacement + value.slice(place.to);
  fields.write(found.field, next);
  // The other suggestions for the field follow at once, before the page draws the new text.
  fieldChanged(found.field, next);
  publish();
  return true;
}

export function removeFieldSuggestions(which: (suggestion: AISuggestion) => boolean) {
  const before = entries.length;
  entries = entries.filter((entry) => !which(entry));
  if (entries.length !== before) publish();
}

/** Selects the suggestion's text in its field, and scrolls it into view. */
export function showFieldSuggestion(suggestion: { field?: string; from: number; to: number }) {
  const input = document.querySelector<HTMLTextAreaElement | HTMLInputElement>(`[data-document-field="${CSS.escape(suggestion.field ?? "")}"]`);
  if (!input) return;
  input.focus({ preventScroll: true });
  input.setSelectionRange(suggestion.from, suggestion.to);
  const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  input.scrollIntoView({ block: "center", behavior });
}
