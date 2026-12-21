import { z } from "zod";
import { commentThreadId } from "./manuscript.ts";

/**
 * Comment threads, stored beside the manuscript in comments.json. The text a thread is about is
 * marked in the manuscript with a `comment` mark carrying the thread ID; exports never include either.
 */
const commentId = commentThreadId;
const author = z.string().trim().min(1).max(80);
const body = z.string().trim().min(1).max(5000);
const timestamp = z.iso.datetime();

/** The AI connection and model that wrote a comment. */
const aiAuthor = z.strictObject({ connectionId: z.string().min(1).max(40), model: z.string().min(1).max(200) });
/**
 * A thread an AI review started. With `autoReply`, replying asks the same connection to answer; the
 * answer sees the commented text as it is now and its section, or the whole manuscript.
 */
const aiThread = aiAuthor.extend({ autoReply: z.boolean(), context: z.enum(["section", "manuscript"]) });

/**
 * A change an AI comment proposes: replace `original`, the text as the AI read it (citations as their labels,
 * such as (Silva, 2021)), with `replacement`. The editor shows it as an AI suggestion linked to the comment;
 * accepting or ignoring it there or in the comment is recorded here.
 */
const proposal = z.strictObject({ original: z.string().min(1).max(5000), replacement: z.string().max(5000) });
const proposedEdit = proposal.extend({ status: z.enum(["proposed", "accepted", "ignored"]) });

const comment = z.strictObject({
  id: commentId, author, body, createdAt: timestamp, editedAt: timestamp.optional(), ai: aiAuthor.optional(), edit: proposedEdit.optional(),
});
const thread = z.strictObject({
  id: commentThreadId,
  /** The commented text when the thread started, shown if the text is later deleted. */
  quote: z.string().max(500),
  createdAt: timestamp,
  resolved: z.boolean(),
  /** When the thread was last resolved, so the resolved list can show the latest first. Older files lack it. */
  resolvedAt: timestamp.optional(),
  comments: z.array(comment).min(1),
  ai: aiThread.optional(),
});
export const commentsFile = z.strictObject({ version: z.literal(1), threads: z.array(thread) });

export type CommentThread = z.infer<typeof thread>;
export type AIAuthor = z.infer<typeof aiAuthor>;
export type AIThread = z.infer<typeof aiThread>;
export type ThreadComment = z.infer<typeof comment>;
export type ProposedEdit = z.infer<typeof proposedEdit>;
export type EditProposal = z.infer<typeof proposal>;
export type CommentsFile = z.infer<typeof commentsFile>;

/** Posted comments are kept as written: a thread can be resolved or deleted, but not its single comments. */
export const commentAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), threadId: commentThreadId, commentId, quote: z.string().max(500), author, body, ai: aiThread.optional(), edit: proposal.optional() }),
  z.strictObject({ action: z.literal("reply"), threadId: commentThreadId, commentId, author, body, ai: aiAuthor.optional(), edit: proposal.optional() }),
  z.strictObject({ action: z.literal("decideEdit"), threadId: commentThreadId, commentId, status: z.enum(["accepted", "ignored"]) }),
  z.strictObject({ action: z.literal("setAI"), threadId: commentThreadId, autoReply: z.boolean().optional(), context: z.enum(["section", "manuscript"]).optional() }),
  z.strictObject({ action: z.literal("resolve"), threadId: commentThreadId }),
  z.strictObject({ action: z.literal("reopen"), threadId: commentThreadId }),
  z.strictObject({ action: z.literal("deleteThread"), threadId: commentThreadId }),
]);
export type CommentAction = z.infer<typeof commentAction>;

/**
 * Resolved threads with the most recently resolved first, so one resolved by accident is at the top.
 * Threads resolved before SciDoc recorded the time follow, latest activity first.
 */
export function byLatestResolved(a: CommentThread, b: CommentThread) {
  const latest = (thread: CommentThread) => thread.comments.at(-1)?.createdAt ?? thread.createdAt;
  if (Boolean(a.resolvedAt) !== Boolean(b.resolvedAt)) return a.resolvedAt ? -1 : 1;
  return (b.resolvedAt ?? latest(b)).localeCompare(a.resolvedAt ?? latest(a));
}

export function emptyComments(): CommentsFile {
  return { version: 1, threads: [] };
}

/** Applies one action. Actions merge cleanly, so two windows commenting at once never overwrite each other. */
export function applyCommentAction(file: CommentsFile, action: CommentAction, now = new Date().toISOString()): CommentsFile {
  const threads = file.threads.map((entry) => ({ ...entry, comments: [...entry.comments] }));
  const index = threads.findIndex(({ id }) => id === action.threadId);
  const target = threads[index];
  if (action.action === "create") {
    if (target) throw new Error("This comment thread already exists.");
    const ai = action.ai && { connectionId: action.ai.connectionId, model: action.ai.model };
    threads.push({ id: action.threadId, quote: action.quote, createdAt: now, resolved: false,
      comments: [{ id: action.commentId, author: action.author, body: action.body, createdAt: now, ...(ai && { ai }),
        ...(action.edit && { edit: { ...action.edit, status: "proposed" as const } }) }],
      ...(action.ai && { ai: action.ai }) });
    return { version: 1, threads };
  }
  if (!target) throw new Error("This comment thread was deleted.");
  switch (action.action) {
    case "reply":
      if (target.comments.some(({ id }) => id === action.commentId)) throw new Error("This reply already exists.");
      target.comments.push({ id: action.commentId, author: action.author, body: action.body, createdAt: now, ...(action.ai && { ai: action.ai }),
        ...(action.edit && { edit: { ...action.edit, status: "proposed" as const } }) });
      target.resolved = false;
      delete target.resolvedAt;
      break;
    case "setAI":
      if (!target.ai) throw new Error("Only threads an AI review started have AI settings.");
      target.ai = { ...target.ai, ...(action.autoReply !== undefined && { autoReply: action.autoReply }), ...(action.context && { context: action.context }) };
      break;
    case "decideEdit": {
      const entry = target.comments.find(({ id }) => id === action.commentId);
      if (!entry?.edit) throw new Error("This comment proposes no edit.");
      entry.edit = { ...entry.edit, status: action.status };
      break;
    }
    case "resolve": target.resolved = true; target.resolvedAt = now; break;
    case "reopen": target.resolved = false; delete target.resolvedAt; break;
    case "deleteThread": threads.splice(index, 1); break;
  }
  return { version: 1, threads };
}

/** "@ai" in a comment: the author asking the AI to answer in the thread. It starts a word, so "kai@aim" isn't one. */
export const aiMention = /(^|[\s([{"“'])(@ai)\b/giu;
export const mentionsAI = (body: string) => new RegExp(aiMention.source, "iu").test(body);
