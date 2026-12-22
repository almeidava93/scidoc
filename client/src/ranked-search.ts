/**
 * Ranked search on this computer, for the reference notes and for the library the AI chat searches: BM25 ranks what
 * is found, words also match by their beginning, and a word nothing matches is looked for again allowing a typing
 * mistake.
 */

// Chinese and Japanese don't put spaces between words, so each of their characters counts as one.
const word = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}\p{M}]+/gu;
const plainWord = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** The words of a text and where they are, with accents and capitals left out of the comparison. */
export const wordsIn = (text: string) => [...text.matchAll(word)].map((match) => ({ word: plainWord(match[0]), from: match.index, to: match.index + match[0].length }));

// Words in nearly every text, in English and Portuguese. Unless they are all there is, a search leaves them out.
const common = new Set(("a an and are as at be by et al for from in is it of on or that the to was were with "
  + "o os as um uma e de do da dos das em no na nos nas ao aos que se por para com").split(" "));

export type Counts = Map<string, number>;
/** How often each word appears, each time counting as `weight`. */
export function countWords(text: string, weight = 1, counts: Counts = new Map()) {
  for (const { word } of wordsIn(text)) counts.set(word, (counts.get(word) ?? 0) + weight);
  return counts;
}

export type SearchIndex = { lengths: number[]; places: Map<string, Map<number, number>>; average: number };

/** An index of texts, each given as the counts of its words. */
export function buildIndex(texts: Counts[][]): SearchIndex {
  const places: SearchIndex["places"] = new Map();
  const lengths = texts.map((parts, position) => {
    let length = 0;
    for (const counts of parts) for (const [word, times] of counts) {
      const textsWith = places.get(word) ?? new Map<number, number>();
      places.set(word, textsWith);
      textsWith.set(position, (textsWith.get(position) ?? 0) + times);
      length += times;
    }
    return length;
  });
  return { lengths, places, average: lengths.reduce((sum, length) => sum + length, 0) / (lengths.length || 1) || 1 };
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

/** The indexed words that a searched word stands for, with how much each counts. */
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

/**
 * Finds the texts with at least one of the searched words: their positions with their scores, and the words that
 * matched. Null when nothing is searched.
 */
export function rankedSearch(index: SearchIndex, query: string): { scores: Map<number, number>; words: Set<string> } | null {
  const typed = [...new Set(wordsIn(query).map(({ word }) => word))];
  if (!typed.length) return null;
  const telling = typed.filter((word) => !common.has(word));
  const terms = telling.length ? telling : typed;
  const scores = new Map<number, number>();
  const words = new Set<string>();
  for (const term of terms) {
    for (const [word, weight] of matchWord(term, index.places.keys(), terms.length === 1)) {
      words.add(word);
      const textsWith = index.places.get(word) ?? new Map<number, number>();
      const rarity = Math.log(1 + (index.lengths.length - textsWith.size + 0.5) / (textsWith.size + 0.5));
      for (const [position, times] of textsWith) {
        const length = (index.lengths[position] ?? 0) / index.average;
        const score = weight * rarity * times * 2.2 / (times + 1.2 * (0.25 + 0.75 * length));
        scores.set(position, (scores.get(position) ?? 0) + score);
      }
    }
  }
  return { scores, words };
}

/** A pasted DOI, link or PMID means that reference, not the numbers in it. Null for any other search. */
export function pastedIdentifier(query: string) {
  if (!/^\s*(?:https?:\/\/|doi:|pmid:?|10\.\d+\/)/iu.test(query)) return null;
  return query.trim().replace(/^doi:\s*/iu, "").replace(/^https?:\/\/(?:dx\.)?doi\.org\//iu, "");
}
