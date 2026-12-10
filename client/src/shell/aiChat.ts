import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { UsageEntry } from "../../../shared/ai-usage.ts";
import type { CommentAction, CommentThread, EditProposal } from "../../../shared/comments.ts";
import { getTargets } from "../structure.ts";
import {
  AICheckError, type AISuggestion, acceptAllAISuggestions, addAISuggestions, defaultAIConnection, describeUsage, ignoreAISuggestion,
  listAISuggestions, onAISuggestionDecided, removeAISuggestions, sectionAround, usageSummary,
} from "./aiCheck.ts";
import { aiAuthorName, anchorRange, readableSegments, readableText, suggestionForEdit } from "./aiReview.ts";
import { newCommentId } from "./comments.ts";

/**
 * Chat with AI: a conversation about the manuscript in a side panel. The first message sends the manuscript, or
 * the section around the cursor, with an id on each paragraph, the title, abstract and open comment threads.
 * Later messages send only what changed since the last reply, and what the author did with the model's edits;
 * earlier messages are sent again exactly as they were, so the provider can reuse its cache. Everything is sent
 * again when the scope or section changes, or once the changes add up to a quarter of the text.
 *
 * Answers may propose edits, shown as AI suggestions linked to the message. The conversation lives in this
 * window only: it is never saved, synced to live drafts or exported.
 */

export type ChatScope = "manuscript" | "section";
export type ChatEditStatus = "proposed" | "accepted" | "ignored";
export type ChatEdit = EditProposal & { id: string; reason: string; status: ChatEditStatus; reported: ChatEditStatus };
export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  /** What the chat shows. */
  content: string;
  /** What the model was sent, kept as it was so later turns repeat it exactly. */
  sent: string;
  /** Whether a user message carried the whole text, or only changes. */
  full?: boolean;
  edits?: ChatEdit[];
  /** Edits the model proposed that were left out: their text was not found, or they repeated or overlapped another. */
  dropped?: number;
  /** For an answer: who wrote it, and what it used. */
  source?: string;
  usage?: string;
  connection?: { id: string; model: string; name: string };
};

/** What the model has seen: the text as of the last message, by paragraph id, and the rest of the context. */
type Seen = {
  scope: ChatScope;
  /** The section the text came from, by its heading's id: positions move as the text changes. */
  section: string | null;
  paragraphs: { id: string; text: string }[];
  title: string;
  abstract: string;
  outline: string;
  threads: string;
  /** Characters of the text when it was last sent whole, and of the changes sent since. */
  size: number;
  changed: number;
  nextId: number;
};

/** Most text a message sends; the server takes 450,000 characters a message. */
const textLimit = 420_000;
/** Once changes add up to this share of the text, the whole text goes again. */
const resendShare = 0.25;
/** Instructions and an answer, beyond the text, for the estimate. */
const promptTokens = 900;
export const chatAnswerTokens = 1500;
/** Past this, a message is slow and costly, and may not fit the model: suggest the section or a new chat. */
export const longContextTokens = 150_000;

let nextId = 1;
const id = (prefix: string) => `${prefix}${Date.now().toString(36)}${(nextId++).toString(36)}`;
const quoted = (text: string) => `“${text}”`;

