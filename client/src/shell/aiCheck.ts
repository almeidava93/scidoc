import { Extension, type JSONContent } from "@tiptap/core";
import { DOMSerializer, Fragment, type Node as DocumentNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/react";
import type { UsageEntry } from "../../../shared/ai-usage.ts";
import { renderEquation } from "./equations.ts";
import { insertionNodes } from "./insertMarkdown.ts";
import { renderInlineMath } from "./scientific.tsx";
import { proofingSegments } from "./proofing.ts";
import { appendixPosition } from "../structure.ts";
import { currentSection } from "./StatusBar.tsx";

/**
 * The AI check: sends the selected paragraphs, the current section, or the whole manuscript to the
 * user's default AI connection and shows its suggestions with a purple dotted underline and in the AI
 * suggestions panel. Suggestions belong to this editor only: they are never saved, shared with
 * collaborators, or exported.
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
  /** For an edit an AI comment proposed: its thread and comment. */
  threadId?: string;
  commentId?: string;
  /** For an edit the AI chat proposed: its id in the conversation. */
  chatEditId?: string;
  /**
   * New blocks to add, rather than a change to text: `from` and `to` are the same place, between two blocks at the
   * top level, `original` is empty, `replacement` is the Markdown they were written in, and `blocks` the manuscript
   * blocks it became (see insertMarkdown.ts). For the preview: `labels` names the cross-references in them, and
   * `citations` gives each citation's text in the manuscript's style, in order.
   */
  insert?: true;
  blocks?: JSONContent[];
  labels?: Record<string, string>;
  citations?: string[];
};

/**
 * Where new blocks go: after the top-level block holding `after` (a position inside it), at the start of the
 * manuscript when `after` is 0, or at the end of the main text, before any appendix, when it is null. Empty
 * paragraphs just before that place are passed over, so new text never follows a blank line.
 */
export function insertionPosition(doc: DocumentNode, after: number | null) {
  let position: number;
  if (after === 0) position = 0;
  else if (after === null) {
    const appendix = appendixPosition(doc);
    position = appendix >= 0 ? appendix : doc.content.size;
  } else {
    const resolved = doc.resolve(Math.min(after, doc.content.size));
    position = resolved.depth ? resolved.after(1) : after;
  }
  for (;;) {
    const before = doc.resolve(position).nodeBefore;
    if (before?.type.name !== "paragraph" || before.content.size) break;
    position -= before.nodeSize;
  }
  return position;
}

/** The preview of new blocks, shown where they would go, built as the editor would draw them. */
function insertionPreview(doc: DocumentNode, suggestion: AISuggestion, id: string) {
  const preview = document.createElement("div");
  preview.className = "ai-suggestion-insert";
  preview.contentEditable = "false";
  preview.dataset.aiSuggestion = id;
  preview.title = `Suggested addition: ${suggestion.explanation} (${suggestion.source})`;
  preview.setAttribute("aria-label", "Suggested addition");
  const nodes = insertionNodes(doc.type.schema, suggestion.blocks ?? []);
  if (nodes) preview.append(DOMSerializer.fromSchema(doc.type.schema).serializeFragment(Fragment.from(nodes)));
  for (const element of preview.querySelectorAll<HTMLElement>("[data-cross-reference]")) {
    element.textContent = suggestion.labels?.[element.dataset.crossReference ?? ""] ?? element.textContent;
  }
  // Maths, citations and tables as the editor draws them.
  for (const element of preview.querySelectorAll<HTMLElement>("[data-inline-math]")) {
    element.innerHTML = renderInlineMath(element.dataset.inlineMath ?? element.textContent ?? "");
  }
  for (const element of preview.querySelectorAll<HTMLElement>("pre[data-equation]")) {
    const equation = document.createElement("div");
    equation.className = "equation-preview";
    equation.innerHTML = renderEquation(element.textContent ?? "");
    element.replaceWith(equation);
  }
  preview.querySelectorAll<HTMLElement>("[data-citation]").forEach((element, index) => {
    const text = suggestion.citations?.[index];
    if (text) element.textContent = text;
  });
  let tables = 0;
  doc.nodesBetween(0, Math.min(suggestion.from, doc.content.size), (node) => {
    if (node.type.name === "table") tables++;
    return node.type.name !== "table";
  });
  for (const element of preview.querySelectorAll<HTMLElement>("table")) {
    const caption = document.createElement("div");
    caption.className = "table-caption";
    const label = caption.appendChild(document.createElement("span"));
    label.className = "table-label";
    label.textContent = `Table ${++tables}.`;
    caption.append(element.dataset.caption ?? "");
    element.before(caption);
  }
  return preview;
}

