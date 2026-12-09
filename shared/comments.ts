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

const comment = z.strictObject({ id: commentId, author, body, createdAt: timestamp, editedAt: timestamp.optional() });
const thread = z.strictObject({
  id: commentThreadId,
  /** The commented text when the thread started, shown if the text is later deleted. */
  quote: z.string().max(500),
  createdAt: timestamp,
  resolved: z.boolean(),
  comments: z.array(comment).min(1),
});
export const commentsFile = z.strictObject({ version: z.literal(1), threads: z.array(thread) });

export type CommentThread = z.infer<typeof thread>;
export type ThreadComment = z.infer<typeof comment>;
export type CommentsFile = z.infer<typeof commentsFile>;

export const commentAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), threadId: commentThreadId, commentId, quote: z.string().max(500), author, body }),
  z.strictObject({ action: z.literal("reply"), threadId: commentThreadId, commentId, author, body }),
  z.strictObject({ action: z.literal("edit"), threadId: commentThreadId, commentId, body }),
  z.strictObject({ action: z.literal("resolve"), threadId: commentThreadId }),
  z.strictObject({ action: z.literal("reopen"), threadId: commentThreadId }),
  z.strictObject({ action: z.literal("deleteComment"), threadId: commentThreadId, commentId }),
  z.strictObject({ action: z.literal("deleteThread"), threadId: commentThreadId }),
]);
export type CommentAction = z.infer<typeof commentAction>;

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
    threads.push({ id: action.threadId, quote: action.quote, createdAt: now, resolved: false,
      comments: [{ id: action.commentId, author: action.author, body: action.body, createdAt: now }] });
    return { version: 1, threads };
  }
  if (!target) throw new Error("This comment thread was deleted.");
  switch (action.action) {
    case "reply":
      if (target.comments.some(({ id }) => id === action.commentId)) throw new Error("This reply already exists.");
      target.comments.push({ id: action.commentId, author: action.author, body: action.body, createdAt: now });
      target.resolved = false;
      break;
    case "edit": {
      const entry = target.comments.find(({ id }) => id === action.commentId);
      if (!entry) throw new Error("This comment was deleted.");
      entry.body = action.body;
      entry.editedAt = now;
      break;
    }
    case "resolve": target.resolved = true; break;
    case "reopen": target.resolved = false; break;
    case "deleteComment":
      target.comments = target.comments.filter(({ id }) => id !== action.commentId);
      if (!target.comments.length) threads.splice(index, 1);
      break;
    case "deleteThread": threads.splice(index, 1); break;
  }
  return { version: 1, threads };
}