/** The text and context a message would describe, as they are now. */
function current(editor: Editor, scope: ChatScope, threads: CommentThread[]) {
  const { doc, selection } = editor.state;
  const segments = readableSegments(editor);
  const range = scope === "manuscript" ? { from: 0, to: doc.content.size, what: "the manuscript" } : sectionAround(editor, selection.from);
  let size = 0;
  const paragraphs: string[] = [];
  for (const segment of segments) {
    if (segment.to <= range.from || segment.from >= range.to) continue;
    const text = segment.text.trim();
    if (!text || size + text.length > textLimit) continue;
    size += text.length;
    paragraphs.push(text);
  }
  const outline = getTargets(editor).filter(({ kind }) => kind === "heading").map(({ number, title }) => `- ${`${number} ${title}`.trim()}`).join("\n");
  const open = threads.flatMap((thread) => {
    if (thread.resolved) return [];
    const anchor = anchorRange(editor, thread.id);
    // A section's chat sees the threads in it; the whole manuscript's also those whose text was deleted.
    if (anchor ? anchor.to <= range.from || anchor.from >= range.to : scope === "section") return [];
    const passage = anchor ? readableText(segments, anchor.from, anchor.to).slice(0, 5000) : null;
    return [[
      `Thread on ${quoted(thread.quote)}${passage === null ? " (that text has since been deleted)" : passage !== thread.quote ? `, which now reads ${quoted(passage)}` : ""}:`,
      ...thread.comments.slice(-50).map(({ author, body, ai }) => `- ${ai ? `${author} (an AI reviewer)` : author}: ${body}`),
    ].join("\n")];
  });
  const selected = selection.empty ? null : readableText(segments, selection.from, selection.to).slice(0, 20_000) || null;
  return {
    paragraphs, outline, threads: open.length ? open.join("\n\n") : "There are no open comment threads.",
    selection: selected, near: selection.empty ? null : { from: selection.from, to: selection.to },
    // Headings keep their id when retitled, so a new title does not start the section over.
    section: scope === "section" ? String(doc.nodeAt(range.from)?.attrs.id ?? "") || range.what : null, what: scope === "section" ? `the section ${range.what}` : "the manuscript",
  };
}

/** Matches the paragraphs the model saw with those there now: unchanged ones keep their ids. */
function diffParagraphs(before: string[], after: string[]) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  const a = before.slice(start, before.length - end);
  const b = after.slice(start, after.length - end);
  // Matched index in `before` for each paragraph in `after`, or -1 when it is new or changed.
  const match = new Array<number>(after.length).fill(-1);
  for (let index = 0; index < start; index++) match[index] = index;
  for (let index = 0; index < end; index++) match[after.length - 1 - index] = before.length - 1 - index;
  if (a.length * b.length <= 4_000_000) {
    const width = b.length + 1;
    const lengths = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        lengths[i * width + j] = a[i] === b[j] ? lengths[(i + 1) * width + j + 1] + 1
          : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
      }
    }
    for (let i = 0, j = 0; i < a.length && j < b.length;) {
      if (a[i] === b[j]) { match[start + j] = start + i; i++; j++; }
      else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) i++;
      else j++;
    }
  }
  return match;
}

/**
 * What the next message starts with: the whole text, or the changes since the model last saw it. Returns what
 * the model will have seen once the message goes, to keep only if it does.
 */
