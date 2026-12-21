import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatSummary } from "../../../shared/chats.ts";
import { countWords } from "../wordCount.ts";
import {
  acceptAISuggestion, connectionPrice, defaultAIConnection, drawAddition, formatCost, ignoreAISuggestion, type ListedSuggestion, listAISuggestions,
  type ModelPrice, showAISuggestion,
} from "./aiCheck.ts";
import { type AIChat, type ChatEdit, type ChatEstimate, type ChatMessage, chatAnswerTokens } from "./aiChat.ts";
import { chatTitle } from "./chatHistory.ts";
import { type ChatStarter, emptyStarters, manuscriptStarters, selectionStarters } from "./chatStarters.ts";
import { Icon } from "./Icon.tsx";
import { Markdown } from "./Markdown.tsx";

/**
 * AI → Chat with AI: the one place to work with AI on the manuscript, beside the editor. Like the chat assistants
 * authors already know, it is a conversation: a new chat offers ready-made requests, the author's messages sit in
 * tinted bubbles and the AI's answers as plain text, each with what it read and the edits it proposes for the author
 * to accept or ignore. History swaps the conversation for the list of this manuscript's saved chats.
 */

const shown = (text: string) => text.replaceAll("￼", "…");
const numbers = new Intl.NumberFormat();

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

/** New text, drawn as it will read in the manuscript; Markdown when it can't be (as in chats saved before previews were kept). */
function Addition({ editor, edit, at }: { editor: Editor; edit: ChatEdit; at?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState(true);
  useEffect(() => {
    const element = box.current;
    if (!element || !edit.preview) return;
    element.replaceChildren();
    setDrawn(drawAddition(element, editor.state.doc, { ...edit.preview, from: at }));
  }, [editor, edit.preview, at]);
  if (!edit.preview || !drawn) return <Markdown text={edit.replacement} />;
  return <div ref={box} className="markdown chat-addition" />;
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
        <Addition editor={editor} edit={edit} at={suggestion?.from} />
      </div> : <button type="button" className="ai-suggestion-change chat-edit-change" onClick={show} disabled={!suggestion} title={suggestion ? "Show in the text" : undefined}>
        <del>{shown(edit.original)}</del>
        {edit.replacement ? <ins>{shown(edit.replacement)}</ins> : <span className="ai-removal">Remove</span>}
      </button>}
      {edit.reason && <p className="ai-suggestion-why">{edit.reason}</p>}
      <div className="ai-suggestion-buttons">
        {status === "proposed" && suggestion ? <>
          <button type="button" className="chat-accept" onClick={() => acceptAISuggestion(editor, suggestion)}>Accept</button>
          <button type="button" onClick={() => ignoreAISuggestion(editor, suggestion)}>Ignore</button>
          {edit.insert && <button type="button" className="link-button" onClick={show}>Show in the text</button>}
        </> : <span className="chat-edit-status">{label}</span>}
      </div>
    </li>
  );
}

function Steps({ done }: { done: string[] }) {
  return <ul className="chat-steps" aria-label="What it did">{done.map((action) => <li key={action}>{action}</li>)}</ul>;
}

/** "Read 7 places, left 2 comments": a long list of steps, in a line. */
function stepsSummary(done: string[]) {
  const count = (pattern: RegExp) => done.filter((action) => pattern.test(action)).length;
  const reads = count(/^(Read|Looked at|Searched)/u);
  const comments = count(/^(Commented|Replied)/u);
  const parts = [reads && `Read ${reads} part${reads === 1 ? "" : "s"} of the manuscript`, comments && `left ${comments} comment${comments === 1 ? "" : "s"}`]
    .filter(Boolean);
  const other = done.length - reads - comments;
  if (other) parts.push(`${other} more step${other === 1 ? "" : "s"}`);
  return parts.join(", ");
}

