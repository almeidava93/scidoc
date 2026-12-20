import { Markdown } from "./Markdown.tsx";
import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import {
  acceptAISuggestion, connectionPrice, defaultAIConnection, formatCost, ignoreAISuggestion, type ListedSuggestion, listAISuggestions,
  type ModelPrice, showAISuggestion,
} from "./aiCheck.ts";
import { type AIChat, type ChatEdit, type ChatEstimate, type ChatMessage, chatAnswerTokens } from "./aiChat.ts";

const shown = (text: string) => text.replaceAll("￼", "…");

/** The chat's suggestions still in the text, by edit id. */
function chatSuggestions(editor: Editor) {
  return new Map(listAISuggestions(editor.state).filter(({ chatEditId }) => chatEditId).map((suggestion) => [suggestion.chatEditId as string, suggestion]));
}
function sameSuggestions(a: Map<string, ListedSuggestion>, b: Map<string, ListedSuggestion> | null) {
  if (!b || a.size !== b.size) return false;
  for (const [key, value] of a) {
    const other = b.get(key);
    if (!other || other.from !== value.from || other.to !== value.to) return false;
  }
  return true;
}

function EditCard({ editor, edit, suggestion }: { editor: Editor; edit: ChatEdit; suggestion?: ListedSuggestion }) {
  const status = edit.status === "proposed" && !suggestion ? "stale" : edit.status;
  const label = { proposed: "", accepted: "Accepted", ignored: "Ignored", unplaced: "Not found in the text", stale: "No longer fits the text" }[status];
  function show() {
    if (suggestion) showAISuggestion(editor, suggestion);
  }
  return (
    <li className={`chat-edit chat-edit-${status}`} aria-label={`Suggested edit: ${edit.reason || shown(edit.replacement) || "remove text"}`}>
      {edit.insert ? <div className="ai-suggestion-change chat-edit-change ai-suggestion-addition">
        <span className="ai-addition">Add</span>
        <Markdown text={edit.replacement} />
      </div> : <button type="button" className="ai-suggestion-change chat-edit-change" onClick={show} disabled={!suggestion} title={suggestion ? "Show in the text" : undefined}>
        <del>{shown(edit.original)}</del>
        {edit.replacement ? <ins>{shown(edit.replacement)}</ins> : <span className="ai-removal">Remove</span>}
      </button>}
      {edit.reason && <p className="ai-suggestion-why">{edit.reason}</p>}
      <div className="ai-suggestion-buttons">
        {status === "proposed" && suggestion ? <>
          <button type="button" onClick={() => acceptAISuggestion(editor, suggestion)}>Accept</button>
          <button type="button" onClick={() => ignoreAISuggestion(editor, suggestion)}>Ignore</button>
          {edit.insert && <button type="button" className="link-button" onClick={show}>Show in the text</button>}
        </> : <span className="chat-edit-status">{label}</span>}
      </div>
    </li>
  );
}

function Answer({ editor, chat, message, suggestions }: {
  editor: Editor; chat: AIChat; message: ChatMessage; suggestions: Map<string, ListedSuggestion>;
}) {
  // Edits show as cards; reading and commenting are listed once each.
  const done = [...new Set((message.actions ?? []).filter((action) => !action.startsWith("Suggested edit")))];
  const waiting = message.edits?.filter((edit) => edit.status === "proposed" && suggestions.has(edit.id)).length ?? 0;
  return (
    <li className="chat-message chat-answer" aria-label="AI answer">
      <Markdown className="chat-text chat-markdown" text={message.content} />
      {done.length > 0 && <ul className="chat-actions" aria-label="What it did">
        {done.map((action) => <li key={action}>{action}</li>)}
      </ul>}
      {message.edits && message.edits.length > 0 && <>
        <ol className="chat-edits" aria-label="Suggested edits">
          {message.edits.map((edit) => <EditCard key={edit.id} editor={editor} edit={edit} suggestion={suggestions.get(edit.id)} />)}
        </ol>
        {waiting > 1 && <div className="ai-suggestion-buttons">
          <button type="button" onClick={() => chat.acceptAll(message)}>Accept all {waiting}</button>
          <button type="button" onClick={() => chat.ignoreAll(message)}>Ignore all</button>
        </div>}
      </>}
      {message.dropped ? <p className="chat-note">
        {message.dropped} more suggested edit{message.dropped === 1 ? " was" : "s were"} left out: the text {message.dropped === 1 ? "it quotes is" : "they quote is"} not in the manuscript, or {message.dropped === 1 ? "it repeats" : "they repeat"} another edit.
      </p> : null}
      <div className="chat-meta">
        <span>{[message.source, message.usage].filter(Boolean).join(" · ")}</span>
        <button type="button" className="link-button" onClick={() => void chat.addAsComment(message)}
          title="Save this answer as a comment on the selected text">Add as comment</button>
      </div>
    </li>
  );
}

