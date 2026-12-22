import { Extension, type JSONContent } from "@tiptap/core";
import { DOMSerializer, Fragment, type Node as DocumentNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/react";
import type { UsageEntry } from "../../../shared/ai-usage.ts";
import { renderEquation } from "./equations.ts";
import { insertionNodes } from "./insertMarkdown.ts";
import { renderInlineMath } from "./scientific.tsx";
import { appendixPosition } from "../structure.ts";
import { currentSection } from "./readingSection.ts";
import {
  acceptFieldSuggestion, fieldSuggestions, removeFieldSuggestions, showFieldSuggestion,
} from "./fieldSuggestions.ts";

/**
 * AI suggestions: the edits and additions the AI chat, and AI comments, propose. Changes to text show with a purple
 * dotted underline, additions as a preview where they would go; the author accepts or ignores each, in the text or
 * where it was proposed. Suggestions belong to this editor only: they are never saved, shared with collaborators,
 * or exported.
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
   * For a change to a plain-text field beside the main text, such as the title or the abstract: the field's id
   * (see shared/document-fields.ts), with `from` and `to` offsets in its text. Absent for the main text.
   */
  field?: string;
  /**
   * New blocks to add, rather than a change to text: `from` and `to` are the same place, between two blocks at the
   * top level, `original` is empty, `replacement` is the Markdown they were written in, and `blocks` the manuscript
   * blocks it became (see insertMarkdown.ts). For the preview: `labels` names the cross-references in them, and
   * `citations` gives each citation's text in the manuscript's style, in order.
   */
  insert?: true;
  blocks?: JSONContent[];
  /**
   * For a change to text whose replacement has formatting, citations, cross-references, maths or footnotes: the
   * inline content of each piece of the replacement between the atoms the edit keeps (see insertMarkdown.ts).
   * `replacement` is then the text as it will read.
   */
  inline?: JSONContent[][];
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
  drawAddition(preview, doc, suggestion);
  return preview;
}

/** What new blocks draw in a preview: the blocks, and their cross-references and citations as they will read. */
export type AdditionPreview = Pick<AISuggestion, "blocks" | "labels" | "citations">;

/**
 * Draws new blocks into `preview` as the editor would: maths, citations, cross-references, and tables numbered after
 * those before `at` (the end of the text when not given). Returns false when the blocks don't fit the manuscript.
 */
