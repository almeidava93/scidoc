import { Extension } from "@tiptap/core";
import type { Node as DocumentNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/react";
import type { UsageEntry } from "../../../shared/ai-usage.ts";
import { proofingSegments } from "./proofing.ts";
import { currentSection } from "./StatusBar.tsx";

/**
 * The AI check: sends the selected paragraphs, or the current section, to the user's chosen AI
 * connection and shows its suggestions with a purple dotted underline. Suggestions belong to this
 * editor only: they are never saved, shared with collaborators, or exported.
 */

export type AISuggestion = {
  from: number;
  to: number;
  original: string;
  replacement: string;
  category: string;
  explanation: string;
  /** The connection's name and model, shown with the suggestion. */
  source: string;
};

export type AIConnectionSummary = { id: string; name: string; provider: string; model: string; host: string; local: boolean };

const placeholder = "￼";
export const aiSuggestionsKey = new PluginKey<DecorationSet>("aiSuggestions");
/** Tells apart the pieces of one suggestion (split around a citation, say) from separate suggestions. */
let nextId = 1;
type Meta = { add?: AISuggestion[]; remove?: AISuggestion; clear?: true };

const isCode = (node: DocumentNode) => node.marks.some((mark) => mark.type.name === "code");

/** The text of a range as the check saw it: atoms such as citations and maths are one placeholder each. */
function rangeText(doc: DocumentNode, from: number, to: number) {
  let text = "";
  doc.nodesBetween(from, to, (node, position) => {
    if (node.isText && !isCode(node)) {
      text += (node.text ?? "").slice(Math.max(0, from - position), to - position);
      return false;
    }
    if (node.isInline) {
      text += placeholder;
      return false;
    }
    return true;
  });
  return text;
}

export const AISuggestions = Extension.create({
  name: "aiSuggestions",
  addProseMirrorPlugins() {
    return [new Plugin<DecorationSet>({
      key: aiSuggestionsKey,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, previous) {
          let set = previous.map(tr.mapping, tr.doc);
          if (tr.docChanged) {
            // A suggestion only fits the text it quotes: once that text changes, it goes.
            const stale = set.find().filter((decoration) =>
              rangeText(tr.doc, decoration.from, decoration.to) !== (decoration.spec.suggestion as AISuggestion).original);
            if (stale.length) set = set.remove(stale);
          }
          const meta = tr.getMeta(aiSuggestionsKey) as Meta | undefined;
          if (meta?.clear) set = DecorationSet.empty;
          if (meta?.remove) set = set.remove(set.find(undefined, undefined, (spec) => spec.suggestion === meta.remove));
          if (meta?.add?.length) {
            set = set.add(tr.doc, meta.add.map((suggestion) => Decoration.inline(suggestion.from, suggestion.to,
              { class: "ai-suggestion", title: `${suggestion.explanation} (${suggestion.source})`, "data-ai-suggestion": String(nextId++) },
              { suggestion, inclusiveStart: false, inclusiveEnd: false })));
          }
          return set;
        },
      },
      props: { decorations: (state) => aiSuggestionsKey.getState(state) },
    })];
  },
});

/** The AI suggestion under a position, with its current place in the document. */
export function aiSuggestionAt(state: EditorState, position: number): AISuggestion | undefined {
  const found = aiSuggestionsKey.getState(state)?.find(position, position);
  const decoration = found?.find((candidate) => candidate.from <= position && position <= candidate.to) ?? found?.[0];
  return decoration ? { ...(decoration.spec.suggestion as AISuggestion), from: decoration.from, to: decoration.to } : undefined;
}

export function aiSuggestionCount(state: EditorState) {
  return aiSuggestionsKey.getState(state)?.find().length ?? 0;
}

function removeSuggestion(editor: Editor, suggestion: AISuggestion) {
  const decoration = aiSuggestionsKey.getState(editor.state)?.find(suggestion.from, suggestion.to)
    .find((candidate) => (candidate.spec.suggestion as AISuggestion).original === suggestion.original);
  if (decoration) editor.view.dispatch(editor.state.tr.setMeta(aiSuggestionsKey, { remove: decoration.spec.suggestion }));
}

export function ignoreAISuggestion(editor: Editor, suggestion: AISuggestion) {
  removeSuggestion(editor, suggestion);
  editor.commands.focus();
}

/**
 * Applies a suggestion text run by text run, so citations, cross-references, and maths inside the
 * quoted text stay exactly where they are.
 */
export function acceptAISuggestion(editor: Editor, suggestion: AISuggestion) {
  const { doc } = editor.state;
  if (rangeText(doc, suggestion.from, suggestion.to) !== suggestion.original) return;
  const runs: { from: number; to: number }[] = [{ from: suggestion.from, to: suggestion.from }];
  doc.nodesBetween(suggestion.from, suggestion.to, (node, position) => {
    if (node.isText && !isCode(node)) {
      const run = runs[runs.length - 1];
      run.to = Math.min(position + node.nodeSize, suggestion.to);
      return false;
    }
    if (node.isInline) {
      runs.push({ from: position + node.nodeSize, to: position + node.nodeSize });
      return false;
    }
    return true;
  });
  const pieces = suggestion.replacement.split(placeholder);
  if (pieces.length !== runs.length) return;
  const tr = editor.state.tr;
  for (let index = runs.length - 1; index >= 0; index--) {
    const { from, to } = runs[index];
    if (pieces[index]) tr.insertText(pieces[index], from, to);
    else if (to > from) tr.delete(from, to);
  }
  editor.view.dispatch(tr.scrollIntoView());
  editor.commands.focus();
}

