import { Extension } from "@tiptap/core";
import type { Node as DocumentNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export type FindOptions = { query: string; caseSensitive: boolean; wholeWord: boolean };
export type Match = { from: number; to: number };
type FindState = FindOptions & { matches: Match[]; current: number; decorations: DecorationSet };

export const findKey = new PluginKey<FindState>("find");
const empty: FindOptions = { query: "", caseSensitive: false, wholeWord: false };

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * Finds text in every textblock. Inline atoms such as citations and cross-references count as an
 * object character, so a match never spans or changes them.
 */
export function findMatches(doc: DocumentNode, { query, caseSensitive, wholeWord }: FindOptions): Match[] {
  if (!query) return [];
  const pattern = new RegExp(wholeWord ? `(?<![\\p{L}\\p{N}_])${escapeRegExp(query)}(?![\\p{L}\\p{N}_])` : escapeRegExp(query), caseSensitive ? "gu" : "giu");
  const matches: Match[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let text = "";
    const offsets: number[] = [];
    node.forEach((child, offset) => {
      const value = child.isText ? child.text ?? "" : "￼";
      for (let index = 0; index < value.length; index++) offsets.push(pos + 1 + offset + (child.isText ? index : 0));
      text += value;
    });
    for (const match of text.matchAll(pattern)) {
      if (!match[0] || match[0].includes("￼")) continue;
      const start = match.index;
      const end = start + match[0].length - 1;
      matches.push({ from: offsets[start] ?? pos, to: (offsets[end] ?? pos) + 1 });
    }
    return false;
  });
  return matches;
}

function build(doc: DocumentNode, options: FindOptions, current: number): FindState {
  const matches = findMatches(doc, options);
  const index = matches.length ? Math.min(Math.max(current, 0), matches.length - 1) : -1;
  const decorations = DecorationSet.create(doc, matches.map((match, position) =>
    Decoration.inline(match.from, match.to, { class: position === index ? "find-match current" : "find-match" })));
  return { ...options, matches, current: index, decorations };
}

export const FindReplace = Extension.create({
  name: "findReplace",
  addProseMirrorPlugins() {
    return [new Plugin<FindState>({
      key: findKey,
      state: {
        init: (_, state) => build(state.doc, empty, 0),
        apply(transaction, previous) {
          const meta = transaction.getMeta(findKey) as Partial<FindOptions> & { current?: number } | undefined;
          if (meta) return build(transaction.doc, { ...previous, ...meta }, meta.current ?? previous.current);
          if (transaction.docChanged && previous.query) return build(transaction.doc, previous, previous.current);
          return previous;
        },
      },
      props: { decorations: (state) => findKey.getState(state)?.decorations },
    })];
  },
});

export function setFind(transaction: Transaction, change: Partial<FindOptions> & { current?: number }) {
  return transaction.setMeta(findKey, change).setMeta("addToHistory", false);
}
