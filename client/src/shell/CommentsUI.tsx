import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CommentAction, CommentThread } from "../../../shared/comments.ts";
import { anchorPositions, newCommentId, rememberAuthor, samePositions, savedAuthor } from "./comments.ts";

export type PendingThread = { threadId: string; quote: string };
type Act = (action: CommentAction) => Promise<boolean>;

const when = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** A name field shown until this browser knows who is commenting. */
function useAuthor() {
  const [author, setAuthor] = useState(savedAuthor);
  const [known] = useState(() => Boolean(savedAuthor()));
  return { author, setAuthor, known, remember: () => rememberAuthor(author) };
}

function Composer({ label, placeholder, submitLabel, autoFocus, onSubmit, onCancel }: {
  label: string; placeholder: string; submitLabel: string; autoFocus?: boolean;
  onSubmit: (body: string, author: string) => Promise<boolean>; onCancel?: () => void;
}) {
  const { author, setAuthor, known, remember } = useAuthor();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = body.trim() && author.trim() && !busy;
  const nameField = useRef<HTMLInputElement>(null);
  const bodyField = useRef<HTMLTextAreaElement>(null);

  // Focus before the next keystroke so typing goes into the comment, not the manuscript.
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus once, when the composer opens.
  useLayoutEffect(() => {
    if (autoFocus) (known ? bodyField : nameField).current?.focus({ preventScroll: true });
  }, []);

  async function submit() {
    if (!ready) return;
    setBusy(true);
    remember();
    if (await onSubmit(body.trim(), author.trim())) setBody("");
    setBusy(false);
  }

  return (
    <form className="comment-composer" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      {!known && <label className="comment-author">Your name<input ref={nameField} value={author} maxLength={80} autoComplete="name"
        onChange={(event) => setAuthor(event.target.value)} /></label>}
      <textarea ref={bodyField} aria-label={label} placeholder={placeholder} value={body} rows={2} maxLength={5000}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void submit(); }
          if (event.key === "Escape" && onCancel) { event.preventDefault(); onCancel(); }
        }} />
      <div className="comment-actions">
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
        <button type="submit" className="primary-button" disabled={!ready}>{submitLabel}</button>
      </div>
    </form>
  );
}

export function NewThreadCard({ pending, onCreate, onCancel }: {
  pending: PendingThread; onCreate: (body: string, author: string) => Promise<boolean>; onCancel: () => void;
}) {
  return (
    <section className="comment-card active new-thread" aria-label="New comment">
      <blockquote className="comment-quote">{pending.quote}</blockquote>
      <Composer label="Comment" placeholder="Add a comment…" submitLabel="Comment" autoFocus onSubmit={onCreate} onCancel={onCancel} />
    </section>
  );
}

function CommentEntry({ thread, comment, act }: { thread: CommentThread; comment: CommentThread["comments"][number]; act: Act }) {
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(comment.body);
  return (
    <div className="comment-entry">
      <header>
        <strong>{comment.author}</strong>
        <time dateTime={comment.createdAt}>{when(comment.createdAt)}{comment.editedAt ? " (edited)" : ""}</time>
      </header>
      {editing ? (
        <form onSubmit={async (event) => {
          event.preventDefault();
          if (body.trim() && await act({ action: "edit", threadId: thread.id, commentId: comment.id, body: body.trim() })) setEditing(false);
        }}>
          <textarea aria-label="Edit comment" value={body} rows={2} maxLength={5000} onChange={(event) => setBody(event.target.value)} />
          <div className="comment-actions">
            <button type="button" onClick={() => { setEditing(false); setBody(comment.body); }}>Cancel</button>
            <button type="submit" className="primary-button" disabled={!body.trim()}>Save</button>
          </div>
        </form>
      ) : <p>{comment.body}</p>}
      {!editing && <div className="comment-entry-actions">
        <button type="button" className="link-button" onClick={() => setEditing(true)}>Edit</button>
        <button type="button" className="link-button" aria-label={`Delete comment by ${comment.author}`}
          onClick={() => void act({ action: "deleteComment", threadId: thread.id, commentId: comment.id })}>Delete</button>
      </div>}
    </div>
  );
}

