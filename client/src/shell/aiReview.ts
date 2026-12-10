import type { Editor } from "@tiptap/core";
import type { Node as DocumentNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { useCallback, useEffect, useRef, useState } from "react";
import type { UsageEntry } from "../../../shared/ai-usage.ts";
import type { CommentAction, CommentThread, EditProposal, ThreadComment } from "../../../shared/comments.ts";
import { citationTexts } from "../citation-preview.ts";
import { getTargets } from "../structure.ts";
import {
  type AIConnectionSummary, AICheckError, type AISuggestion, acceptAISuggestion, addAISuggestions, defaultAIConnection, ignoreAISuggestion,
  listAISuggestions, onCommentEditDecided, placeholder, rangeText, rangeToCheck, sectionAround, usageSummary,
} from "./aiCheck.ts";
import { newCommentId } from "./comments.ts";

/**
 * AI review: the model comments on the content in the same threads people use, and can reply in
 * them. Unlike the copy edit, the model reads citations, cross-references and maths as the reader
 * sees them, so it can follow the argument; every character still maps back to its place in the
 * document, so a quoted passage can be anchored.
 */

/** A block's text as a reader sees it, with the document position of every character. */
export type ReadableSegment = { text: string; offsets: number[]; from: number; to: number };

const wordPattern = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;

export function readableSegments(editor: Editor): ReadableSegment[] {
  const { doc } = editor.state;
  const citations = citationTexts(editor);
  const targets = getTargets(editor);
  const byId = new Map(targets.map((target) => [target.id, target]));
  const headings = new Map(targets.filter(({ kind }) => kind === "heading").map((target) => [target.pos, target]));
  const segments: ReadableSegment[] = [];

  function collect(node: DocumentNode, start: number, segment: ReadableSegment) {
    const append = (value: string, position: number) => {
      for (let index = 0; index < value.length; index++) segment.offsets.push(position);
      segment.text += value;
    };
    node.forEach((child, offset) => {
      const position = start + offset;
      if (child.isText) {
        const value = child.text ?? "";
        for (let index = 0; index < value.length; index++) segment.offsets.push(position + index);
        segment.text += value;
        return;
      }
      switch (child.type.name) {
        case "citation": append(citations.get(position) ?? "[citation]", position); break;
        case "crossReference": append(byId.get(child.attrs.targetId)?.label ?? "[missing cross-reference]", position); break;
        case "inlineMath": append(`$${child.attrs.latex}$`, position); break;
        case "footnote":
          append(" [Footnote: ", position);
          collect(child, position + 1, segment);
          append("]", position + child.nodeSize - 1);
          break;
        default: append(" ", position);
      }
    });
  }

  doc.descendants((node, position) => {
    if (!node.isTextblock) return true;
    const segment: ReadableSegment = { text: "", offsets: [], from: position, to: position + node.nodeSize };
    const heading = headings.get(position);
    if (heading) {
      const prefix = `${"#".repeat(heading.level)} ${heading.number ? `${heading.number} ` : ""}`;
      for (let index = 0; index < prefix.length; index++) segment.offsets.push(position + 1);
      segment.text = prefix;
    }
    collect(node, position + 1, segment);
    if (/[\p{L}\p{N}]/u.test(segment.text)) segments.push(segment);
    return false;
  });
  return segments;
}

/** The text between two positions, as the reader sees it, one block per line. */
export function readableText(segments: ReadableSegment[], from: number, to: number) {
  const lines: string[] = [];
  for (const segment of segments) {
    if (segment.to <= from || segment.from >= to) continue;
    let line = "";
    segment.offsets.forEach((offset, index) => { if (offset >= from && offset < to) line += segment.text[index]; });
    if (line.trim()) lines.push(line.trim());
  }
  return lines.join("\n\n");
}

export type AIReviewScope = "selection" | "section" | "manuscript";
/** Tokens each review spends on instructions and the answer, beyond the text. */
const promptTokens = 1000;
const answerTokens = 3000;

/** What a review would send, with rough counts for the estimate. */
export function planAIReview(editor: Editor, scope: AIReviewScope, abstract: string) {
  const range = rangeToCheck(editor, scope);
  const all = readableSegments(editor);
  const segments = all.filter((segment) => segment.from < range.to && segment.to > range.from);
  const paragraphs = segments.map(({ text }, index) => ({ id: `p${index + 1}`, text }));
  const outline = scope === "manuscript" ? undefined
    : getTargets(editor).filter(({ kind }) => kind === "heading").map(({ number, title }) => `${number} ${title}`.trim());
  const context = scope === "manuscript" ? "" : `${outline?.join("\n") ?? ""}${abstract}`;
  const characters = paragraphs.reduce((total, { text }) => total + text.length, 0);
  const words = paragraphs.reduce((total, { text }) => total + (text.match(wordPattern)?.length ?? 0), 0);
  return { ...range, segments, paragraphs, outline, abstract: scope === "manuscript" ? undefined : abstract.trim() || undefined,
    characters, words, inputTokens: Math.ceil((characters + context.length) / 4) + promptTokens, outputTokens: answerTokens };
}

type Act = (action: CommentAction) => Promise<boolean>;
type ReviewAnswer = {
  error?: string; needsConnection?: boolean; connection?: AIConnectionSummary; usage?: UsageEntry;
  comments?: { paragraph: string; quote: string; comment: string; found: boolean; edit?: EditProposal }[];
};

export const aiAuthorName = (connection: { name: string; model: string }) => `${connection.name} (${connection.model})`.slice(0, 80);

/**
 * Sends the request and the text, then anchors each comment to the passage it quotes, as the
 * document is now. A comment whose quote is not found is attached to the start of its paragraph,
 * with the quote in the comment.
 */
export async function runAIReview(editor: Editor, options: {
  scope: AIReviewScope; instruction: string; language: string; abstract: string;
  connection: AIConnectionSummary; signal: AbortSignal; act: Act;
}) {
  const plan = planAIReview(editor, options.scope, options.abstract);
  if (!plan.paragraphs.length) throw new AICheckError(`There is no text to review in ${plan.what}.`);
  const response = await fetch("/api/ai/review", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ connectionId: options.connection.id, language: options.language, instruction: options.instruction,
      scope: plan.what, paragraphs: plan.paragraphs, outline: plan.outline, abstract: plan.abstract }),
    signal: options.signal,
  });
  const result = await response.json().catch(() => ({})) as ReviewAnswer;
  const usage = usageSummary(result.usage ? [result.usage] : []);
  if (!response.ok) throw new AICheckError(result.error ?? `The AI review failed (${response.status}).`, result.needsConnection);
  const connection = result.connection ?? options.connection;
  const model = result.usage?.model || connection.model;

  const type = editor.schema.marks.comment;
  const sent = new Map(plan.paragraphs.map(({ id, text }) => [id, text]));
  const current = readableSegments(editor);
  const placed: { threadId: string; quote: string; body: string; edit?: EditProposal }[] = [];
  const transaction = editor.state.tr;
  for (const comment of result.comments ?? []) {
    let segment = current.find(({ text }) => text === sent.get(comment.paragraph));
    let start = comment.found && segment ? segment.text.indexOf(comment.quote) : -1;
    if (start < 0 && comment.found) {
      // The paragraph changed while the model was reading: look for the passage anywhere.
      for (const candidate of current) {
        const found = candidate.text.indexOf(comment.quote);
        if (found >= 0) { segment = candidate; start = found; break; }
      }
    }
    let from = -1;
    let to = -1;
    if (segment && start >= 0) {
      from = segment.offsets[start];
      to = segment.offsets[start + comment.quote.length - 1] + 1;
    }
    const anchored = from >= 0 && to > from;
    if (!anchored) {
      const host = segment ?? current.find((candidate) => candidate.to > plan.from) ?? current[0];
      const word = host && [...host.text.matchAll(wordPattern)].find((match) => host.offsets[match.index] > host.from);
      if (!host || !word) continue;
      from = host.offsets[word.index];
      to = host.offsets[word.index + word[0].length - 1] + 1;
    }
    const threadId = newCommentId();
    transaction.addMark(from, to, type.create({ threadId }));
    const quote = anchored ? comment.quote : comment.quote || editor.state.doc.textBetween(from, to, " ", " ");
    placed.push({ threadId, quote: quote.length > 500 ? `${quote.slice(0, 497)}…` : quote,
      body: anchored || !comment.quote ? comment.comment : `About “${comment.quote}”:\n\n${comment.comment}`, edit: comment.edit });
  }
  // Anchors are not edits to undo; deleting a thread removes its anchor.
  if (placed.length && !editor.isDestroyed) editor.view.dispatch(transaction.setMeta("addToHistory", false));

  let count = 0;
  for (const { threadId, quote, body, edit } of placed) {
    const created = await options.act({ action: "create", threadId, commentId: newCommentId(), quote, author: aiAuthorName({ ...connection, model }),
      body: body.slice(0, 5000), ai: { connectionId: connection.id, model, autoReply: true, context: "section" }, ...(edit && { edit }) });
    if (created) count++;
    else if (!editor.isDestroyed) {
      const removal = editor.state.tr;
      editor.state.doc.descendants((node, pos) => {
        const mark = node.marks.find((entry) => entry.type === type && entry.attrs.threadId === threadId);
        if (mark) removal.removeMark(pos, pos + node.nodeSize, mark);
      });
      editor.view.dispatch(removal.setMeta("addToHistory", false));
    }
  }
  return { count, what: plan.what, connection: { ...connection, model }, usage, first: placed[0]?.threadId ?? null };
}