/** The chat panel's width, kept between sessions; drag its left edge, or use the arrow keys on it, to change it. */
const widthKey = "scidoc-chat-width";
const defaultWidth = 416;
const minWidth = 320;
const maxWidth = () => Math.max(minWidth, Math.round(window.innerWidth * 0.8));
const clampWidth = (width: number) => Math.round(Math.min(maxWidth(), Math.max(minWidth, width)));
function savedWidth() {
  const stored = Number(localStorage.getItem(widthKey));
  return Number.isFinite(stored) && stored > 0 ? clampWidth(stored) : defaultWidth;
}

/** The saved chats, to reopen one or delete it. */
function History({ chat, onClose }: { chat: AIChat; onClose: () => void }) {
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  if (!chat.chats.length) return <p className="chat-note chat-history-empty">No saved chats yet. Each conversation is saved here as it goes.</p>;
  return (
    <ul className="chat-history" aria-label="Saved chats">
      {chat.chats.map((saved) => (
        <li key={saved.id} className={saved.id === chat.chatId ? "current" : undefined}>
          <button type="button" className="chat-history-open" aria-current={saved.id === chat.chatId ? "true" : undefined}
            onClick={() => { void chat.openChat(saved.id); onClose(); }}>
            <span className="chat-history-title">{saved.title}</span>
            <span className="chat-history-when">{date.format(new Date(saved.updated))} · {saved.messages} message{saved.messages === 1 ? "" : "s"}</span>
          </button>
          <button type="button" className="link-button chat-history-delete" aria-label={`Delete the chat “${saved.title}”`}
            onClick={() => { if (window.confirm(`Delete the chat “${saved.title}”? This can't be undone.`)) void chat.deleteChat(saved.id); }}>Delete</button>
        </li>
      ))}
    </ul>
  );
}

/**
 * AI → Chat with AI: a conversation about the manuscript beside the editor. The model reads the manuscript with its
 * tools; the estimate under the box counts what the next message sends before it reads anything. Conversations are
 * saved in the workspace as they go, and History reopens them.
 */