function contextFor(editor: Editor, scope: ChatScope, threads: CommentThread[], metadata: { title: string; abstract: string },
  seen: Seen | null, answers: ChatMessage[]) {
  const now = current(editor, scope, threads);
  const outcomes = editOutcomes(answers);
  const whole = (): { block: string; seen: Seen; full: true } => {
    let counter = 1;
    const paragraphs = now.paragraphs.map((text) => ({ id: `p${counter++}`, text }));
    const block = [
      "<manuscript>",
      `Title: ${metadata.title || "(untitled)"}`,
      ...(metadata.abstract ? [`Abstract: ${metadata.abstract}`] : []),
      ...(scope === "section" && now.outline ? ["Outline of the manuscript:", now.outline] : []),
      `The text of ${now.what}, one paragraph per line:`,
      ...paragraphs.map(({ id: paragraph, text }) => `[${paragraph}] ${text}`),
      "Open comment threads:",
      now.threads,
      ...(outcomes ? ["", outcomes] : []),
      "</manuscript>",
    ].join("\n");
    const size = paragraphs.reduce((total, { text }) => total + text.length, 0);
    return { block, full: true, seen: { scope, section: now.section, paragraphs, title: metadata.title, abstract: metadata.abstract,
      outline: now.outline, threads: now.threads, size, changed: 0, nextId: counter } };
  };
  if (!seen || seen.scope !== scope || seen.section !== now.section) return whole();

  const match = diffParagraphs(seen.paragraphs.map(({ text }) => text), now.paragraphs);
  let counter = seen.nextId;
  const lines: string[] = [];
  const paragraphs: { id: string; text: string }[] = [];
  let changed = 0;
  // Between two unchanged paragraphs, old ones are rewritten in order (keeping their ids), then removed or added.
  let i = 0;
  let j = 0;
  const gap = (oldEnd: number, newEnd: number) => {
    const olds = seen.paragraphs.slice(i, oldEnd);
    const news = now.paragraphs.slice(j, newEnd);
    const pairs = Math.min(olds.length, news.length);
    news.forEach((text, index) => {
      if (index < pairs) {
        lines.push(`- [${olds[index].id}] now reads: ${text}`);
        paragraphs.push({ id: olds[index].id, text });
      } else {
        const after = paragraphs.at(-1);
        const added = { id: `p${counter++}`, text };
        lines.push(`- New [${added.id}] ${after ? `after [${after.id}]` : "at the start"}: ${text}`);
        paragraphs.push(added);
      }
      changed += text.length;
    });
    for (const gone of olds.slice(pairs)) {
      lines.push(`- [${gone.id}] was removed.`);
      changed += gone.text.length;
    }
  };
  match.forEach((old, index) => {
    if (old < 0) return;
    gap(old, index);
    paragraphs.push(seen.paragraphs[old]);
    i = old + 1;
    j = index + 1;
  });
  gap(seen.paragraphs.length, now.paragraphs.length);
  if (metadata.title !== seen.title) lines.push(`- The title now reads: ${metadata.title || "(untitled)"}`);
  if (metadata.abstract !== seen.abstract) lines.push(`- The abstract now reads: ${metadata.abstract || "(empty)"}`);
  if (scope === "section" && now.outline !== seen.outline) lines.push(`- The outline is now:\n${now.outline}`);
  if (now.threads !== seen.threads) lines.push(`- The open comment threads are now:\n${now.threads}`);

  const total = seen.changed + changed;
  if (total > seen.size * resendShare) return whole();
  const block = ["<changes>", ...(lines.length ? ["Since your last reply:", ...lines] : ["Nothing in the text changed since your last reply."]),
    ...(outcomes ? [outcomes] : []), "</changes>"].join("\n");
  return { block, full: false as const, seen: { ...seen, paragraphs, title: metadata.title, abstract: metadata.abstract, outline: now.outline,
    threads: now.threads, changed: total, nextId: counter } };
}

/** What the author did with edits since they were last reported, such as "answer 2, edit 1: accepted". */
function editOutcomes(answers: ChatMessage[]) {
  const lines: string[] = [];
  answers.forEach((answer, index) => {
    answer.edits?.forEach((edit, number) => {
      if (edit.status !== edit.reported) lines.push(`- Your answer ${index + 1}, edit ${number + 1}: ${edit.status}.`);
    });
  });
  return lines.length ? `What the author did with your edits:\n${lines.join("\n")}` : "";
}

/** An answer as the model sees it again in later turns: frozen, so the conversation's start never changes. */
function sentAnswer(reply: string, edits: ChatEdit[], dropped: number) {
  if (!edits.length && !dropped) return reply;
  return [reply, "", ...(edits.length ? ["[Edits proposed in this answer:",
    ...edits.map(({ original, replacement }, index) => `${index + 1}. “${original.slice(0, 300)}” → “${replacement.slice(0, 300)}”`)] : ["["]),
  ...(dropped ? [`(${dropped} more could not be placed: their text was not found in the manuscript.)`] : []), "]"].join("\n").slice(0, 40_000);
}

function question(block: string, content: string, selection: string | null) {
  return `${block}\n\n${content}${selection?.trim() ? `\n\n(The author has selected this text: “${selection.trim()}”.)` : ""}`;
}

export type ChatEstimate = { tokens: number; fresh: number; full: boolean; long: boolean };

