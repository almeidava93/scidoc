import { Markdown } from "./Markdown.tsx";
import { PanelClose } from "./SidePanel.tsx";
import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { aiMention, byLatestResolved, type CommentAction, type CommentThread, mentionsAI, type ThreadComment } from "../../../shared/comments.ts";
import { anchorPositions, newCommentId, rememberAuthor, samePositions, useSavedAuthor } from "./comments.ts";

export type PendingThread = { threadId: string; quote: string };
type Act = (action: CommentAction) => Promise<boolean>;
/** AI replies in threads: who is writing one in each thread, and how to ask for or stop one. */
export type AIReplies = {
  replying: Record<string, string>;
  ask: (thread: CommentThread, latest?: { author: string; body: string }) => void;
  stop: (threadId: string) => void;
  /** Edits AI comments propose: accept or ignore them, or select them in the text. */
  acceptEdit: (thread: CommentThread, comment: ThreadComment) => void;
  ignoreEdit: (thread: CommentThread, comment: ThreadComment) => void;
  showEdit: (comment: ThreadComment) => boolean;
};

const editStatus = { proposed: "Proposed", accepted: "Accepted", ignored: "Ignored" } as const;

/** The change an AI comment proposes, with Accept and Ignore while it is open. */
function ProposedEditBox({ thread, comment, ai }: { thread: CommentThread; comment: ThreadComment; ai?: AIReplies }) {
  const { edit } = comment;
  if (!edit) return null;
  const open = edit.status === "proposed";
  return (
    <fieldset className={`comment-edit${open ? "" : " decided"}`} aria-label="Suggested edit">
      <button type="button" className="comment-edit-change" title={open ? "Show in the text" : undefined} disabled={!open || !ai}
        onClick={(event) => { event.stopPropagation(); ai?.showEdit(comment); }}>
        <del>{edit.original}</del>
        {edit.replacement ? <ins>{edit.replacement}</ins> : <span className="ai-removal">Remove</span>}
      </button>
      {open ? ai && <div className="comment-edit-buttons">
        <button type="button" onClick={(event) => { event.stopPropagation(); ai.acceptEdit(thread, comment); }}>Accept edit</button>
        <button type="button" onClick={(event) => { event.stopPropagation(); ai.ignoreEdit(thread, comment); }}>Ignore</button>
      </div> : <p className="comment-edit-status">{editStatus[edit.status]}</p>}
    </fieldset>
  );
}

const when = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** A name field shown until this browser knows who is commenting. */
function useAuthor() {
  const saved = useSavedAuthor();
  const [typed, setAuthor] = useState("");
  return { author: saved || typed, setAuthor, known: Boolean(saved), remember: () => rememberAuthor(saved || typed) };
}