function Answer({ editor, chat, message, suggestions }: {
  editor: Editor; chat: AIChat; message: ChatMessage; suggestions: Map<string, ListedSuggestion>;
}) {
  const [copied, setCopied] = useState(false);
  // Edits show as cards; reading and commenting are listed once each, quietly, above the answer.
  const done = [...new Set((message.actions ?? []).filter((action) => !action.startsWith("Suggested edit")))];
  const waiting = message.edits?.filter((edit) => edit.status === "proposed" && suggestions.has(edit.id)).length ?? 0;
  return (
    <li className="chat-message chat-answer" aria-label="AI answer">
      {done.length > 0 && done.length <= 3 && <Steps done={done} />}
      {done.length > 3 && <details className="chat-steps-more">
        <summary>{stepsSummary(done)}</summary>
        <Steps done={done} />
      </details>}
      <Markdown className="chat-text chat-markdown" text={message.content} />
      {message.edits && message.edits.length > 0 && <>
        <ol className="chat-edits" aria-label="Suggested edits">
          {message.edits.map((edit) => <EditCard key={edit.id} editor={editor} edit={edit} suggestion={suggestions.get(edit.id)} />)}
        </ol>
        {waiting > 1 && <div className="ai-suggestion-buttons chat-edits-all">
          <button type="button" className="chat-accept" onClick={() => chat.acceptAll(message)}>Accept all {waiting}</button>
          <button type="button" onClick={() => chat.ignoreAll(message)}>Ignore all</button>
        </div>}
      </>}
      {message.dropped ? <p className="chat-note">
        {message.dropped} more suggested edit{message.dropped === 1 ? " was" : "s were"} left out: the text {message.dropped === 1 ? "it quotes is" : "they quote is"} not in the manuscript, or {message.dropped === 1 ? "it repeats" : "they repeat"} another edit.
      </p> : null}
      <div className="chat-answer-footer">
        <button type="button" className="icon-button chat-icon-button chat-icon-small" aria-label={copied ? "Copied" : "Copy"} title={copied ? "Copied" : "Copy the answer"}
          onClick={() => void navigator.clipboard?.writeText(message.content).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          })}><Icon name={copied ? "check" : "copy"} size={15} /></button>
        <button type="button" className="icon-button chat-icon-button chat-icon-small" aria-label="Add as comment"
          title="Save this answer as a comment on the selected text" onClick={() => void chat.addAsComment(message)}><Icon name="comment" size={15} /></button>
        <span className="chat-meta">{[message.source, message.usage].filter(Boolean).join(" · ")}</span>
      </div>
    </li>
  );
}

