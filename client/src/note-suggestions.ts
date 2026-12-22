import type { JSONContent } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import { noteDocument, noteSchema } from "../../shared/reference-notes.ts";

/**
 * What the AI chat suggests for a reference note: text to add, which starts the note or goes at its end, or with
 * `original` a change to a passage of it, quoted within one paragraph. The rest of the note always stays.
 */
export type NoteChange = { blocks: JSONContent[]; original?: string };

/** The one place a note has `quote`, within a paragraph and without citations or other atoms in it. */
function findPassage(document: ProseMirrorNode, quote: string) {
  const places: { from: number; to: number }[] = [];
  document.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let text = "";
    const positions: number[] = [];
    node.forEach((child, offset) => {
      const part = child.isText ? child.text ?? "" : "\uFFFC";
      for (let index = 0; index < part.length; index++) positions.push(pos + 1 + offset + index);
      text += part;
    });
    for (let index = text.indexOf(quote); index >= 0; index = text.indexOf(quote, index + 1)) {
      places.push({ from: positions[index] ?? 0, to: (positions[index + quote.length - 1] ?? 0) + 1 });
    }
    return false;
  });
  return places.length === 1 ? places[0] : null;
}

/** The note with the change made, or null when the passage isn't there exactly once or the result isn't a note. */
export function changeNote(current: JSONContent | null, { blocks, original }: NoteChange, now = new Date()): JSONContent | null {
  try {
    if (original !== undefined) {
      if (!current || !original || original.includes("\uFFFC")) return null;
      const document = noteDocument(current);
      const place = findPassage(document, original);
      if (!place) return null;
      // The new words keep the formatting of the ones they replace.
      const marks = document.resolve(place.from + 1).marks();
      const inline = (blocks[0]?.content ?? []).map((node) => noteSchema.nodeFromJSON(node))
        .map((node) => node.isText ? node.mark(marks.reduce((set, mark) => mark.addToSet(set), node.marks)) : node);
      const changed = document.replace(place.from, place.to, new Slice(Fragment.from(inline), 0, 0));
      changed.check();
      return changed.toJSON();
    }
    const kept = [...current?.content ?? []];
    while (kept.length && kept.at(-1)?.type === "paragraph" && !kept.at(-1)?.content?.length) kept.pop();
    // Says who wrote it, for the author later and for a model that reads the note. It is ordinary text.
    const from = `From AI, ${new Intl.DateTimeFormat("en-GB", { dateStyle: "long" }).format(now)}`;
    const changed = { type: "doc", content: [...kept, { type: "paragraph", content: [{ type: "text", marks: [{ type: "italic" }], text: from }] }, ...blocks] };
    return noteDocument(changed).toJSON();
  } catch {
    return null;
  }
}