type Decision = (suggestion: AISuggestion, status: "accepted" | "ignored") => void;
let decided: Decision | null = null;

/** Hears when the author accepts or ignores a suggestion that came from an AI comment, to record it there. */
export function onCommentEditDecided(listener: Decision | null) {
  decided = listener;
}

const listeners = new Set<Decision>();

/** Hears every accepted or ignored suggestion, wherever it was decided: in the text, a panel, a comment or the chat. */
export function onAISuggestionDecided(listener: Decision) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function decide(suggestion: AISuggestion, status: "accepted" | "ignored") {
  if (suggestion.commentId) decided?.(suggestion, status);
  for (const listener of listeners) listener(suggestion, status);
}

export type AIConnectionSummary = {
  id: string; name: string; provider: string; model: string; host: string; local: boolean;
  inputPrice?: number | null; outputPrice?: number | null;
};

/** Stands for a citation, cross-reference, maths or other inline atom in suggestion text. */
export const placeholder = "￼";
export const aiSuggestionsKey = new PluginKey<DecorationSet>("aiSuggestions");
/** Tells apart the pieces of one suggestion (split around a citation, say) from separate suggestions. */
let nextId = 1;
/** `inserted`: additions accepted in this transaction, whose previews go (no text changed under them to drop them). */
type Meta = { add?: AISuggestion[]; remove?: AISuggestion; removeAll?: AISuggestion[]; inserted?: AISuggestion[]; clear?: true };
const sameAddition = (a: AISuggestion, b: AISuggestion) =>
  a.insert && b.insert && a.replacement === b.replacement && a.explanation === b.explanation && a.source === b.source && a.chatEditId === b.chatEditId;

const isCode = (node: DocumentNode) => node.marks.some((mark) => mark.type.name === "code");

/** The text of a range as the check saw it: atoms such as citations and maths are one placeholder each. */
export function rangeText(doc: DocumentNode, from: number, to: number) {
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
          if (meta?.inserted?.length) {
            const inserted = meta.inserted;
            set = set.remove(set.find(undefined, undefined, (spec) => inserted.some((added) => sameAddition(added, spec.suggestion as AISuggestion))));
          }
          if (meta?.removeAll?.length) {
            const gone = new Set(meta.removeAll);
            set = set.remove(set.find(undefined, undefined, (spec) => gone.has(spec.suggestion)));
          }
          if (meta?.add?.length) {
            set = set.add(tr.doc, meta.add.map((suggestion) => {
              const id = String(nextId++);
              if (suggestion.insert) {
                return Decoration.widget(suggestion.from, () => insertionPreview(tr.doc, suggestion, id), { suggestion, id, key: `ai-insert-${id}`, side: -1 });
              }
              return Decoration.inline(suggestion.from, suggestion.to,
                { class: "ai-suggestion", title: `${suggestion.explanation} (${suggestion.source})`, "data-ai-suggestion": id },
                { suggestion, id, inclusiveStart: false, inclusiveEnd: false });
            }));
          }
          return set;
        },
      },
      props: { decorations: (state) => aiSuggestionsKey.getState(state) },
    })];
  },
});