export function ChatPanel({ editor, chat, onClose, onConnections }: {
  editor: Editor; chat: AIChat;
  onClose: () => void; onConnections: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [estimate, setEstimate] = useState<ChatEstimate | null>(null);
  /** Undefined while loading; null when there is no connection to use. */
  const [price, setPrice] = useState<{ name: string; model: string; price: ModelPrice | null; caching: boolean } | null>();
  const [revision, setRevision] = useState(0);
  const [showHistory, setShowHistory] = useState(false);
  const [width, setWidth] = useState(savedWidth);
  const drag = useRef<{ x: number; width: number } | null>(null);

  // The page leaves room for the panel at its width; see .chat-open in styles.css.
  useEffect(() => {
    document.documentElement.style.setProperty("--chat-panel-width", `${width}px`);
    localStorage.setItem(widthKey, String(width));
  }, [width]);
  useEffect(() => {
    const fit = () => setWidth((current) => clampWidth(current));
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const suggestions = useEditorState({ editor, selector: ({ editor }) => editor ? chatSuggestions(editor) : new Map<string, ListedSuggestion>(), equalityFn: sameSuggestions });

  useEffect(() => { input.current?.focus(); }, []);

  // The connection and its price, for the estimate.
  useEffect(() => {
    const controller = new AbortController();
    defaultAIConnection(controller.signal)
      .then(async (connection) => setPrice({ name: connection.name, model: connection.model, price: await connectionPrice(connection),
        caching: connection.provider === "anthropic" }))
      .catch(() => { if (!controller.signal.aborted) setPrice(null); });
    return () => controller.abort();
  }, []);

  // Recounts a moment after the text changes, rather than on every keystroke.
  useEffect(() => {
    let timer = 0;
    const later = () => { window.clearTimeout(timer); timer = window.setTimeout(() => setRevision((value) => value + 1), 600); };
    editor.on("update", later);
    editor.on("selectionUpdate", later);
    return () => { window.clearTimeout(timer); editor.off("update", later); editor.off("selectionUpdate", later); };
  }, [editor]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision recounts after the text changes.
  useEffect(() => {
    setEstimate(chat.estimate(draft));
  }, [chat.estimate, draft, revision]);

  // New messages scroll into view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a message is added or the answer starts.
  useEffect(() => {
    list.current?.lastElementChild?.scrollIntoView({ block: "nearest" });
  }, [chat.messages.length, chat.busy]);

  async function submit() {
    const text = draft;
    if (!text.trim() || chat.busy) return;
    setDraft("");
    const sent = await chat.send(text);
    // A message that failed or was stopped comes back to the box, to send again.
    if (!sent) setDraft((current) => current || text);
    input.current?.focus();
  }

  // With Anthropic's caching, the part of the conversation sent before costs about a tenth, and the new part a
  // quarter more, to write it to the cache. Other providers' caching is not counted.
  const earlier = estimate ? estimate.tokens - estimate.fresh : 0;
  const inputTokens = estimate && (price?.caching ? earlier * 0.1 + estimate.fresh * 1.25 : estimate.tokens);
  const cost = estimate && price?.price && inputTokens !== null
    ? (inputTokens * price.price.input + chatAnswerTokens * price.price.output) / 1_000_000 : null;

  return (
    <dialog open className="side-panel chat-panel" aria-labelledby="chat-title" style={{ width: `min(${width}px, 100vw)` }}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }} onClose={onClose}>
      {/* biome-ignore lint/a11y/useSemanticElements: a focusable splitter is a separator with a value, which <hr> cannot be. */}
      <div className="chat-resize" role="separator" aria-orientation="vertical" aria-label="Resize the chat" tabIndex={0}
        aria-valuenow={width} aria-valuemin={minWidth} aria-valuemax={maxWidth()} title="Drag to resize; double-click to reset"
        onPointerDown={(event) => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, width };
        }}
        onPointerMove={(event) => { if (drag.current) setWidth(clampWidth(drag.current.width + drag.current.x - event.clientX)); }}
        onPointerUp={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}
        onDoubleClick={() => setWidth(defaultWidth)}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 64 : 16;
          if (event.key === "ArrowLeft") { event.preventDefault(); setWidth((current) => clampWidth(current + step)); }
          if (event.key === "ArrowRight") { event.preventDefault(); setWidth((current) => clampWidth(current - step)); }
          if (event.key === "Home") { event.preventDefault(); setWidth(defaultWidth); }
        }} />
      <header className="dialog-header">
        <h2 id="chat-title">Chat with AI</h2>
        <button type="button" aria-expanded={showHistory} onClick={() => { setShowHistory((open) => !open); void chat.refreshChats(); }}>History</button>
        <button type="button" disabled={!chat.messages.length && !chat.busy} onClick={() => { chat.newChat(); setShowHistory(false); }}>New chat</button>
        <button type="button" onClick={onClose}>Close</button>
      </header>
      {showHistory && <History chat={chat} onClose={() => setShowHistory(false)} />}
      <p className="chat-note">
        The AI reads the manuscript, its figures, tables, references and comments as it needs them. Each message sends the title,
        where your cursor is and your selection. Chats are saved in this workspace, never in versions or exports.
      </p>
      {!chat.messages.length && !chat.busy && <div className="empty-state chat-empty">
        <p>Ask about the manuscript, or ask for changes. For example:</p>
        <ul>
          <li>Does the discussion answer the questions raised in the introduction?</li>
          <li>Tighten the selected paragraph.</li>
          <li>Which open comments are still not addressed?</li>
        </ul>
      </div>}
      <ol ref={list} className="chat-messages" aria-label="Conversation" aria-live="polite">
        {chat.messages.map((message) => message.role === "user"
          ? <li key={message.id} className="chat-message chat-question" aria-label="Your message"><div className="chat-text">{message.content}</div></li>
          : <Answer key={message.id} editor={editor} chat={chat} message={message} suggestions={suggestions} />)}
        {chat.busy && <li className="chat-message chat-thinking" role="status">
          <span>{chat.busy} is answering…{chat.activity && <span className="chat-activity"> {chat.activity}.</span>}</span>
          <button type="button" onClick={chat.stop}>Stop</button>
        </li>}
      </ol>
      {chat.error && <p role="alert" className="notice error">{chat.error}</p>}
      <form className="chat-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <label className="visually-hidden" htmlFor="chat-input">Message</label>
        <textarea id="chat-input" ref={input} value={draft} rows={3} maxLength={20_000} placeholder="Ask about the manuscript…"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }} />
        <div className="chat-form-row">
          <span className="chat-estimate">
            {estimate && <>About {new Intl.NumberFormat().format(estimate.tokens)} tokens to send
              {chat.messages.length ? `, ${new Intl.NumberFormat().format(estimate.fresh)} of them new` : ""}
              {cost !== null ? `, about ${formatCost(cost)}` : ""}, plus what it reads.</>}
            {price === null && <> <button type="button" className="link-button" onClick={onConnections}>Add an AI connection</button></>}
          </span>
          <button type="submit" disabled={!draft.trim() || Boolean(chat.busy)}>Send</button>
        </div>
        {estimate?.long && <p className="chat-note chat-warning" role="note">
          This conversation is long for most models. Start a new chat to keep answers fast and cheap.
        </p>}
      </form>
    </dialog>
  );
}