export function drawAddition(preview: HTMLElement, doc: DocumentNode, suggestion: AdditionPreview & { from?: number }) {
  const nodes = insertionNodes(doc.type.schema, suggestion.blocks ?? []);
  if (!nodes) return false;
  preview.append(DOMSerializer.fromSchema(doc.type.schema).serializeFragment(Fragment.from(nodes)));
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
  doc.nodesBetween(0, Math.min(suggestion.from ?? doc.content.size, doc.content.size), (node) => {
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
  return true;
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

/**
 * Selects a suggestion's text, or, for an addition, puts the cursor where it would go; and scrolls it smoothly into
 * view, all of it: an addition's whole preview, not only the cursor beside it.
 */
export function showAISuggestion(editor: Editor, suggestion: { from: number; to: number; id?: string; field?: string }) {
  if (suggestion.field) {
    showFieldSuggestion(suggestion);
    return;
  }
  const { state, view } = editor;
  const selection = suggestion.from === suggestion.to ? TextSelection.near(state.doc.resolve(suggestion.from))
    : TextSelection.create(state.doc, suggestion.from, suggestion.to);
  view.dispatch(state.tr.setSelection(selection));
  view.focus();
  // A frame later, once focus and the selection have settled, so nothing moves the page after the scroll starts.
  window.requestAnimationFrame(() => {
    const pieces = suggestion.id ? [...view.dom.querySelectorAll<HTMLElement>(`[data-ai-suggestion="${CSS.escape(suggestion.id)}"]`)] : [];
    if (pieces.length) reveal(pieces);
    else if (!view.isDestroyed) view.dispatch(view.state.tr.scrollIntoView());
  });
}

/** The nearest ancestor that scrolls vertically, or the page. */
function scrollerOf(element: HTMLElement) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (/auto|scroll|overlay/u.test(overflowY) && parent.scrollHeight > parent.clientHeight) return parent;
  }
  return document.scrollingElement as HTMLElement;
}

/**
 * Scrolls `pieces` into view in one smooth move, keeping a margin: centred when they fit, their top near the top
 * when they are taller than the view. Nothing moves when they are already in full view.
 */
function reveal(pieces: HTMLElement[]) {
  const rects = pieces.map((piece) => piece.getBoundingClientRect());
  const top = Math.min(...rects.map((rect) => rect.top));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  const scroller = scrollerOf(pieces[0]);
  const page = scroller === document.scrollingElement;
  const frame = page ? { top: 0, height: window.innerHeight } : scroller.getBoundingClientRect();
  const margin = Math.min(64, frame.height / 6);
  if (top >= frame.top + margin && bottom <= frame.top + frame.height - margin) return;
  const fits = bottom - top <= frame.height - margin * 2;
  const by = fits ? (top + bottom) / 2 - (frame.top + frame.height / 2) : top - (frame.top + margin);
  const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  (page ? window : scroller).scrollBy({ top: by, behavior });
}

/** The AI suggestion under a position, with its current place in the document. */
export function aiSuggestionAt(state: EditorState, position: number): AISuggestion | undefined {
  const found = aiSuggestionsKey.getState(state)?.find(position, position);
  const decoration = found?.find((candidate) => candidate.from <= position && position <= candidate.to) ?? found?.[0];
  return decoration ? { ...(decoration.spec.suggestion as AISuggestion), from: decoration.from, to: decoration.to } : undefined;
}

export type ListedSuggestion = AISuggestion & { id: string };

/**
 * Every AI suggestion with its current place, in document order: those for the fields above the main text, such as
 * the title and abstract, first.
 */
export function listAISuggestions(state: EditorState): ListedSuggestion[] {
  return [...fieldSuggestions(), ...(aiSuggestionsKey.getState(state)?.find() ?? [])
    .map((decoration) => ({ ...(decoration.spec.suggestion as AISuggestion), id: decoration.spec.id as string, from: decoration.from, to: decoration.to }))
    .sort((a, b) => a.from - b.from || a.to - b.to)];
}

function removeSuggestion(editor: Editor, suggestion: AISuggestion) {
  const decoration = aiSuggestionsKey.getState(editor.state)?.find(suggestion.from, suggestion.to)
    .find((candidate) => (candidate.spec.suggestion as AISuggestion).original === suggestion.original
      && (candidate.spec.suggestion as AISuggestion).replacement === suggestion.replacement);
  if (decoration) editor.view.dispatch(editor.state.tr.setMeta(aiSuggestionsKey, { remove: decoration.spec.suggestion }));
}

export function ignoreAISuggestion(editor: Editor, suggestion: AISuggestion) {
  if (suggestion.field) {
    removeFieldSuggestions((entry) => entry.field === suggestion.field && entry.original === suggestion.original
      && entry.replacement === suggestion.replacement && entry.chatEditId === suggestion.chatEditId);
    decide(suggestion, "ignored");
    return;
  }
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
  if (suggestion.field) {
    if (!acceptFieldSuggestion(suggestion)) return false;
    decide(suggestion, "accepted");
    return true;
  }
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
  let applied = 0;
  let limit = Number.POSITIVE_INFINITY;
  const accepted: AISuggestion[] = [];
  // The fields' suggestions each change their own field, before the main text's transaction starts.
  for (const suggestion of fieldSuggestions().filter(which)) {
    if (!acceptFieldSuggestion(suggestion)) continue;
    applied++;
    accepted.push(suggestion);
  }
  const tr = editor.state.tr;
  // From the end backwards, so each change leaves the positions before it untouched.
  for (const suggestion of listAISuggestions(editor.state).reverse()) {
    if (suggestion.field || suggestion.to > limit || !which(suggestion)) continue;
    if (applySuggestion(tr, suggestion)) {
      applied++;
      limit = suggestion.from;
      accepted.push(suggestion);
    }
  }
  if (tr.docChanged) editor.view.dispatch(tr);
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
  if (pieces.length !== runs.length || (suggestion.inline && suggestion.inline.length !== runs.length)) return false;
  for (let index = runs.length - 1; index >= 0; index--) {
    const { from, to } = runs[index];
    const inline = suggestion.inline?.[index];
    if (inline) {
      // New text keeps the formatting of the text it replaces, such as italics, with its own on top.
      const nodes = inlineNodes(doc, inline, from, to);
      if (!nodes) return false;
      if (nodes.length) tr.replaceWith(from, to, nodes);
      else if (to > from) tr.delete(from, to);
    } else if (pieces[index]) tr.insertText(pieces[index], from, to);
    else if (to > from) tr.delete(from, to);
  }
  return true;
}

/** Inline content as nodes, with the marks of the text at `from`; null when it doesn't fit a paragraph. */
function inlineNodes(doc: DocumentNode, content: JSONContent[], from: number, to: number) {
  const { schema } = doc.type;
  const at = doc.nodeAt(from);
  const around = at?.isText && from < to ? at.marks : doc.resolve(from).marks();
  try {
    const nodes = content.map((json) => {
      const node = schema.nodeFromJSON(json);
      return node.isText ? node.mark(around.reduce((set, mark) => mark.addToSet(set), node.marks)) : node;
    });
    schema.nodes.paragraph.create(null, nodes).check();
    return nodes;
  } catch {
    return null;
  }
}

/** Takes away the suggestions that match, without recording a decision: when the chat they came from is cleared, say. */
export function removeAISuggestions(editor: Editor, which: (suggestion: AISuggestion) => boolean) {
  removeFieldSuggestions(which);
  const gone = (aiSuggestionsKey.getState(editor.state)?.find() ?? [])
    .map((decoration) => decoration.spec.suggestion as AISuggestion).filter(which);
  if (gone.length && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(aiSuggestionsKey, { removeAll: gone }));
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

/** Fired on the window when a connection is added, changed, removed or made the default. */
export const aiConnectionsChanged = "scidoc:ai-connections-changed";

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
