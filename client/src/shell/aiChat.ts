import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { type AgentMessage, maxAgentSteps, type ToolCall, type ToolResult } from "../../../shared/ai-chat.ts";
import type { UsageEntry } from "../../../shared/ai-usage.ts";
import type { CommentAction, CommentThread, EditProposal } from "../../../shared/comments.ts";
import { getTargets } from "../structure.ts";
import {
  AICheckError, type AIConnectionSummary, type AISuggestion, acceptAllAISuggestions, addAISuggestions, defaultAIConnection, describeUsage, ignoreAISuggestion,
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
 * The model works with tools the editor runs on the live document: it reads the text as it is now, proposes
 * edits (shown as AI suggestions linked to the message), comments on passages and replies in open threads. The
 * editor drives the loop, one request per step, up to a limit. Connections that cannot use tools get the plain
 * chat: one answer, with its edits. The conversation lives in this window only: it is never saved, synced to
 * live drafts or exported.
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
  /** For an answer: the tools it called and their results, kept as they were so later turns repeat them exactly. */
  steps?: AgentMessage[];
  /** What it did beyond answering, such as "Commented on “…”". */
  actions?: string[];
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
      `Thread [${thread.id}] on ${quoted(thread.quote)}${passage === null ? " (that text has since been deleted)" : passage !== thread.quote ? `, which now reads ${quoted(passage)}` : ""}:`,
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

/** The conversation as the model is sent it: each question, then the answer's tool steps and its final text. */
function historyOf(messages: ChatMessage[]): AgentMessage[] {
  return messages.flatMap((message): AgentMessage[] => message.role === "user"
    ? [{ role: "user", content: message.sent }]
    : [...message.steps ?? [], { role: "assistant", content: message.sent }]);
}

/** Connections that turned out not to use tools, in this window. */
const plainConnections = new Set<string>();

const clip = (text: string, length = 80) => text.length > length ? `${text.slice(0, length - 1)}…` : text;
const field = (input: Record<string, unknown>, name: string) => typeof input[name] === "string" ? (input[name] as string) : "";

/** Where a quote is in the text as it is now: the first place it appears. */
function findQuote(editor: Editor, quote: string) {
  const wanted = quote.trim();
  if (!wanted) return null;
  for (const segment of readableSegments(editor)) {
    const start = segment.text.indexOf(wanted);
    if (start < 0) continue;
    const from = segment.offsets[start];
    const to = segment.offsets[start + wanted.length - 1] + 1;
    if (from >= 0 && to > from) return { from, to };
  }
  return null;
}

/** Runs the model's tool calls on the live document, and says what each did, for the model. */
function toolRunner(editor: Editor, options: {
  act: Act; now: ReturnType<typeof current>; threads: CommentThread[]; connection: AIConnectionSummary;
  source: () => string; model: () => string;
  place: (edit: EditProposal & { reason: string }) => number | "missing" | "overlaps";
  did: (action: string) => void;
}) {
  let missed = 0;
  const author = () => ({ name: options.connection.name, model: options.model() });
  async function run(call: ToolCall): Promise<string> {
    const input = call.input;
    if (editor.isDestroyed) return "The editor was closed.";
    switch (call.name) {
      case "read_text": {
        const wanted = field(input, "section").replace(/^#+\s*/u, "").replace(/^[A-Z]?\d+(?:\.\d+)*\.?\s+/u, "").trim().toLowerCase();
        const segments = readableSegments(editor);
        let range = { from: 0, to: editor.state.doc.content.size, what: "the manuscript" };
        if (wanted) {
          const heading = getTargets(editor).find(({ kind, title }) => kind === "heading" && title.trim().toLowerCase() === wanted)
            ?? getTargets(editor).find(({ kind, title }) => kind === "heading" && title.trim().toLowerCase().includes(wanted));
          if (!heading) return `There is no section called “${field(input, "section")}”. The outline:\n${options.now.outline}`;
          const section = sectionAround(editor, heading.pos + 1);
          range = { ...section, what: `the section ${section.what}` };
        }
        const lines = segments.filter((segment) => segment.to > range.from && segment.from < range.to)
          .map(({ text }) => text.trim()).filter(Boolean);
        options.did(wanted ? `Read ${range.what.replace(/^the section /u, "")}` : "Read the manuscript");
        return clip(`The text of ${range.what} as it is now:\n${lines.join("\n")}`, 200_000);
      }
      case "propose_edit": {
        const original = field(input, "original").trim();
        const replacement = field(input, "replacement").trim();
        if (!original || original === replacement) return "Not placed: give the text to replace and a different replacement.";
        const placed = options.place({ original, replacement, reason: field(input, "reason").trim().slice(0, 500) });
        if (placed === "missing") {
          missed++;
          return "Not placed: that text is not in the manuscript as it is now. Read the text and quote it exactly.";
        }
        if (placed === "overlaps") {
          missed++;
          return "Not placed: it overlaps another edit you proposed in this answer. Combine them into one.";
        }
        options.did(`Suggested edit ${placed}`);
        return `Placed as suggested edit ${placed}, for the author to accept or ignore.`;
      }
      case "add_comment": {
        const quote = field(input, "quote");
        const body = field(input, "comment").trim();
        const range = findQuote(editor, quote);
        if (!body) return "Not added: the comment is empty.";
        if (!range) return "Not added: that passage is not in the manuscript as it is now. Read the text and quote it exactly.";
        const threadId = newCommentId();
        const type = editor.schema.marks.comment;
        editor.view.dispatch(editor.state.tr.addMark(range.from, range.to, type.create({ threadId })).setMeta("addToHistory", false));
        const created = await options.act({ action: "create", threadId, commentId: newCommentId(), quote: clip(quote.trim(), 500),
          author: aiAuthorName(author()), body: body.slice(0, 5000),
          ai: { connectionId: options.connection.id, model: options.model(), autoReply: true, context: "section" } });
        if (!created) {
          if (!editor.isDestroyed) {
            const removal = editor.state.tr;
            editor.state.doc.descendants((node, pos) => {
              const mark = node.marks.find((entry) => entry.type === type && entry.attrs.threadId === threadId);
              if (mark) removal.removeMark(pos, pos + node.nodeSize, mark);
            });
            editor.view.dispatch(removal.setMeta("addToHistory", false));
          }
          return "Not added: the comment could not be saved.";
        }
        options.did(`Commented on “${clip(quote.trim(), 60)}”`);
        return `Added the comment, in a new thread [${threadId}].`;
      }
      case "reply_to_comment": {
        const thread = options.threads.find(({ id: threadId }) => threadId === field(input, "thread").replace(/^\[|\]$/gu, ""));
        const body = field(input, "reply").trim();
        if (!thread || thread.resolved) return "Not posted: there is no open thread with that id.";
        if (!body) return "Not posted: the reply is empty.";
        const created = await options.act({ action: "reply", threadId: thread.id, commentId: newCommentId(), author: aiAuthorName(author()),
          body: body.slice(0, 5000), ai: { connectionId: options.connection.id, model: options.model() } });
        if (!created) return "Not posted: the reply could not be saved.";
        options.did(`Replied in the thread on “${clip(thread.quote, 60)}”`);
        return "Posted the reply.";
      }
      default:
        return `There is no tool called ${call.name}.`;
    }
  }
  return { run, place: options.place, missed: () => missed };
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
  /** What the model is doing now, such as "Read “Methods”". */
  const [activity, setActivity] = useState<string | null>(null);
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
    const before = JSON.stringify(historyOf(messages)).length;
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
    setActivity(null);
    // What this turn did, kept to undo its suggestions if it fails or is stopped.
    const placed: AISuggestion[] = [];
    const edits: ChatEdit[] = [];
    const actions: string[] = [];
    const usages: UsageEntry[] = [];
    let dropped = 0;
    try {
      const connection = await defaultAIConnection(abort.signal);
      setBusy(connection.name);
      let source = `${connection.name}, ${connection.model}`;
      let model = connection.model;
      const tools = toolRunner(editor, { act, now, threads, connection, source: () => source, model: () => model,
        place: (edit) => {
          const editId = id("e");
          const suggestion = editor.isDestroyed ? null : suggestionForEdit(editor, edit, {
            chatEditId: editId, category: "chat", source, explanation: edit.reason || "Suggested in the chat.", near: now.near,
          });
          if (!suggestion) return "missing";
          if (placed.some((other) => suggestion.from < other.to && other.from < suggestion.to)) return "overlaps";
          placed.push(suggestion);
          addAISuggestions(editor, [suggestion]);
          edits.push({ ...edit, id: editId, status: "proposed", reported: "proposed" });
          return edits.length;
        },
        did: (action) => { actions.push(action); setActivity(action); } });

      const history = historyOf(conversation);
      const steps: AgentMessage[] = [];
      let reply = "";
      let sent = "";
      for (let step = 0; ; step++) {
        const response = await fetch("/api/ai/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ connectionId: connection.id, language, messages: [...history, ...steps],
            final: step >= maxAgentSteps - 1, plain: plainConnections.has(connection.id) }),
          signal: abort.signal,
        });
        const result = await response.json().catch(() => ({})) as {
          error?: string; needsConnection?: boolean; usage?: UsageEntry;
          mode?: "tools" | "plain"; text?: string; toolCalls?: ToolCall[];
          reply?: string; dropped?: number; edits?: (EditProposal & { reason: string })[]; fallback?: string;
        };
        if (result.usage) usages.push(result.usage);
        if (!response.ok || !result.mode) throw new AICheckError(result.error ?? `The AI chat failed (${response.status}).`, result.needsConnection);
        model = result.usage?.model || model;
        source = `${connection.name}, ${model}`;
        if (result.mode === "plain") {
          // The connection cannot use tools: the answer brings its edits with it.
          plainConnections.add(connection.id);
          if (result.fallback) onNotice(`${result.fallback} It answered without reading, commenting or replying, and will for the rest of this session.`);
          for (const edit of result.edits ?? []) if (typeof tools.place(edit) !== "number") dropped++;
          dropped += result.dropped ?? 0;
          reply = result.reply ?? "";
          sent = sentAnswer(reply, edits, dropped);
          break;
        }
        const calls = result.toolCalls ?? [];
        if (!calls.length) {
          reply = result.text ?? "";
          sent = reply;
          break;
        }
        steps.push({ role: "assistant", content: result.text ?? "", toolCalls: calls });
        const results: ToolResult[] = [];
        for (const call of calls) {
          if (abort.signal.aborted) throw new DOMException("Stopped", "AbortError");
          results.push({ id: call.id, name: call.name, content: await tools.run(call) });
        }
        steps.push({ role: "tool", results });
      }
      dropped += tools.missed();
      // The model now knows the text as sent, and what it was told about earlier edits.
      seen.current = next.seen;
      setMessages([...conversation.map((message) => message.edits
        ? { ...message, edits: message.edits.map((edit) => ({ ...edit, reported: edit.status })) } : message), {
        id: id("m"), role: "assistant", content: reply, sent, steps, edits, dropped, actions, source,
        usage: usages.length ? describeUsage(usageSummary(usages)) : undefined,
        connection: { id: connection.id, model, name: connection.name },
      }]);
      return true;
    } catch (failure) {
      // The question goes back to the box, to send again; the model has seen nothing new. Its suggestions go too;
      // comments and replies it already posted stay, and the notice says so.
      if (!editor.isDestroyed && placed.length) {
        const ids = new Set(edits.map(({ id: editId }) => editId));
        removeAISuggestions(editor, ({ chatEditId }) => Boolean(chatEditId && ids.has(chatEditId)));
      }
      setMessages(messages);
      const posted = actions.filter((action) => /^(Commented|Replied)/u.test(action)).length;
      const kept = posted ? ` The ${posted === 1 ? "comment or reply it posted stays" : `${posted} comments and replies it posted stay`}.` : "";
      if (abort.signal.aborted) {
        onNotice(`AI chat stopped.${kept}`);
      } else {
        setError(`${failure instanceof Error ? failure.message : "The AI chat failed."}${kept}`);
        if (failure instanceof AICheckError && failure.needsConnection) onNeedsConnection();
      }
      return false;
    } finally {
      controller.current = null;
      setBusy(null);
      setActivity(null);
    }
  }, [editor, messages, scope, threads, title, abstract, language, act, onNotice, onNeedsConnection]);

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

  return { messages, scope, setScope, busy, activity, error, estimate, send, stop, clear, waiting, acceptAll, ignoreAll, addAsComment };
}

export type AIChat = ReturnType<typeof useAIChat>;