type Act = (action: CommentAction) => Promise<boolean>;

export function useAIChat({ editor, threads, title, abstract, language, act, onNotice, onNeedsConnection }: {
  editor: Editor | null; threads: CommentThread[]; title: string; abstract: string; language: string; act: Act;
  onNotice: (message: string) => void; onNeedsConnection: () => void;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [scope, setScope] = useState<ChatScope>("manuscript");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const seen = useRef<Seen | null>(null);

  // Accepting or ignoring a chat edit anywhere, in the text, the suggestions panel or the chat, updates its card.
  useEffect(() => onAISuggestionDecided(({ chatEditId }, status) => {
    if (!chatEditId) return;
    setMessages((list) => list.map((message) => message.edits?.some(({ id: editId }) => editId === chatEditId)
      ? { ...message, edits: message.edits.map((edit) => edit.id === chatEditId ? { ...edit, status } : edit) }
      : message));
  }), []);

  /** What the next message would send: tokens in all, and how many are new since the last turn. */
  const estimate = useCallback((draft: string): ChatEstimate | null => {
    if (!editor) return null;
    const answers = messages.filter(({ role }) => role === "assistant");
    const next = contextFor(editor, scope, threads, { title, abstract }, seen.current, answers);
    const before = messages.reduce((total, message) => total + message.sent.length, 0);
    const fresh = Math.ceil((next.block.length + draft.length) / 4) + promptTokens;
    const tokens = Math.ceil(before / 4) + fresh;
    return { tokens, fresh, full: next.full, long: tokens > longContextTokens };
  }, [editor, messages, scope, threads, title, abstract]);

  const send = useCallback(async (text: string) => {
    const content = text.trim();
    if (!editor || !content || controller.current) return false;
    const abort = new AbortController();
    controller.current = abort;
    setError("");
    const answers = messages.filter(({ role }) => role === "assistant");
    const next = contextFor(editor, scope, threads, { title, abstract }, seen.current, answers);
    const now = current(editor, scope, threads);
    if (!now.paragraphs.length) {
      controller.current = null;
      setError(`There is no text in ${now.what} to discuss.`);
      return false;
    }
    const ask: ChatMessage = { id: id("m"), role: "user", content, sent: question(next.block, content, now.selection), full: next.full };
    const conversation = [...messages, ask];
    setMessages(conversation);
    setBusy("AI");
    try {
      const connection = await defaultAIConnection(abort.signal);
      setBusy(connection.name);
      const response = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: connection.id, language,
          messages: conversation.slice(-99).map((message) => ({ role: message.role, content: message.sent })) }),
        signal: abort.signal,
      });
      const result = await response.json().catch(() => ({})) as {
        error?: string; needsConnection?: boolean; reply?: string; dropped?: number; usage?: UsageEntry;
        edits?: (EditProposal & { reason: string })[];
      };
      if (!response.ok || !result.reply) throw new AICheckError(result.error ?? `The AI chat failed (${response.status}).`, result.needsConnection);
      const model = result.usage?.model || connection.model;
      const source = `${connection.name}, ${model}`;
      // Place each edit in the text as it is now. One whose text is not there, or that overlaps another, is left out.
      const placed: AISuggestion[] = [];
      const edits: ChatEdit[] = [];
      let dropped = result.dropped ?? 0;
      for (const edit of result.edits ?? []) {
        const editId = id("e");
        const suggestion = editor.isDestroyed ? null : suggestionForEdit(editor, edit, {
          chatEditId: editId, category: "chat", source, explanation: edit.reason || "Suggested in the chat.", near: now.near,
        });
        if (!suggestion || placed.some((other) => suggestion.from < other.to && other.from < suggestion.to)) {
          dropped++;
          continue;
        }
        placed.push(suggestion);
        edits.push({ ...edit, id: editId, status: "proposed", reported: "proposed" });
      }
      addAISuggestions(editor, placed);
      // The model now knows the text as sent, and what it was told about earlier edits.
      seen.current = next.seen;
      setMessages([...conversation.map((message) => message.edits
        ? { ...message, edits: message.edits.map((edit) => ({ ...edit, reported: edit.status })) } : message), {
        id: id("m"), role: "assistant", content: result.reply, sent: sentAnswer(result.reply, edits, dropped), edits, dropped, source,
        usage: result.usage ? describeUsage(usageSummary([result.usage])) : undefined,
        connection: { id: connection.id, model, name: connection.name },
      }]);
      return true;
    } catch (failure) {
      // The question goes back to the box, to send again; the model has seen nothing new.
      setMessages(messages);
      if (abort.signal.aborted) {
        onNotice("AI chat stopped.");
      } else {
        setError(failure instanceof Error ? failure.message : "The AI chat failed.");
        if (failure instanceof AICheckError && failure.needsConnection) onNeedsConnection();
      }
      return false;
    } finally {
      controller.current = null;
      setBusy(null);
    }
  }, [editor, messages, scope, threads, title, abstract, language, onNotice, onNeedsConnection]);

  const stop = useCallback(() => controller.current?.abort(), []);

  const clear = useCallback(() => {
    controller.current?.abort();
    if (editor) removeAISuggestions(editor, (suggestion) => Boolean(suggestion.chatEditId));
    seen.current = null;
    setMessages([]);
    setError("");
  }, [editor]);

  /** The message's edits still waiting in the text. */
  const waiting = useCallback((message: ChatMessage) => {
    if (!editor) return [];
    const ids = new Set(message.edits?.map(({ id: editId }) => editId));
    return listAISuggestions(editor.state).filter(({ chatEditId }) => chatEditId && ids.has(chatEditId));
  }, [editor]);

  const acceptAll = useCallback((message: ChatMessage) => {
    if (!editor) return 0;
    const ids = new Set(message.edits?.map(({ id: editId }) => editId));
    return acceptAllAISuggestions(editor, ({ chatEditId }) => Boolean(chatEditId && ids.has(chatEditId)));
  }, [editor]);

  const ignoreAll = useCallback((message: ChatMessage) => {
    if (!editor) return;
    for (const suggestion of waiting(message)) ignoreAISuggestion(editor, suggestion);
  }, [editor, waiting]);

  /** Saves an answer as an AI comment on the selected text, so a note for co-authors outlives the chat. */
  const addAsComment = useCallback(async (message: ChatMessage) => {
    if (!editor || !message.connection) return false;
    const { selection, doc } = editor.state;
    if (selection.empty) {
      onNotice("Select the text the comment is about, then choose Add as comment.");
      return false;
    }
    const threadId = newCommentId();
    const quote = doc.textBetween(selection.from, selection.to, " ", " ").trim().slice(0, 500);
    editor.view.dispatch(editor.state.tr.addMark(selection.from, selection.to, editor.schema.marks.comment.create({ threadId }))
      .setMeta("addToHistory", false));
    const { id: connectionId, model, name } = message.connection;
    const created = await act({ action: "create", threadId, commentId: newCommentId(), quote: quote || "Selected text",
      author: aiAuthorName({ name, model }), body: message.content.slice(0, 5000),
      ai: { connectionId, model, autoReply: true, context: "section" } });
    if (!created && !editor.isDestroyed) {
      const removal = editor.state.tr;
      editor.state.doc.descendants((node, pos) => {
        const mark = node.marks.find((entry) => entry.type.name === "comment" && entry.attrs.threadId === threadId);
        if (mark) removal.removeMark(pos, pos + node.nodeSize, mark);
      });
      editor.view.dispatch(removal.setMeta("addToHistory", false));
    }
    if (created) onNotice("Added the answer as a comment on the selected text.");
    return created;
  }, [editor, act, onNotice]);

  return { messages, scope, setScope, busy, error, estimate, send, stop, clear, waiting, acceptAll, ignoreAll, addAsComment };
}

export type AIChat = ReturnType<typeof useAIChat>;