/** Where a thread's anchor is now, or null when its text was deleted. */
export function anchorRange(editor: Editor, threadId: string) {
  let from = -1;
  let to = -1;
  editor.state.doc.descendants((node, pos) => {
    if (!node.marks.some((mark) => mark.type.name === "comment" && mark.attrs.threadId === threadId)) return;
    if (from < 0) from = pos;
    to = pos + node.nodeSize;
  });
  return from < 0 ? null : { from, to };
}

/** Most text a reply sends: the server's limit, less room for the thread. */
const contextLimit = 380_000;

/**
 * Asks the AI to reply in a thread, sending the thread, the commented passage as it is now, and
 * its section or the whole manuscript. Each thread has at most one reply being written; Stop ends it.
 */
export function useAIReplies({ editor, act, language, onNotice, onNeedsConnection }: {
  editor: Editor | null; act: Act; language: string;
  onNotice: (message: string) => void; onNeedsConnection: () => void;
}) {
  const [replying, setReplying] = useState<Record<string, string>>({});
  const controllers = useRef(new Map<string, AbortController>());

  const ask = useCallback(async (thread: CommentThread, latest?: { author: string; body: string }) => {
    if (!editor || controllers.current.has(thread.id)) return;
    const controller = new AbortController();
    controllers.current.set(thread.id, controller);
    setReplying((current) => ({ ...current, [thread.id]: "AI" }));
    const done = () => {
      controllers.current.delete(thread.id);
      setReplying((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== thread.id)));
    };
    try {
      const listing = await fetch("/api/ai/connections", { signal: controller.signal });
      const { connections } = await listing.json() as { connections: AIConnectionSummary[] };
      const connection = connections.find(({ id }) => id === thread.ai?.connectionId) ?? await defaultAIConnection(controller.signal);
      setReplying((current) => ({ ...current, [thread.id]: connection.name }));

      const segments = readableSegments(editor);
      const anchor = anchorRange(editor, thread.id);
      const kind = thread.ai?.context === "manuscript" || !anchor ? "manuscript" : "section";
      const range = kind === "section" && anchor ? sectionAround(editor, anchor.from) : { from: 0, to: editor.state.doc.content.size };
      const messages = [...thread.comments.map(({ author, body, ai }) => ({ author, body, ai: Boolean(ai) })),
        ...(latest ? [{ ...latest, ai: false }] : [])];
      const response = await fetch("/api/ai/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: connection.id, language, thread: messages.slice(-200), quote: thread.quote,
          passage: anchor ? readableText(segments, anchor.from, anchor.to).slice(0, 5000) : null,
          context: { kind, text: readableText(segments, range.from, range.to).slice(0, contextLimit) } }),
        signal: controller.signal,
      });
      const result = await response.json().catch(() => ({})) as {
        error?: string; needsConnection?: boolean; reply?: string; edit?: EditProposal; usage?: UsageEntry;
      };
      if (!response.ok || !result.reply) throw new AICheckError(result.error ?? `The AI reply failed (${response.status}).`, result.needsConnection);
      const model = result.usage?.model || connection.model;
      await act({ action: "reply", threadId: thread.id, commentId: newCommentId(), author: aiAuthorName({ name: connection.name, model }),
        body: result.reply.slice(0, 5000), ai: { connectionId: connection.id, model }, ...(result.edit && { edit: result.edit }) });
    } catch (error) {
      if (controller.signal.aborted) onNotice("AI reply stopped.");
      else {
        onNotice(error instanceof Error ? error.message : "The AI reply failed.");
        if (error instanceof AICheckError && error.needsConnection) onNeedsConnection();
      }
    } finally {
      done();
    }
  }, [editor, act, language, onNotice, onNeedsConnection]);

  const stop = useCallback((threadId: string) => controllers.current.get(threadId)?.abort(), []);
  return { replying, ask, stop };
}

