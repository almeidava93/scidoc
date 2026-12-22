import { storage } from "../storage.ts";
import type { Editor } from "@tiptap/core";
import { Fragment, type Mark, type MarkType, type Node as DocumentNode, Slice } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Doc } from "yjs";
import type { CommentAction, CommentThread, CommentsFile } from "../../../shared/comments.ts";
import { liveDraft } from "../../../shared/live-draft.ts";
import { CommentAnchor } from "../../../shared/manuscript.ts";

type AnchorState = { open: Set<string>; active: string | null; decorations: DecorationSet };
type AnchorMeta = { open?: Set<string>; active?: string | null };
type CommentStorage = { onActivate: ((threadId: string | null) => void) | null; onAdd: (() => void) | null };

declare module "@tiptap/core" {
  interface Storage { comment: CommentStorage }
}

export const commentKey = new PluginKey<AnchorState>("commentAnchors");
export const liveCommentsSignal = "commentsRevision";
const authorKey = "scidoc-comment-author";

export function newCommentId() {
  return crypto.randomUUID().replaceAll("-", "");
}

export function savedAuthor() {
  return storage.getItem(authorKey) ?? "";
}

const authorListeners = new Set<() => void>();

export function rememberAuthor(name: string) {
  storage.setItem(authorKey, name.trim());
  for (const listener of authorListeners) listener();
}

/** The name comments are signed with, shared by every comment box, so it is asked for once. */
export function useSavedAuthor() {
  return useSyncExternalStore((listener) => {
    authorListeners.add(listener);
    return () => authorListeners.delete(listener);
  }, savedAuthor);
}

export function samePositions(a: Map<string, number> | null, b: Map<string, number> | null) {
  return a === b || (a !== null && b !== null && a.size === b.size && [...a].every(([id, pos]) => b.get(id) === pos));
}

/** The first position of each thread's anchor, in document order. */
export function anchorPositions(doc: DocumentNode) {
  const positions = new Map<string, number>();
  doc.descendants((node, pos) => {
    for (const mark of node.marks) {
      if (mark.type.name !== "comment") continue;
      const id = String(mark.attrs.threadId);
      if (!positions.has(id)) positions.set(id, pos);
    }
  });
  return positions;
}

function decorate(doc: DocumentNode, open: Set<string>, active: string | null) {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    const ids = node.marks.filter((mark) => mark.type.name === "comment").map((mark) => String(mark.attrs.threadId))
      .filter((id) => open.has(id));
    if (!ids.length) return;
    decorations.push(Decoration.inline(pos, pos + node.nodeSize, {
      class: `comment-anchor${ids.includes(active ?? "") ? " active" : ""}${ids.length > 1 ? " overlapping" : ""}`,
    }));
  });
  return DecorationSet.create(doc, decorations);
}

function stripComments(fragment: Fragment, type: MarkType): Fragment {
  const children: DocumentNode[] = [];
  fragment.forEach((child) => {
    const content = stripComments(child.content, type);
    const marks = child.marks.filter((mark: Mark) => mark.type !== type);
    children.push(child.isText ? child.mark(marks) : child.copy(content).mark(marks));
  });
  return Fragment.fromArray(children);
}

/**
 * The comment anchor mark with highlighting for open threads. Moving the cursor into highlighted text
 * selects its thread, and pasted text never carries another thread's anchor.
 */
