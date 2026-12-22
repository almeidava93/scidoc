import type { JSONContent } from "@tiptap/core";
import type { Reference } from "../../shared/manuscript.ts";
import type { ReferenceNote } from "../../shared/reference-notes.ts";
import { referenceInfo, searchReferences } from "./references.ts";

/**
 * Search over the reference notes, on this computer: BM25 ranks the notes, words also match by their beginning, and
 * a word nothing matches is looked for again allowing a typing mistake.
 */

// Chinese and Japanese don't put spaces between words, so each of their characters counts as one.
const word = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}\p{M}]+/gu;
export const plainWord = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** The words of a text and where they are, with accents and capitals left out of the comparison. */
export const wordsIn = (text: string) => [...text.matchAll(word)].map((match) => ({ word: plainWord(match[0]), from: match.index, to: match.index + match[0].length }));

// Words in nearly every note, in English and Portuguese. Unless they are all there is, a search leaves them out.
const common = new Set(("a an and are as at be by et al for from in is it of on or that the to was were with "
  + "o os as um uma e de do da dos das em no na nos nas ao aos que se por para com").split(" "));

/** The text of a note that can be read on the page. */
function noteText(node: JSONContent): string {
  if (typeof node.text === "string") return node.text;
  if (node.type === "equation") return " ";
  const caption = node.type === "figure" ? node.attrs?.data?.caption : node.type === "table" ? node.attrs?.caption : "";
  return ` ${caption ?? ""} ${(node.content ?? []).map(noteText).join("")} `;
}

type Counts = Map<string, number>;
const textCounts = new WeakMap<JSONContent, Counts>();
function count(text: string, weight = 1, counts: Counts = new Map()) {
  for (const { word } of wordsIn(text)) counts.set(word, (counts.get(word) ?? 0) + weight);
  return counts;
}

type Index = { notes: { note: ReferenceNote; reference: Reference; length: number }[]; places: Map<string, Map<number, number>>; average: number };

export function indexNotes(entries: { note: ReferenceNote; reference: Reference }[]): Index {
  const places: Index["places"] = new Map();
  const notes = entries.map(({ note, reference }, index) => {
    const text = textCounts.get(note.document) ?? count(noteText(note.document));
    textCounts.set(note.document, text);
    const { title, authors, year } = referenceInfo(reference);
    // The title and the authors count double. The rest of the byline counts once.
    const heading = count(`${title} ${authors}`, 2);
    count([year, reference["container-title"] || reference.publisher].filter((value) => typeof value === "string").join(" "), 1, heading);
    let length = 0;
    for (const counts of [text, heading]) for (const [word, times] of counts) {
      const notesWith = places.get(word) ?? new Map<number, number>();
      places.set(word, notesWith);
      notesWith.set(index, (notesWith.get(index) ?? 0) + times);
      length += times;
    }
    return { note, reference, length };
  });
  return { notes, places, average: notes.reduce((sum, { length }) => sum + length, 0) / (notes.length || 1) || 1 };
}

/** Damerau–Levenshtein distance: letters missing, added, changed, or swapped with their neighbour. */
export function mistakes(a: string, b: string, limit: number) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      let cost = Math.min((last[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (last[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cost = Math.min(cost, (before[j - 2] ?? 0) + 1);
      row.push(cost);
    }
    if (Math.min(...row) > limit) return limit + 1;
    before = last;
    last = row;
  }
  return last[b.length] ?? 0;
}

const exact = 1;
const beginning = 0.7;
const mistyped = 0.4;

/** The words in the notes that a searched word stands for, with how much each counts. */
function matchWord(term: string, words: Iterable<string>, alone: boolean) {
  const known = [...words];
  // One or two letters begin too many words, unless they are all there is so far.
  const found = known.flatMap((word): [string, number][] => word === term ? [[word, exact]]
    : (alone || term.length > 2) && word.startsWith(term) ? [[word, beginning]] : []);
  // Another number isn't a mistyped one: 2023 must not find 2024.
  if (found.length || term.length <= 3 || /\p{N}/u.test(term)) return found;
  const limit = term.length >= 8 ? 2 : 1;
  const near = known.map((word) => ({ word, distance: mistakes(term, word, limit) })).filter(({ distance }) => distance <= limit);
  const closest = Math.min(...near.map(({ distance }) => distance));
  return near.filter(({ distance }) => distance === closest).map(({ word }): [string, number] => [word, mistyped]);
}

/** The notes found, best match first, and the words to highlight in them. */
export type NoteResults = { ids: string[]; words: Set<string> };

/** Finds the notes with at least one of the searched words, or null when nothing is searched. */
export function searchNotes(index: Index, query: string): NoteResults | null {
  const typed = [...new Set(wordsIn(query).map(({ word }) => word))];
  if (!typed.length) return null;
  // A pasted DOI, link or PMID means that reference, not the numbers in it.
  if (/^\s*(?:https?:\/\/|doi:|pmid:?|10\.\d+\/)/iu.test(query)) {
    const wanted = query.trim().replace(/^doi:\s*/iu, "").replace(/^https?:\/\/(?:dx\.)?doi\.org\//iu, "");
    return { ids: index.notes.filter(({ reference }) => searchReferences([reference], wanted).length).map(({ note }) => note.id), words: new Set() };
  }
  const telling = typed.filter((word) => !common.has(word));
  const terms = telling.length ? telling : typed;
  const scores = new Map<number, number>();
  const words = new Set<string>();
  for (const term of terms) {
    for (const [word, weight] of matchWord(term, index.places.keys(), terms.length === 1)) {
      words.add(word);
      const notesWith = index.places.get(word) ?? new Map<number, number>();
      const rarity = Math.log(1 + (index.notes.length - notesWith.size + 0.5) / (notesWith.size + 0.5));
      for (const [position, times] of notesWith) {
        const length = (index.notes[position]?.length ?? 0) / index.average;
        const score = weight * rarity * times * 2.2 / (times + 1.2 * (0.25 + 0.75 * length));
        scores.set(position, (scores.get(position) ?? 0) + score);
      }
    }
  }
  const ids = [...scores].map(([position, score]) => ({ note: index.notes[position]?.note, score }))
    .sort((a, b) => b.score - a.score || (b.note?.updatedAt ?? "").localeCompare(a.note?.updatedAt ?? ""))
    .flatMap(({ note }) => note ? [note.id] : []);
  return { ids, words };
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