export function ThreadCard({ thread, act, active, orphan, showQuote, onActivate, onDelete, cardRef, style }: {
  thread: CommentThread; act: Act; active: boolean; orphan?: boolean; showQuote?: boolean;
  onActivate: () => void; onDelete: () => void; cardRef?: (element: HTMLElement | null) => void; style?: React.CSSProperties;
}) {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the card's buttons are the keyboard path; clicking anywhere also selects it.
    <section ref={cardRef} style={style} aria-label={`Comment thread on "${thread.quote}"`}
      className={`comment-card${active ? " active" : ""}${thread.resolved ? " resolved" : ""}`} onClick={onActivate}>
      {(showQuote || orphan) && <blockquote className="comment-quote">
        {orphan && <span className="comment-orphan">The commented text was deleted. </span>}{thread.quote}
      </blockquote>}
      <div className="comment-thread-actions">
        {thread.resolved
          ? <button type="button" onClick={(event) => { event.stopPropagation(); void act({ action: "reopen", threadId: thread.id }); }}>Reopen</button>
          : <button type="button" onClick={(event) => { event.stopPropagation(); void act({ action: "resolve", threadId: thread.id }); }}>Resolve</button>}
        <button type="button" className="danger-button" onClick={(event) => { event.stopPropagation(); onDelete(); }}>Delete thread</button>
      </div>
      {thread.comments.map((comment) => <CommentEntry key={comment.id} thread={thread} comment={comment} act={act} />)}
      {(active || showQuote) && <Composer label="Reply" placeholder="Reply…" submitLabel="Reply"
        onSubmit={(body, author) => act({ action: "reply", threadId: thread.id, commentId: newCommentId(), author, body })} />}
    </section>
  );
}

