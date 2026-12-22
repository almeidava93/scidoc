import type { JSONContent } from "@tiptap/core";
import type { Reference } from "../../shared/manuscript.ts";
import type { ReferenceNote } from "../../shared/reference-notes.ts";
import { buildIndex, type Counts, countWords, pastedIdentifier, rankedSearch, type SearchIndex, wordsIn } from "./ranked-search.ts";
import { referenceInfo, searchReferences } from "./references.ts";

/** Search over the reference notes, and the highlights on what it finds: see ranked-search.ts for the ranking. */

/** The text of a note that can be read on the page. */
function noteText(node: JSONContent): string {
  if (typeof node.text === "string") return node.text;
  if (node.type === "equation") return " ";
  const caption = node.type === "figure" ? node.attrs?.data?.caption : node.type === "table" ? node.attrs?.caption : "";
  return ` ${caption ?? ""} ${(node.content ?? []).map(noteText).join("")} `;
}

const textCounts = new WeakMap<JSONContent, Counts>();
type Entry = { note: ReferenceNote; reference: Reference };
type NoteIndex = { entries: Entry[]; index: SearchIndex };

export function indexNotes(entries: Entry[]): NoteIndex {
  return { entries, index: buildIndex(entries.map(({ note, reference }) => {
    const text = textCounts.get(note.document) ?? countWords(noteText(note.document));
    textCounts.set(note.document, text);
    const { title, authors, year } = referenceInfo(reference);
    // The title and the authors count double. The rest of the byline counts once.
    const heading = countWords(`${title} ${authors}`, 2);
    countWords([year, reference["container-title"] || reference.publisher].filter((value) => typeof value === "string").join(" "), 1, heading);
    return [text, heading];
  })) };
}

/** The notes found, best match first, and the words to highlight in them. */
export type NoteResults = { ids: string[]; words: Set<string> };

/** Finds the notes with at least one of the searched words, or null when nothing is searched. */
export function searchNotes({ entries, index }: NoteIndex, query: string): NoteResults | null {
  const found = rankedSearch(index, query);
  if (!found) return null;
  const identifier = pastedIdentifier(query);
  if (identifier) return { ids: entries.filter(({ reference }) => searchReferences([reference], identifier).length).map(({ note }) => note.id), words: new Set() };
  const score = (position: number) => found.scores.get(position) ?? 0;
  const ids = entries.map(({ note }, position) => ({ note, position })).filter(({ position }) => found.scores.has(position))
    .sort((a, b) => score(b.position) - score(a.position) || b.note.updatedAt.localeCompare(a.note.updatedAt)).map(({ note }) => note.id);
  return { ids, words: found.words };
}

const highlight = "note-search";
// Math, and labels that aren't the note's own words.
const skipped = ".katex, .equation-source, .equation-preview, [data-equation], [data-citation], [data-cross-reference], button, textarea";
const blocks = "p, h1, h2, h3, h4, h5, h6, li, td, th, pre, figcaption, .footnote, [data-footnote], .note-title, .note-byline";

/** The ranges of the matching words inside an element, also when formatting splits a word. */
function matchesIn(root: Element, words: Set<string>) {
  const ranges: Range[] = [];
  let run: Text[] = [];
  let block: Element | null = null;
  const finish = () => {
    const nodes = run;
    run = [];
    const at = (offset: number, end: boolean): [Text, number] => {
      let rest = offset;
      for (const node of nodes) {
        if (end ? rest <= node.data.length : rest < node.data.length) return [node, rest];
        rest -= node.data.length;
      }
      throw new RangeError("The word is outside its text.");
    };
    for (const match of wordsIn(nodes.map(({ data }) => data).join(""))) {
      if (!words.has(match.word)) continue;
      const range = document.createRange();
      range.setStart(...at(match.from, false));
      range.setEnd(...at(match.to, true));
      ranges.push(range);
    }
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
    if (!(node instanceof Element) || !node.matches(skipped)) return NodeFilter.FILTER_ACCEPT;
    finish();
    return NodeFilter.FILTER_REJECT;
  });
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!(node instanceof Text)) { if (node.nodeName === "BR") finish(); continue; }
    const within = node.parentElement?.closest(blocks) ?? null;
    if (within !== block) { finish(); block = within; }
    run.push(node);
  }
  finish();
  return ranges;
}

/**
 * Highlights the words in the notes shown, and again as the notes are edited. The browser paints the highlights over
 * the page, so they are never part of a note. Returns how to remove them.
 */
export function highlightWords(area: Element, words: Set<string>) {
  if (!words.size || typeof Highlight === "undefined") return () => undefined;
  let frame = 0;
  const captions = () => area.querySelectorAll<HTMLTextAreaElement>(".table-caption-input");
  const paint = () => {
    const parts = area.querySelectorAll(".note-card:not([hidden]) :is(.note-title, .note-byline, .paper)");
    CSS.highlights.set(highlight, new Highlight(...[...parts].flatMap((part) => matchesIn(part, words))));
    // A caption is typed in a box, where single words can't be painted.
    for (const caption of captions()) caption.classList.toggle("search-match", wordsIn(caption.value).some(({ word }) => words.has(word)));
  };
  const observer = new MutationObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(paint); });
  observer.observe(area, { childList: true, characterData: true, subtree: true });
  paint();
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    CSS.highlights.delete(highlight);
    for (const caption of captions()) caption.classList.remove("search-match");
  };
}