export const CommentAnchorMark = CommentAnchor.extend<object, CommentStorage>({
  addStorage: () => ({ onActivate: null, onAdd: null }),
  addKeyboardShortcuts() {
    return { "Mod-Alt-m": () => {
      const { onAdd } = this.editor.storage.comment;
      onAdd?.();
      return Boolean(onAdd);
    } };
  },
  addProseMirrorPlugins() {
    // Read handlers from the editor's storage on each event; the app sets them after the editor exists.
    const editor = this.editor;
    const type = this.type;
    return [new Plugin<AnchorState>({
      key: commentKey,
      state: {
        init: (_, state) => ({ open: new Set(), active: null, decorations: DecorationSet.create(state.doc, []) }),
        apply(transaction, previous) {
          const meta = transaction.getMeta(commentKey) as AnchorMeta | undefined;
          if (!meta && !transaction.docChanged) return previous;
          const open = meta?.open ?? previous.open;
          const active = meta && "active" in meta ? meta.active ?? null : previous.active;
          return { open, active, decorations: decorate(transaction.doc, open, active) };
        },
      },
      // The thread whose text holds the cursor becomes the highlighted one, as in Google Docs.
      // Only a change of that thread is reported, so clicking a card or a remote edit does not override it.
      view() {
        let current: string | null = null;
        return { update(view) {
          const { $from } = view.state.selection;
          const open = commentKey.getState(view.state)?.open;
          const marks = [...($from.nodeAfter?.marks ?? []), ...($from.nodeBefore?.marks ?? [])];
          const thread = marks.find((mark) => mark.type === type && open?.has(String(mark.attrs.threadId)));
          const next = thread ? String(thread.attrs.threadId) : null;
          if (next === current) return;
          current = next;
          editor.storage.comment.onActivate?.(next);
        } };
      },
      props: {
        decorations: (state) => commentKey.getState(state)?.decorations,
        transformPasted: (slice) => new Slice(stripComments(slice.content, type), slice.openStart, slice.openEnd),
      },
    })];
  },
});

export function setAnchorState(editor: Editor, meta: AnchorMeta) {
  if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(commentKey, meta).setMeta("addToHistory", false));
}

/** Marks the selected text for a new thread and returns its ID and quoted text, or null without a selection. */
export function anchorSelection(editor: Editor) {
  const { from, to, empty } = editor.state.selection;
  const type = editor.schema.marks.comment;
  if (empty || !type) return null;
  const quote = editor.state.doc.textBetween(from, to, " ", " ").trim();
  if (!quote) return null;
  const threadId = newCommentId();
  editor.view.dispatch(editor.state.tr.addMark(from, to, type.create({ threadId })));
  return { threadId, quote: quote.length > 500 ? `${quote.slice(0, 497)}…` : quote };
}

/** Removes a thread's anchor from the text, for a deleted thread or an abandoned new comment. */
export function removeAnchor(editor: Editor, threadId: string) {
  const type = editor.schema.marks.comment;
  if (!type || editor.isDestroyed) return;
  const transaction = editor.state.tr;
  editor.state.doc.descendants((node, pos) => {
    const mark = node.marks.find((entry) => entry.type === type && entry.attrs.threadId === threadId);
    if (mark) transaction.removeMark(pos, pos + node.nodeSize, mark);
  });
  if (transaction.docChanged) editor.view.dispatch(transaction);
}

async function readComments(response: Response): Promise<CommentsFile> {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? "Restart SciDoc to enable comments.");
  return payload;
}

/** Loads comment threads and applies actions. Live drafts tell other editors to reload after each change. */
export function useComments(document?: Doc) {
  const [threads, setThreads] = useState<CommentThread[]>([]);
  const [error, setError] = useState("");
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const file = await readComments(await fetch("/api/comments", { cache: "no-store" }));
      if (request === latest.current) { setThreads(file.threads); setError(""); }
    } catch (reason) {
      if (request === latest.current) setError(reason instanceof Error ? reason.message : "Could not load comments.");
    }
  }, []);

  const act = useCallback(async (action: CommentAction) => {
    latest.current++;
    try {
      const file = await readComments(await fetch("/api/comments", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action),
      }));
      setThreads(file.threads);
      setError("");
      if (document) liveDraft(document).settings.set(liveCommentsSignal, newCommentId());
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the comment.");
      void load();
      return false;
    }
  }, [document, load]);

  useEffect(() => {
    void load();
    const refresh = () => { if (window.document.visibilityState === "visible") void load(); };
    window.addEventListener("focus", refresh);
    window.document.addEventListener("visibilitychange", refresh);
    const settings = document ? liveDraft(document).settings : null;
    const observe = (event: { keysChanged: Set<string> }) => { if (event.keysChanged.has(liveCommentsSignal)) void load(); };
    settings?.observe(observe);
    return () => {
      window.removeEventListener("focus", refresh);
      window.document.removeEventListener("visibilitychange", refresh);
      settings?.unobserve(observe);
    };
  }, [document, load]);

  return { threads, error, act, reload: load };
}