/** The "@" being typed just before the caret, while it could still become "@ai". */
function mentionAt(text: string, caret: number) {
  const typed = /(?:^|[\s([{"“'])@([a-z]?)$/iu.exec(text.slice(0, caret));
  return typed && "ai".startsWith(typed[1].toLowerCase()) ? { start: caret - typed[1].length - 1, end: caret } : null;
}

/** A comment's text, with "@ai" shown as a mention. */
function CommentBody({ text }: { text: string }) {
  const parts = text.split(new RegExp(aiMention.source, "giu"));
  // split keeps the captured groups: the character before each mention, then the mention itself.
  return <p>{parts.map((part, index) => index % 3 === 2
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed text, in order.
    ? <span key={index} className="comment-mention-chip">@AI</span> : part)}</p>;
}

/**
 * A box for a new comment or a reply. With `mentions`, typing "@" offers "@ai", and a comment that mentions it
 * asks the AI to answer in the thread, which the box and its button say before it is sent.
 */
function Composer({ label, placeholder, submitLabel, autoFocus, onSubmit, onCancel, mentions }: {
  label: string; placeholder: string; submitLabel: string; autoFocus?: boolean;
  onSubmit: (body: string, author: string) => Promise<boolean>; onCancel?: () => void; mentions?: boolean;
}) {
  const { author, setAuthor, known, remember } = useAuthor();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = body.trim() && author.trim() && !busy;
  const nameField = useRef<HTMLInputElement>(null);
  const bodyField = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const offer = mentions && !dismissed ? mentionAt(body, caret) : null;
  const asking = mentions && mentionsAI(body);
  // Where the caret goes after completing "@ai": set as the box takes the new text, before the next keystroke.
  const placeCaret = useRef<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once the box shows the completed text.
  useLayoutEffect(() => {
    if (placeCaret.current === null) return;
    bodyField.current?.setSelectionRange(placeCaret.current, placeCaret.current);
    placeCaret.current = null;
  }, [body]);

  function complete() {
    if (!offer) return;
    const next = `${body.slice(0, offer.start)}@ai ${body.slice(offer.end).replace(/^ /u, "")}`;
    const at = offer.start + 4;
    placeCaret.current = at;
    setBody(next);
    setCaret(at);
  }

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
      <textarea ref={bodyField} aria-label={label} placeholder={mentions ? `${placeholder} Type @ai to ask the AI.` : placeholder}
        value={body} rows={2} maxLength={5000}
        onChange={(event) => { setBody(event.target.value); setCaret(event.target.selectionStart); setDismissed(false); }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={(event) => {
          if (offer && (event.key === "Tab" || (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.shiftKey))) {
            event.preventDefault();
            complete();
            return;
          }
          if (offer && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setDismissed(true); return; }
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void submit(); }
          if (event.key === "Escape" && onCancel) { event.preventDefault(); onCancel(); }
        }} />
      {offer && <button type="button" className="comment-mention-offer" onMouseDown={(event) => event.preventDefault()} onClick={complete}>
        <span className="comment-mention-chip">@ai</span> Ask the AI about this passage <kbd>Tab</kbd>
      </button>}
      {asking && <p className="comment-mention-hint" role="status">The AI will answer in this thread. It can suggest an edit for you to accept.</p>}
      <div className="comment-actions">
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
        <button type="submit" className="primary-button" disabled={!ready}>{asking ? `${submitLabel} and ask AI` : submitLabel}</button>
      </div>
    </form>
  );
}

export function NewThreadCard({ pending, onCreate, onCancel, mentions }: {
  pending: PendingThread; onCreate: (body: string, author: string) => Promise<boolean>; onCancel: () => void; mentions?: boolean;
}) {
  return (
    <section className="comment-card active new-thread" aria-label="New comment">
      <blockquote className="comment-quote">{pending.quote}</blockquote>
      <Composer label="Comment" placeholder="Add a comment…" submitLabel="Comment" autoFocus onSubmit={onCreate} onCancel={onCancel} mentions={mentions} />
    </section>
  );
}

/** A posted comment. It is kept as written; only its whole thread can be deleted. */
function CommentEntry({ thread, comment, ai }: { thread: CommentThread; comment: ThreadComment; ai?: AIReplies }) {
  return (
    <div className="comment-entry">
      <header>
        <strong>{comment.author}</strong>
        {comment.ai && <span className="ai-badge" title={`Written by ${comment.ai.model}`}>AI</span>}
        <time dateTime={comment.createdAt}>{when(comment.createdAt)}{comment.editedAt ? " (edited)" : ""}</time>
      </header>
      {comment.ai ? <Markdown className="comment-markdown" text={comment.body} /> : <CommentBody text={comment.body} />}
      <ProposedEditBox thread={thread} comment={comment} ai={ai} />
    </div>
  );
}

export function ThreadCard({ thread, act, active, orphan, showQuote, onActivate, onDelete, cardRef, style, ai }: {
  thread: CommentThread; act: Act; active: boolean; orphan?: boolean; showQuote?: boolean;
  onActivate: () => void; onDelete: () => void; cardRef?: (element: HTMLElement | null) => void; style?: React.CSSProperties;
  ai?: AIReplies;
}) {
  const replying = ai?.replying[thread.id];
  const expanded = active || showQuote;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the card's buttons are the keyboard path; clicking anywhere also selects it.
    <section ref={cardRef} style={style} aria-label={`Comment thread on "${thread.quote}"`}
      className={`comment-card${active ? " active" : ""}${thread.resolved ? " resolved" : ""}${thread.ai ? " ai-thread" : ""}`} onClick={onActivate}>
      {(showQuote || orphan) && <blockquote className="comment-quote">
        {orphan && <span className="comment-orphan">The commented text was deleted. </span>}{thread.quote}
      </blockquote>}
      {thread.comments.map((comment) => <CommentEntry key={comment.id} thread={thread} comment={comment} ai={ai} />)}
      {replying && <p role="status" className="comment-ai-replying">
        {replying} is replying…
        <button type="button" className="link-button" onClick={(event) => { event.stopPropagation(); ai?.stop(thread.id); }}>Stop</button>
      </p>}
      {expanded && <Composer label="Reply" placeholder={thread.ai?.autoReply && ai ? "Reply; the AI answers…" : "Reply…"} submitLabel="Reply"
        mentions={Boolean(ai) && !thread.ai?.autoReply}
        onSubmit={async (body, author) => {
          const sent = await act({ action: "reply", threadId: thread.id, commentId: newCommentId(), author, body });
          // The AI answers in its own threads, and wherever someone mentions it.
          if (sent && ai && (thread.ai?.autoReply || mentionsAI(body))) ai.ask(thread, { author, body });
          return sent;
        }} />}
      {expanded && thread.ai && <div className="comment-ai-settings">
        <label className="comment-ai-option"><input type="checkbox" checked={thread.ai.autoReply}
          onChange={(event) => void act({ action: "setAI", threadId: thread.id, autoReply: event.target.checked })} /> AI answers replies</label>
        <label className="comment-ai-option">Sees
          <select value={thread.ai.context} aria-label="What the AI sees when it replies"
            onChange={(event) => void act({ action: "setAI", threadId: thread.id, context: event.target.value as "section" | "manuscript" })}>
            <option value="section">this section</option>
            <option value="manuscript">the whole manuscript</option>
          </select>
        </label>
      </div>}
      <div className="comment-thread-actions">
        {thread.resolved
          ? <button type="button" onClick={(event) => { event.stopPropagation(); void act({ action: "reopen", threadId: thread.id }); }}>Reopen</button>
          : <button type="button" onClick={(event) => { event.stopPropagation(); void act({ action: "resolve", threadId: thread.id }); }}>Resolve</button>}
        {expanded && <button type="button" className="comment-delete" onClick={(event) => { event.stopPropagation(); onDelete(); }}>Delete thread</button>}
      </div>
    </section>
  );
}

/** Thread cards in the right margin, each beside its text and pushed down when they would overlap. */
export function CommentRail({ editor, canvas, threads, pending, active, act, onActivate, onDelete, newThread, ai }: {
  editor: Editor; canvas: HTMLElement; threads: CommentThread[]; pending: PendingThread | null; active: string | null; act: Act;
  onActivate: (id: string) => void; onDelete: (thread: CommentThread) => void; newThread: ReactNode; ai?: AIReplies;
}) {
  const positions = useEditorState({ editor, selector: ({ editor }) => anchorPositions(editor.state.doc),
    equalityFn: samePositions });
  const cards = useRef(new Map<string, HTMLElement>());
  const [layout, setLayout] = useState<{ left: number; tops: Record<string, number>; fits: boolean }>({ left: 0, tops: {}, fits: false });
  const [tick, setTick] = useState(0);
  // Cards grow when a reply arrives, which moves the cards below them.
  const resizes = useRef<ResizeObserver | null>(null);
  const keepCard = (id: string, element: HTMLElement | null) => {
    const previous = cards.current.get(id);
    if (previous && previous !== element) resizes.current?.unobserve(previous);
    if (element) { cards.current.set(id, element); resizes.current?.observe(element); } else cards.current.delete(id);
  };
  const shown = threads.filter((thread) => !thread.resolved && positions.has(thread.id));

  useEffect(() => {
    const bump = () => setTick((value) => value + 1);
    const observer = new ResizeObserver(bump);
    const page = canvas.querySelector(".page");
    if (page) observer.observe(page);
    observer.observe(canvas);
    for (const card of cards.current.values()) observer.observe(card);
    resizes.current = observer;
    editor.on("update", bump);
    return () => { observer.disconnect(); resizes.current = null; editor.off("update", bump); };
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
        ref={(element) => keepCard(pending.threadId, element)}>
        {newThread}
      </div>}
      {shown.map((thread) => (
        <ThreadCard key={thread.id} thread={thread} act={act} active={active === thread.id} ai={ai}
          style={{ top: layout.tops[thread.id] ?? 0 }}
          cardRef={(element) => keepCard(thread.id, element)}
          onActivate={() => onActivate(thread.id)} onDelete={() => onDelete(thread)} />
      ))}
    </aside>
  );
}

/** Every thread in a side panel: open, resolved, or anchored to text that was deleted. */
export function CommentsPanel({ editor, threads, error, pending, act, active, onActivate, onDelete, newThread, onClose, ai }: {
  editor: Editor; threads: CommentThread[]; error: string; pending: PendingThread | null; act: Act; active: string | null;
  onActivate: (id: string) => void; onDelete: (thread: CommentThread) => void; newThread: ReactNode; onClose: () => void; ai?: AIReplies;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [filter, setFilter] = useState<"open" | "resolved">("open");
  const positions = useEditorState({ editor, selector: ({ editor }) => anchorPositions(editor.state.doc),
    equalityFn: samePositions });
  // Open threads follow the text; resolved ones start with the latest, to undo an accidental resolve quickly.
  const visible = threads.filter((thread) => thread.resolved === (filter === "resolved"))
    .sort(filter === "resolved" ? byLatestResolved
      : (a, b) => (positions.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (positions.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  const openCount = threads.filter((thread) => !thread.resolved).length;

  return (
    // Rendered open (non-modal) so a new comment's box can take focus as soon as it mounts.
    <dialog ref={dialog} open className="side-panel comments-panel" aria-labelledby="comments-title"
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }} onClose={onClose}>
      <header className="dialog-header">
        <h2 id="comments-title" className="visually-hidden">Comments</h2>
        <PanelClose onClose={onClose} />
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
        <ThreadCard key={thread.id} thread={thread} act={act} active={active === thread.id} showQuote ai={ai}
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