/** Selects a suggestion's text, or, for an addition, puts the cursor where it would go; and brings it into view. */
export function showAISuggestion(editor: Editor, suggestion: { from: number; to: number }) {
  const { state, view } = editor;
  const selection = suggestion.from === suggestion.to ? TextSelection.near(state.doc.resolve(suggestion.from))
    : TextSelection.create(state.doc, suggestion.from, suggestion.to);
  view.dispatch(state.tr.setSelection(selection).scrollIntoView());
  view.focus();
}

/** The AI suggestion under a position, with its current place in the document. */
export function aiSuggestionAt(state: EditorState, position: number): AISuggestion | undefined {
  const found = aiSuggestionsKey.getState(state)?.find(position, position);
  const decoration = found?.find((candidate) => candidate.from <= position && position <= candidate.to) ?? found?.[0];
  return decoration ? { ...(decoration.spec.suggestion as AISuggestion), from: decoration.from, to: decoration.to } : undefined;
}

export function aiSuggestionCount(state: EditorState) {
  return aiSuggestionsKey.getState(state)?.find().length ?? 0;
}

export type ListedSuggestion = AISuggestion & { id: string };

/** Every AI suggestion with its current place, in document order. */
export function listAISuggestions(state: EditorState): ListedSuggestion[] {
  return (aiSuggestionsKey.getState(state)?.find() ?? [])
    .map((decoration) => ({ ...(decoration.spec.suggestion as AISuggestion), id: decoration.spec.id as string, from: decoration.from, to: decoration.to }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
}

function removeSuggestion(editor: Editor, suggestion: AISuggestion) {
  const decoration = aiSuggestionsKey.getState(editor.state)?.find(suggestion.from, suggestion.to)
    .find((candidate) => (candidate.spec.suggestion as AISuggestion).original === suggestion.original
      && (candidate.spec.suggestion as AISuggestion).replacement === suggestion.replacement);
  if (decoration) editor.view.dispatch(editor.state.tr.setMeta(aiSuggestionsKey, { remove: decoration.spec.suggestion }));
}

export function ignoreAISuggestion(editor: Editor, suggestion: AISuggestion) {
  removeSuggestion(editor, suggestion);
  decide(suggestion, "ignored");
  editor.commands.focus(null, { scrollIntoView: false });
}

/** Shows suggestions, such as edits AI comments propose. */
export function addAISuggestions(editor: Editor, suggestions: AISuggestion[]) {
  if (suggestions.length && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(aiSuggestionsKey, { add: suggestions }));
}

/**
 * Applies a suggestion text run by text run, so citations, cross-references, and maths inside the
 * quoted text stay exactly where they are.
 */
export function acceptAISuggestion(editor: Editor, suggestion: AISuggestion) {
  const tr = editor.state.tr;
  if (!applySuggestion(tr, suggestion)) return false;
  // Accepting from a comment or the panel keeps the page where it is: the cursor may be far from the edit.
  editor.view.dispatch(tr);
  decide(suggestion, "accepted");
  editor.commands.focus(null, { scrollIntoView: false });
  return true;
}

/**
 * Accepts every suggestion in one step, so a single undo reverts them all. A suggestion that overlaps
 * one already applied is skipped, since its text has changed.
 */
export function acceptAllAISuggestions(editor: Editor, which: (suggestion: ListedSuggestion) => boolean = () => true) {
  const tr = editor.state.tr;
  let applied = 0;
  let limit = Number.POSITIVE_INFINITY;
  const accepted: AISuggestion[] = [];
  // From the end backwards, so each change leaves the positions before it untouched.
  for (const suggestion of listAISuggestions(editor.state).reverse()) {
    if (suggestion.to > limit || !which(suggestion)) continue;
    if (applySuggestion(tr, suggestion)) {
      applied++;
      limit = suggestion.from;
      accepted.push(suggestion);
    }
  }
  if (applied) editor.view.dispatch(tr);
  for (const suggestion of accepted) decide(suggestion, "accepted");
  return applied;
}

/** Adds the suggestion's change to a transaction; false if its text no longer matches. */
function applySuggestion(tr: Transaction, suggestion: AISuggestion) {
  const { doc } = tr;
  if (suggestion.insert) {
    // New blocks go only between blocks at the top level, as they were placed.
    if (suggestion.from !== suggestion.to || suggestion.from > doc.content.size || doc.resolve(suggestion.from).depth !== 0) return false;
    const nodes = insertionNodes(doc.type.schema, suggestion.blocks ?? []);
    if (!nodes?.length) return false;
    tr.insert(suggestion.from, nodes);
    const meta = (tr.getMeta(aiSuggestionsKey) as Meta | undefined) ?? {};
    tr.setMeta(aiSuggestionsKey, { ...meta, inserted: [...meta.inserted ?? [], suggestion] });
    return true;
  }
  if (rangeText(doc, suggestion.from, suggestion.to) !== suggestion.original) return false;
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
  if (pieces.length !== runs.length) return false;
  for (let index = runs.length - 1; index >= 0; index--) {
    const { from, to } = runs[index];
    if (pieces[index]) tr.insertText(pieces[index], from, to);
    else if (to > from) tr.delete(from, to);
  }
  return true;
}

/** Takes away the suggestions that match, without recording a decision: when the chat they came from is cleared, say. */
export function removeAISuggestions(editor: Editor, which: (suggestion: AISuggestion) => boolean) {
  const gone = (aiSuggestionsKey.getState(editor.state)?.find() ?? [])
    .map((decoration) => decoration.spec.suggestion as AISuggestion).filter(which);
  if (gone.length && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(aiSuggestionsKey, { removeAll: gone }));
}

export function clearAISuggestions(editor: Editor) {
  editor.view.dispatch(editor.state.tr.setMeta(aiSuggestionsKey, { clear: true }));
}

export type AICheckScope = "selection-or-section" | "manuscript";

/**
 * The text to send: the whole manuscript, the selection, or the section around the cursor.
 * "selection-or-section" is the selection when there is one.
 */
export function rangeToCheck(editor: Editor, scope: AICheckScope | "section" | "selection") {
  const { doc, selection } = editor.state;
  if (scope === "manuscript") return { from: 0, to: doc.content.size, what: "the manuscript" };
  if (scope === "selection" || (scope === "selection-or-section" && !selection.empty)) {
    return { from: selection.from, to: selection.to, what: "the selection" };
  }
  return sectionAround(editor, selection.from);
}

/** The section holding a position, from its heading to the next heading of the same or a higher level. */
export function sectionAround(editor: Editor, position: number) {
  const { doc } = editor.state;
  const section = currentSection(editor, position);
  let from = 0;
  let level = 0;
  if (section) {
    from = section.pos;
    level = doc.nodeAt(section.pos)?.attrs.level ?? 1;
  }
  // The start of the appendix ends a section, and text between it and the first appendix heading is its own part.
  const appendix = appendixPosition(doc);
  if (appendix >= 0 && position > appendix && from < appendix) {
    from = appendix + 1;
    level = 0;
  }
  let to = doc.content.size;
  doc.forEach((node, offset) => {
    if (offset <= from || to !== doc.content.size) return;
    if (node.type.name === "appendix") to = offset;
    else if (node.type.name === "heading" && (level === 0 || (node.attrs.level as number) <= level)) to = offset;
  });
  const what = level ? `“${section?.title}”` : from > 0 ? "the start of the appendix" : "the text before the first heading";
  return { from, to, what };
}

/** About 1,500 words of English per request. */
const batchCharacters = 9000;
/** Requests sent at a time. */
const parallelRequests = 2;
/** Tokens each request spends on the instructions, before the text. */
const promptTokens = 800;

/** What a check would send: its paragraphs in batches, with word and rough token counts for the estimate. */
export function planAICheck(editor: Editor, scope: AICheckScope) {
  const range = rangeToCheck(editor, scope);
  const segments = proofingSegments(editor.state.doc).filter(({ offsets }) =>
    offsets[0] < range.to && offsets[offsets.length - 1] >= range.from);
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
  const characters = segments.reduce((total, { text }) => total + text.length, 0);
  const words = segments.reduce((total, { text }) => total + (text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0), 0);
  // About four characters a token in English; answers are mostly short quotes and explanations.
  const inputTokens = Math.ceil(characters / 4) + batches.length * promptTokens;
  return { ...range, segments, batches: segments.length ? batches : [], characters, words, inputTokens,
    outputTokens: { grammar: Math.ceil(characters / 4 * 0.2), clarity: Math.ceil(characters / 4 * 0.35) } };
}

/** The default connection, or an error asking for one. */
export async function defaultAIConnection(signal?: AbortSignal) {
  const listing = await fetch("/api/ai/connections", { signal });
  const { defaultId, connections } = await listing.json() as { defaultId: string | null; connections: AIConnectionSummary[] };
  const connection = connections.find(({ id }) => id === defaultId);
  if (!connection) throw new AICheckError("Add an AI connection first.", true);
  return connection;
}

/** US dollars per million tokens. */
export type ModelPrice = { input: number; output: number };

/** A connection's price for estimates: its own, else the price list's; a local model without one is free. Null when unknown. */
export async function connectionPrice(connection: AIConnectionSummary): Promise<ModelPrice | null> {
  if (connection.inputPrice != null && connection.outputPrice != null) return { input: connection.inputPrice, output: connection.outputPrice };
  if (connection.local && connection.provider === "ollama") return { input: 0, output: 0 };
  const response = await fetch(`/api/ai/prices?${new URLSearchParams({ provider: connection.provider, model: connection.model })}`);
  const listed = response.ok ? (await response.json()).price as ModelPrice | null : null;
  return listed ?? (connection.local ? { input: 0, output: 0 } : null);
}

export class AICheckError extends Error {
  constructor(message: string, readonly needsConnection = false) {
    super(message);
  }
}

export type AICheckProgress = { done: number; total: number; found: number; message: string };

/**
 * Checks in batches of whole paragraphs, two at a time. Each batch's suggestions are placed as soon
 * as it returns, in paragraphs whose text has not changed since; stopping keeps those already placed.
 */
export async function runAICheck(editor: Editor, options: {
  scope: AICheckScope;
  language: string;
  level: "grammar" | "clarity";
  signal: AbortSignal;
  onProgress: (progress: AICheckProgress) => void;
}) {
  const plan = planAICheck(editor, options.scope);
  if (!plan.batches.length) throw new AICheckError(`There is no text to check in ${plan.what}.`);
  const connection = await defaultAIConnection(options.signal);
  const where = connection.local ? "on this computer" : `at ${connection.host}`;

  let total = 0;
  let done = 0;
  const spent: UsageEntry[] = [];
  let source = `${connection.name}, ${connection.model}`;
  const progress = () => options.onProgress({ done, total: plan.batches.length, found: total,
    message: `Checking ${plan.what} with ${connection.name} (${connection.model}) ${where}…`
      + (plan.batches.length > 1 ? ` Part ${Math.min(done + 1, plan.batches.length)} of ${plan.batches.length}.` : "") });

  async function check(paragraphs: { id: string; text: string }[]) {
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
    if (placed.length && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(aiSuggestionsKey, { add: placed }));
    total += placed.length;
    done++;
    progress();
  }

  progress();
  // Two workers take batches in order; the first failure stops the rest.
  let next = 0;
  let failure: unknown = null;
  const worker = async () => {
    while (next < plan.batches.length && failure === null && !options.signal.aborted) {
      const batch = plan.batches[next++];
      try {
        await check(batch);
      } catch (error) {
        failure ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallelRequests, plan.batches.length) }, worker));
  if (failure !== null) throw failure;
  options.signal.throwIfAborted();
  return { count: total, what: plan.what, source, where, usage: usageSummary(spent) };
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
  if (cost === null) return `${used}; add the model's price in AI → AI connections to see the cost.`;
  return `${used}, about ${formatCost(cost)}.`;
}