/** Thread cards in the right margin, each beside its text and pushed down when they would overlap. */
export function CommentRail({ editor, canvas, threads, pending, active, act, onActivate, onDelete, newThread }: {
  editor: Editor; canvas: HTMLElement; threads: CommentThread[]; pending: PendingThread | null; active: string | null; act: Act;
  onActivate: (id: string) => void; onDelete: (thread: CommentThread) => void; newThread: ReactNode;
}) {
  const positions = useEditorState({ editor, selector: ({ editor }) => anchorPositions(editor.state.doc),
    equalityFn: samePositions });
  const cards = useRef(new Map<string, HTMLElement>());
  const [layout, setLayout] = useState<{ left: number; tops: Record<string, number>; fits: boolean }>({ left: 0, tops: {}, fits: false });
  const [tick, setTick] = useState(0);
  const shown = threads.filter((thread) => !thread.resolved && positions.has(thread.id));

  useEffect(() => {
    const bump = () => setTick((value) => value + 1);
    const observer = new ResizeObserver(bump);
    const page = canvas.querySelector(".page");
    if (page) observer.observe(page);
    observer.observe(canvas);
    editor.on("update", bump);
    return () => { observer.disconnect(); editor.off("update", bump); };
  }, [editor, canvas]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick re-measures after edits and resizes.
  useLayoutEffect(() => {
    const page = canvas.querySelector(".page");
    if (!page || editor.isDestroyed) return;
    const box = canvas.getBoundingClientRect();
    const left = page.getBoundingClientRect().right - box.left + canvas.scrollLeft + 16;
    const items = [...shown.map(({ id }) => id), ...(pending ? [pending.threadId] : [])]
      .map((id) => {
        const pos = positions.get(id);
        if (pos === undefined) return null;
        const top = editor.view.coordsAtPos(Math.min(pos + 1, editor.state.doc.content.size)).top - box.top + canvas.scrollTop - 4;
        return { id, top };
      })
      .filter((item): item is { id: string; top: number } => item !== null)
      .sort((a, b) => a.top - b.top);
    const tops: Record<string, number> = {};
    let bottom = 0;
    for (const { id, top } of items) {
      const placed = Math.max(top, bottom + 8);
      tops[id] = placed;
      bottom = placed + (cards.current.get(id)?.offsetHeight ?? 96);
    }
    const fits = railFits(canvas);
    setLayout((previous) => previous.left === left && previous.fits === fits && JSON.stringify(previous.tops) === JSON.stringify(tops)
      ? previous : { left, tops, fits });
  }, [canvas, editor, positions, shown, pending, active, tick]);

  return (
    // Without room beside the page the rail is hidden rather than overflowing; threads stay in the panel.
    <aside className="comment-rail" aria-label="Comments" hidden={!layout.fits} style={{ left: layout.left }}>
      {pending && <div className="comment-slot" style={{ top: layout.tops[pending.threadId] ?? 0 }}
        ref={(element) => { if (element) cards.current.set(pending.threadId, element); else cards.current.delete(pending.threadId); }}>
        {newThread}
      </div>}
      {shown.map((thread) => (
        <ThreadCard key={thread.id} thread={thread} act={act} active={active === thread.id}
          style={{ top: layout.tops[thread.id] ?? 0 }}
          cardRef={(element) => { if (element) cards.current.set(thread.id, element); else cards.current.delete(thread.id); }}
          onActivate={() => onActivate(thread.id)} onDelete={() => onDelete(thread)} />
      ))}
    </aside>
  );
}

/** Every thread in a side panel: open, resolved, or anchored to text that was deleted. */
export function CommentsPanel({ editor, threads, error, pending, act, active, onActivate, onDelete, newThread, onClose }: {
  editor: Editor; threads: CommentThread[]; error: string; pending: PendingThread | null; act: Act; active: string | null;
  onActivate: (id: string) => void; onDelete: (thread: CommentThread) => void; newThread: ReactNode; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [filter, setFilter] = useState<"open" | "resolved">("open");
  const positions = useEditorState({ editor, selector: ({ editor }) => anchorPositions(editor.state.doc),
    equalityFn: samePositions });
  const visible = threads.filter((thread) => thread.resolved === (filter === "resolved"))
    .sort((a, b) => (positions.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (positions.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  const openCount = threads.filter((thread) => !thread.resolved).length;

  return (
    // Rendered open (non-modal) so a new comment's box can take focus as soon as it mounts.
    <dialog ref={dialog} open className="side-panel comments-panel" aria-labelledby="comments-title"
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }} onClose={onClose}>
      <header className="dialog-header">
        <h2 id="comments-title">Comments</h2>
        <button type="button" onClick={onClose}>Close</button>
      </header>
      <fieldset className="segmented" aria-label="Show comments">
        <button type="button" aria-pressed={filter === "open"} onClick={() => setFilter("open")}>Open ({openCount})</button>
        <button type="button" aria-pressed={filter === "resolved"} onClick={() => setFilter("resolved")}>Resolved ({threads.length - openCount})</button>
      </fieldset>
      {error && <p role="alert" className="notice error">{error}</p>}
      {pending && newThread}
      {!visible.length && !pending && <p className="empty-state">
        {filter === "open" ? "Select text and choose Comment (Ctrl+Alt+M) to start a discussion." : "Resolved comments appear here."}
      </p>}
      {visible.map((thread) => (
        <ThreadCard key={thread.id} thread={thread} act={act} active={active === thread.id} showQuote
          orphan={!positions.has(thread.id)} onActivate={() => onActivate(thread.id)} onDelete={() => onDelete(thread)} />
      ))}
    </dialog>
  );
}

/** Whether the margin beside the page is wide enough for comment cards; otherwise threads open in the panel. */
export function railFits(canvas: HTMLElement) {
  const page = canvas.querySelector(".page");
  if (!page) return false;
  return canvas.getBoundingClientRect().right - page.getBoundingClientRect().right >= 17 * 16 + 32;
}