/** A new chat: what the AI can do, and requests to start with. */
function Welcome({ empty, selected, onStart }: { empty: boolean; selected: number; onStart: (starter: ChatStarter) => void }) {
  const starters = [...(selected ? selectionStarters : []), ...(empty ? emptyStarters : manuscriptStarters)];
  return (
    <div className="chat-welcome">
      <span className="chat-welcome-mark"><Icon name="sparkle" size={22} /></span>
      <h3 className="chat-welcome-title">{empty ? "Let's start your manuscript" : "How can I help with your manuscript?"}</h3>
      <p>
        I read the text, tables, figures, references and comments as I need them. I can suggest edits, write new sections and
        leave comments; nothing changes until you accept it.
      </p>
      <ul className="chat-starters" aria-label="Suggestions">
        {starters.map((starter) => (
          <li key={starter.title}>
            <button type="button" className="chat-starter" onClick={() => onStart(starter)}>
              <span className="chat-starter-icon"><Icon name={starter.icon} size={16} /></span>
              <span className="chat-starter-text">
                <strong className="chat-starter-title">{starter.title}</strong><span className="chat-starter-note">{starter.description}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** "Today", "Yesterday", "Previous 7 days" and so on, as chat assistants group past chats. */
function period(updated: string, now = new Date()) {
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(now) - day(new Date(updated))) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return "Previous 7 days";
  if (days < 30) return "Previous 30 days";
  return new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(new Date(updated));
}

/** The saved chats of this manuscript, newest first, to reopen one or delete it. */
function HistoryView({ chat, onOpen }: { chat: AIChat; onOpen: () => void }) {
  const [query, setQuery] = useState("");
  const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
  const wanted = query.trim().toLowerCase();
  const matching = chat.chats.filter(({ title }) => title.toLowerCase().includes(wanted));
  const groups: { label: string; chats: ChatSummary[] }[] = [];
  for (const saved of matching) {
    const label = period(saved.updated);
    if (groups.at(-1)?.label !== label) groups.push({ label, chats: [] });
    groups.at(-1)?.chats.push(saved);
  }
  return (
    <div className="chat-history-view">
      {chat.chats.length > 0 && <label className="chat-search">
        <Icon name="search" size={15} />
        <input type="search" value={query} placeholder="Search chats" aria-label="Search chats" onChange={(event) => setQuery(event.target.value)} />
      </label>}
      {!chat.chats.length && <p className="chat-history-empty">No chats yet. Each conversation about this manuscript is saved here as it goes.</p>}
      {chat.chats.length > 0 && !matching.length && <p className="chat-history-empty">No chat title matches “{query.trim()}”.</p>}
      {matching.length > 0 && <ul className="chat-history" aria-label="Saved chats">
        {groups.map((group) => (
          <li key={group.label}>
            <h3 className="chat-history-group">{group.label}</h3>
            <ul className="chat-history-items">
              {group.chats.map((saved) => {
                const today = group.label === "Today" || group.label === "Yesterday";
                return (
                  <li key={saved.id} className={`chat-history-item${saved.id === chat.chatId ? " current" : ""}`}>
                    <button type="button" className="chat-history-open" aria-current={saved.id === chat.chatId ? "true" : undefined}
                      onClick={() => { void chat.openChat(saved.id); onOpen(); }}>
                      <span className="chat-history-title">{saved.title}</span>
                      <span className="chat-history-when">
                        {(today ? time : date).format(new Date(saved.updated))} · {saved.messages} message{saved.messages === 1 ? "" : "s"}
                      </span>
                    </button>
                    <button type="button" className="icon-button chat-icon-button chat-history-delete" aria-label={`Delete the chat “${saved.title}”`}
                      title="Delete" onClick={() => { if (window.confirm(`Delete the chat “${saved.title}”? This can't be undone.`)) void chat.deleteChat(saved.id); }}>
                      <Icon name="trash" size={15} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>}
    </div>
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

/** What the composer knows of the manuscript: whether it has text, and how many words are selected. */
function where(editor: Editor) {
  const { doc, selection } = editor.state;
  return { empty: !doc.textContent.trim(), selected: selection.empty ? 0 : countWords(doc.textBetween(selection.from, selection.to, "\n", " ")) };
}

export function ChatPanel({ editor, chat, onClose, onConnections, onUsage }: {
  editor: Editor; chat: AIChat;
  onClose: () => void; onConnections: () => void; onUsage: () => void;
}) {
  const [view, setView] = useState<"chat" | "history">("chat");
  const [menu, setMenu] = useState(false);
  const [draft, setDraft] = useState("");
  const [estimate, setEstimate] = useState<ChatEstimate | null>(null);
  /** Undefined while loading; null when there is no connection to use. */
  const [price, setPrice] = useState<{ name: string; model: string; price: ModelPrice | null; caching: boolean } | null>();
  const [revision, setRevision] = useState(0);
  const [width, setWidth] = useState(savedWidth);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const suggestions = useEditorState({ editor, selector: ({ editor }) => editor ? chatSuggestions(editor) : new Map<string, ListedSuggestion>(), equalityFn: sameSuggestions });
  const context = useEditorState({ editor, selector: ({ editor }) => where(editor),
    equalityFn: (a, b) => Boolean(b) && a.empty === b?.empty && a.selected === b?.selected });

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

  useEffect(() => { if (view === "chat") input.current?.focus(); }, [view]);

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
  }, [chat.messages.length, chat.busy, view]);

  // The box grows with what is typed, up to about ten lines.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measures again whenever the text changes.
  useLayoutEffect(() => {
    const box = input.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 240)}px`;
  }, [draft, view]);

  // The menu closes on a click elsewhere.
  useEffect(() => {
    if (!menu) return;
    const close = (event: PointerEvent) => { if (!(event.target as Element).closest(".chat-menu-wrap")) setMenu(false); };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [menu]);

  async function send(text: string) {
    if (!text.trim() || chat.busy) return;
    setDraft("");
    const sent = await chat.send(text);
    // A message that failed or was stopped comes back to the box, to send again.
    if (!sent) setDraft((current) => current || text);
    input.current?.focus();
  }

  function start(starter: ChatStarter) {
    if (!starter.fill) { void send(starter.prompt); return; }
    setDraft(starter.prompt);
    window.requestAnimationFrame(() => {
      const box = input.current;
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length);
    });
  }

  // With Anthropic's caching, the part of the conversation sent before costs about a tenth, and the new part a
  // quarter more, to write it to the cache. Other providers' caching is not counted.
  const earlier = estimate ? estimate.tokens - estimate.fresh : 0;
  const inputTokens = estimate && (price?.caching ? earlier * 0.1 + estimate.fresh * 1.25 : estimate.tokens);
  const cost = estimate && price?.price && inputTokens !== null
    ? (inputTokens * price.price.input + chatAnswerTokens * price.price.output) / 1_000_000 : null;
  const title = view === "history" ? "Chats"
    : chat.chats.find(({ id }) => id === chat.chatId)?.title ?? (chat.messages.length ? chatTitle(chat.messages) : "New chat");

  return (
    <dialog open className="side-panel chat-panel" aria-label="Chat with AI" style={{ width: `min(${width}px, 100vw)` }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        if (menu) setMenu(false);
        else if (view === "history") setView("chat");
        else onClose();
      }} onClose={onClose}>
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
      <header className="chat-header">
        {view === "history"
          ? <button type="button" className="icon-button chat-icon-button" aria-label="Back to the chat" title="Back to the chat"
              onClick={() => setView("chat")}><Icon name="chevronLeft" /></button>
          : <span className="chat-header-mark" aria-hidden="true"><Icon name="sparkle" size={16} /></span>}
        <h2 className="chat-header-title" title={title}>{title}</h2>
        {view === "chat" && <button type="button" className="icon-button chat-icon-button" aria-label="History" title="Past chats"
          onClick={() => { setView("history"); void chat.refreshChats(); }}><Icon name="history" /></button>}
        <button type="button" className="icon-button chat-icon-button" aria-label="New chat" title="New chat"
          disabled={view === "chat" && !chat.messages.length && !chat.busy}
          onClick={() => { chat.newChat(); setView("chat"); }}><Icon name="newChat" /></button>
        <span className="chat-menu-wrap">
          <button type="button" className="icon-button chat-icon-button" aria-label="More" aria-haspopup="menu" aria-expanded={menu}
            title="Connections and usage" onClick={() => setMenu((open) => !open)}><Icon name="more" /></button>
          {menu && <div className="chat-menu" role="menu">
            <button type="button" role="menuitem" className="chat-menu-item" onClick={() => { setMenu(false); onConnections(); }}>AI connections…</button>
            <button type="button" role="menuitem" className="chat-menu-item" onClick={() => { setMenu(false); onUsage(); }}>AI usage in this document…</button>
          </div>}
        </span>
        <button type="button" className="icon-button chat-icon-button" aria-label="Close" title="Close" onClick={onClose}><Icon name="close" /></button>
      </header>

      {view === "history" ? <HistoryView chat={chat} onOpen={() => setView("chat")} /> : <>
        <div className="chat-scroll">
          {!chat.messages.length && !chat.busy && <Welcome empty={context.empty} selected={context.selected} onStart={start} />}
          <ol ref={list} className="chat-messages" aria-label="Conversation" aria-live="polite">
            {chat.messages.map((message) => message.role === "user"
              ? <li key={message.id} className="chat-message chat-question" aria-label="Your message"><div className="chat-text">{message.content}</div></li>
              : <Answer key={message.id} editor={editor} chat={chat} message={message} suggestions={suggestions} />)}
            {chat.busy && <li className="chat-message chat-thinking" role="status">
              <span className="chat-dots" aria-hidden="true"><span className="chat-dot" /><span className="chat-dot" /><span className="chat-dot" /></span>
              <span>{chat.busy} is answering…{chat.activity && <span className="chat-activity">{chat.activity}</span>}</span>
            </li>}
          </ol>
          {chat.error && <p role="alert" className="notice error">{chat.error}</p>}
        </div>

        <form className="chat-composer" onSubmit={(event) => { event.preventDefault(); void send(draft); }}>
          {estimate?.long && <p className="chat-note chat-warning" role="note">
            This conversation is long for most models. Start a new chat to keep answers fast and cheap.
          </p>}
          <div className="chat-box">
            {context.selected > 0 && <span className="chat-context" title="Your selection is sent with your message">
              <Icon name="selection" size={14} /> Selection · {numbers.format(context.selected)} word{context.selected === 1 ? "" : "s"}
            </span>}
            <label className="visually-hidden" htmlFor="chat-input">Message</label>
            <textarea id="chat-input" ref={input} value={draft} rows={1} maxLength={20_000}
              placeholder={context.empty ? "Describe what you want to write…" : "Ask anything about your manuscript…"}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send(draft);
                }
              }} />
            <div className="chat-box-row">
              <span className="chat-model">{price ? price.model : price === null
                ? <button type="button" className="link-button" onClick={onConnections}>Add an AI connection</button> : ""}</span>
              {/* Distinct keys: reusing one button would turn Stop into Send mid-click, and send the message again. */}
              {chat.busy
                ? <button key="stop" type="button" className="chat-send chat-stop" aria-label="Stop" title="Stop" onClick={chat.stop}><Icon name="stop" size={16} /></button>
                : <button key="send" type="submit" className="chat-send" aria-label="Send" title="Send (Enter)" disabled={!draft.trim()}><Icon name="send" size={16} /></button>}
            </div>
          </div>
          <p className="chat-footnote">
            {estimate && <span className="chat-estimate">About {numbers.format(estimate.tokens)} tokens to send
              {chat.messages.length ? `, ${numbers.format(estimate.fresh)} of them new` : ""}
              {cost !== null ? `, about ${formatCost(cost)}` : ""}, plus what it reads.</span>}
            {" "}AI can be wrong: check what it suggests.
          </p>
        </form>
      </>}
    </dialog>
  );
}