export function clearAISuggestions(editor: Editor) {
  editor.view.dispatch(editor.state.tr.setMeta(aiSuggestionsKey, { clear: true }));
}

/** The paragraphs to check: those the selection touches, or else the section around the cursor. */
function rangeToCheck(editor: Editor) {
  const { doc, selection } = editor.state;
  if (!selection.empty) return { from: selection.from, to: selection.to, what: "the selection" };
  const section = currentSection(editor);
  let from = 0;
  let level = 0;
  if (section) {
    from = section.pos;
    level = doc.nodeAt(section.pos)?.attrs.level ?? 1;
  }
  let to = doc.content.size;
  doc.forEach((node, offset) => {
    if (offset <= from || to !== doc.content.size || node.type.name !== "heading") return;
    if (!section || (node.attrs.level as number) <= level) to = offset;
  });
  return { from, to, what: section ? `“${section.title}”` : "the text before the first heading" };
}

const batchCharacters = 9000;

export class AICheckError extends Error {
  constructor(message: string, readonly needsConnection = false) {
    super(message);
  }
}

/**
 * Checks the selection or the current section in batches of whole paragraphs. Each batch's
 * suggestions are placed as soon as it returns, in paragraphs whose text has not changed since.
 */
export async function runAICheck(editor: Editor, options: {
  language: string;
  level: "grammar" | "clarity";
  signal: AbortSignal;
  onProgress: (message: string) => void;
}) {
  const range = rangeToCheck(editor);
  const segments = proofingSegments(editor.state.doc).filter(({ offsets }) =>
    offsets[0] < range.to && offsets[offsets.length - 1] >= range.from);
  if (!segments.length) throw new AICheckError(`There is no text to check in ${range.what}.`);

  const listing = await fetch("/api/ai/connections", { signal: options.signal });
  const { defaultId, connections } = await listing.json() as { defaultId: string | null; connections: AIConnectionSummary[] };
  const connection = connections.find(({ id }) => id === defaultId);
  if (!connection) throw new AICheckError("Add an AI connection first.", true);
  const where = connection.local ? "on this computer" : `at ${connection.host}`;

  const batches: { id: string; text: string }[][] = [[]];
  let size = 0;
  segments.forEach(({ text }, index) => {
    if (size + text.length > batchCharacters && batches[batches.length - 1].length) {
      batches.push([]);
      size = 0;
    }
    batches[batches.length - 1].push({ id: `p${index + 1}`, text });
    size += text.length;
  });

  let total = 0;
  const spent: UsageEntry[] = [];
  let source = `${connection.name}, ${connection.model}`;
  for (const [number, paragraphs] of batches.entries()) {
    options.onProgress(`Checking ${range.what} with ${connection.name} (${connection.model}) ${where}…`
      + (batches.length > 1 ? ` Part ${number + 1} of ${batches.length}.` : ""));
    const response = await fetch("/api/ai/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connectionId: connection.id, language: options.language, level: options.level, paragraphs }),
      signal: options.signal,
    });
    const result = await response.json().catch(() => ({})) as {
      error?: string; needsConnection?: boolean; connection?: AIConnectionSummary;
      suggestions?: { paragraph: string; original: string; replacement: string; category: string; explanation: string }[];
      usage?: UsageEntry;
    };
    if (result.usage) spent.push(result.usage);
    if (!response.ok) throw new AICheckError(result.error ?? `The AI check failed (${response.status}).`, result.needsConnection);
    if (result.connection) source = `${result.connection.name}, ${result.connection.model}`;

    // Place each suggestion in its paragraph as the document is now; skip paragraphs edited meanwhile.
    const sent = new Map(paragraphs.map(({ id, text }) => [id, text]));
    const current = proofingSegments(editor.state.doc);
    const placed: AISuggestion[] = [];
    for (const suggestion of result.suggestions ?? []) {
      const text = sent.get(suggestion.paragraph);
      const segment = current.find((candidate) => candidate.text === text);
      const start = segment?.text.indexOf(suggestion.original) ?? -1;
      if (!segment || start < 0) continue;
      placed.push({ ...suggestion, source, from: segment.offsets[start],
        to: segment.offsets[start + suggestion.original.length - 1] + 1 });
    }
    if (placed.length) editor.view.dispatch(editor.state.tr.setMeta(aiSuggestionsKey, { add: placed }));
    total += placed.length;
  }
  return { count: total, what: range.what, source, where, usage: usageSummary(spent) };
}

/** Tokens and cost across a check's batches; cost is null if any batch's cost is unknown. */
export function usageSummary(entries: UsageEntry[]) {
  const tokens = entries.reduce((sum, entry) => sum + (entry.inputTokens ?? 0) + (entry.outputTokens ?? 0), 0);
  const cost = entries.every((entry) => entry.cost !== null) ? entries.reduce((sum, entry) => sum + (entry.cost ?? 0), 0) : null;
  return { tokens, cost, local: entries.length > 0 && entries.every((entry) => entry.priceSource === "local") };
}

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** "$0.0123", or "under $0.0001" for tiny amounts, so a cost never reads as zero when it is not. */
export function formatCost(cost: number) {
  if (cost === 0) return "$0.00";
  return cost < 0.0001 ? "under $0.0001" : dollars.format(cost);
}

/** One sentence on what a check used, for the notice that ends it. */
export function describeUsage({ tokens, cost, local }: ReturnType<typeof usageSummary>) {
  const used = `Used ${new Intl.NumberFormat().format(tokens)} tokens`;
  if (local) return `${used}, free on this computer.`;
  if (cost === null) return `${used}; add the model's price in Tools → AI connections to see the cost.`;
  return `${used}, about ${formatCost(cost)}.`;
}