/** The heading marker readable text starts heading blocks with, such as "## 2.1 ". */
const headingPrefix = /^#{1,3} (?:[A-Z0-9.]+ )?/u;
/** A heading marker or number an AI may write at the start of a new title, such as "## 2.1 " or "3 ". */
const looseHeadingPrefix = /^(?:#{1,3} (?:[A-Z0-9.]+ )?|[A-Z]?\d+(?:\.\d+)*\.? )/u;
/** Inline atoms an edit can carry over: their readable labels in the edit become the atoms again. */
const carried = new Set(["citation", "crossReference", "inlineMath"]);

/**
 * Turns an edit an AI comment proposes into an AI suggestion: finds its original text, as the AI read it,
 * nearest the thread's passage, and maps the labels of citations, cross-references and maths in the
 * replacement back to those atoms, so they stay linked. Null when the text is not there any more, or
 * the edit would drop or cut through an atom, a footnote or code.
 */
export function suggestionForEdit(editor: Editor, edit: EditProposal, details: {
  threadId?: string; commentId?: string; chatEditId?: string; category?: string;
  source: string; explanation: string; near?: { from: number; to: number } | null;
}): AISuggestion | null {
  const { doc } = editor.state;
  const near = details.near;
  type Candidate = { segment: ReadableSegment; start: number; original: string; replacement: string };
  const candidates: Candidate[] = [];
  for (const segment of readableSegments(editor)) {
    const skip = headingPrefix.exec(segment.text)?.[0].length ?? 0;
    for (let start = segment.text.indexOf(edit.original); start >= 0; start = segment.text.indexOf(edit.original, start + 1)) {
      if (start >= skip) {
        candidates.push({ segment, start, original: edit.original, replacement: edit.replacement });
        continue;
      }
      // The AI reads a heading as "## 2.1 Title" and may quote its marker or number. They are not text in the
      // document, so the edit applies to the title after them; a new marker or number in the replacement is dropped.
      const cut = skip - start;
      if (edit.original.length <= cut) continue;
      const quoted = edit.original.slice(0, cut);
      const replacement = edit.replacement.startsWith(quoted) ? edit.replacement.slice(cut)
        : edit.replacement.replace(looseHeadingPrefix, "");
      candidates.push({ segment, start: skip, original: edit.original.slice(cut), replacement });
    }
  }
  const distance = ({ segment, start }: Candidate) => {
    const position = segment.offsets[start];
    return !near ? 0 : position >= near.from && position < near.to ? -1 : Math.abs(position - near.from);
  };
  const best = candidates.sort((a, b) => distance(a) - distance(b))[0];
  if (!best) return null;

  const { segment, start } = best;
  const end = start + best.original.length;
  const atomAt = (index: number) => {
    const node = doc.nodeAt(segment.offsets[index]);
    return node?.isInline && !node.isText ? node : null;
  };
  // An atom's label must be inside the edit whole.
  if (start > 0 && atomAt(start) && segment.offsets[start - 1] === segment.offsets[start]) return null;
  if (end < segment.text.length && atomAt(end - 1) && segment.offsets[end] === segment.offsets[end - 1]) return null;
  const labels: string[] = [];
  for (let index = start; index < end;) {
    const atom = atomAt(index);
    if (!atom) { index++; continue; }
    if (!carried.has(atom.type.name)) return null;
    const offset = segment.offsets[index];
    let label = "";
    while (index < end && segment.offsets[index] === offset) label += segment.text[index++];
    labels.push(label);
  }
  let replacement = "";
  let rest = best.replacement;
  for (const label of labels) {
    const at = rest.indexOf(label);
    if (at < 0) return null;
    replacement += `${rest.slice(0, at)}${placeholder}`;
    rest = rest.slice(at + label.length);
  }
  replacement += rest;
  const from = segment.offsets[start];
  const to = segment.offsets[end - 1] + 1;
  const original = rangeText(doc, from, to);
  if (original.split(placeholder).length - 1 !== labels.length) return null;
  return { from, to, original, replacement, category: details.category ?? "review", explanation: details.explanation, source: details.source,
    ...(details.threadId && { threadId: details.threadId }), ...(details.commentId && { commentId: details.commentId }),
    ...(details.chatEditId && { chatEditId: details.chatEditId }) };
}

const explanationOf = (body: string) => body.length > 300 ? `${body.slice(0, 297)}…` : body;

/**
 * Edits AI comments propose, kept in step with their threads: each proposed edit shows as an AI suggestion
 * linked to its comment, and accepting or ignoring it, in the text, the suggestions panel or the comment,
 * is recorded in the comment.
 */
export function useCommentEdits({ editor, threads, act, onNotice }: {
  editor: Editor | null; threads: CommentThread[]; act: Act; onNotice: (message: string) => void;
}) {
  const placed = useRef(new Set<string>());

  useEffect(() => {
    // An accepted edit settles its thread, so the thread is resolved too.
    onCommentEditDecided(async ({ threadId, commentId }, status) => {
      if (!threadId || !commentId) return;
      const recorded = await act({ action: "decideEdit", threadId, commentId, status });
      if (recorded && status === "accepted") await act({ action: "resolve", threadId });
    });
    return () => onCommentEditDecided(null);
  }, [act]);

  const suggestionFor = useCallback((thread: CommentThread, comment: ThreadComment) => {
    if (!editor || !comment.edit) return null;
    return suggestionForEdit(editor, comment.edit, { threadId: thread.id, commentId: comment.id, source: comment.author,
      explanation: explanationOf(comment.body), near: anchorRange(editor, thread.id) });
  }, [editor]);

  // Each proposed edit is placed once per session; one the text has since moved away from stays in its comment.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const shown = new Set(listAISuggestions(editor.state).map(({ commentId }) => commentId));
    const add: AISuggestion[] = [];
    for (const thread of threads) {
      for (const comment of thread.comments) {
        if (comment.edit?.status !== "proposed" || thread.resolved || shown.has(comment.id) || placed.current.has(comment.id)) continue;
        placed.current.add(comment.id);
        const suggestion = suggestionFor(thread, comment);
        if (suggestion) add.push(suggestion);
      }
    }
    addAISuggestions(editor, add);
  }, [editor, threads, suggestionFor]);

  const find = useCallback((comment: ThreadComment) =>
    editor ? listAISuggestions(editor.state).find(({ commentId }) => commentId === comment.id) : undefined, [editor]);

  const acceptEdit = useCallback((thread: CommentThread, comment: ThreadComment) => {
    if (!editor) return;
    const suggestion = find(comment) ?? suggestionFor(thread, comment);
    if (!suggestion || !acceptAISuggestion(editor, suggestion)) {
      onNotice("The text this edit changes is no longer there. Copy the suggested text from the comment instead.");
    }
  }, [editor, find, suggestionFor, onNotice]);

  const ignoreEdit = useCallback((thread: CommentThread, comment: ThreadComment) => {
    const suggestion = find(comment);
    if (editor && suggestion) ignoreAISuggestion(editor, suggestion);
    else void act({ action: "decideEdit", threadId: thread.id, commentId: comment.id, status: "ignored" });
  }, [editor, find, act]);

  const showEdit = useCallback((comment: ThreadComment) => {
    const suggestion = find(comment);
    if (!editor || !suggestion) return false;
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, suggestion.from, suggestion.to)).scrollIntoView());
    editor.view.focus();
    return true;
  }, [editor, find]);

  return { acceptEdit, ignoreEdit, showEdit };
}
