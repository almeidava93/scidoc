import { PanelClose } from "./SidePanel.tsx";
import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ChatSummary } from "../../../shared/chats.ts";
import { whisperLanguage } from "../../../shared/speech.ts";
import type { Reference } from "../../../shared/manuscript.ts";
import { referenceByline, referenceInfo } from "../references.ts";
import { countWords } from "../wordCount.ts";
import {
  acceptAISuggestion, aiConnectionsChanged, connectionPrice, defaultAIConnection, drawAddition, formatCost, ignoreAISuggestion, type ListedSuggestion, listAISuggestions,
  type ModelPrice, showAISuggestion,
} from "./aiCheck.ts";
import { type AIChat, type ChatEdit, type ChatEstimate, type ChatMessage, type ChatNote, type ChatReference, chatAnswerTokens, referenceStatus } from "./aiChat.ts";
import { chatTitle } from "./chatHistory.ts";
import { ModelPicker } from "./ModelPicker.tsx";
import { Dictation, DictationError, type DictationState, dictationCall, formatSeconds, insertDictation } from "./dictation.ts";
import { type ChatQuote, composeMessage, maxQuote, splitQuotes } from "./chatQuotes.ts";
import { type ChatStarter, emptyStarters, manuscriptStarters, selectionStarters } from "./chatStarters.ts";
import { Icon } from "./Icon.tsx";
import { documentField } from "../../../shared/document-fields.ts";
import { Markdown } from "./Markdown.tsx";
import { mod } from "./MenuBar.tsx";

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

function EditCard({ editor, edit, suggestion, placed }: { editor: Editor; edit: ChatEdit; suggestion?: ListedSuggestion; placed: boolean }) {
  const status = edit.status === "proposed" && !suggestion ? "stale" : edit.status;
  // A proposed edit missing from the text: the text it changes was edited, or it came from a chat saved earlier.
  const label = { proposed: "", accepted: "Accepted", ignored: "Ignored",
    stale: placed ? "Dropped: the text it changes was edited" : "Not in the text: from an earlier session" }[status];
  function show() {
    if (suggestion) showAISuggestion(editor, suggestion);
  }
  // The whole card leads to its text: a click anywhere but its buttons, or Enter on the change.
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the change inside is the card's keyboard control; this widens the click to the card.
    <li className={`chat-edit chat-edit-${status}${suggestion ? " chat-edit-live" : ""}`}
      aria-label={`Suggested edit: ${edit.reason || shown(edit.replacement) || "remove text"}`}
      onClick={(event) => { if (!(event.target as Element).closest("button, a, input, textarea")) show(); }}>
      {edit.field && <span className="chat-edit-field">{documentField(edit.field)?.name ?? edit.field}</span>}
      {edit.insert
        // biome-ignore lint/a11y/useSemanticElements: the preview holds blocks such as tables, which a <button> cannot.
        ? <div className="ai-suggestion-change chat-edit-change ai-suggestion-addition" role="button" tabIndex={suggestion ? 0 : -1}
            aria-disabled={!suggestion} title={suggestion ? "Show in the text" : undefined}
            onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); show(); } }}>
          <span className="ai-addition">Add</span>
          <Addition editor={editor} edit={edit} at={suggestion?.from} />
        </div>
        : <button type="button" className="ai-suggestion-change chat-edit-change" onClick={show} disabled={!suggestion} title={suggestion ? "Show in the text" : undefined}>
          <del>{shown(edit.original)}</del>
          {edit.replacement ? <ins>{shown(edit.replacement)}</ins> : <span className="ai-removal">Remove</span>}
        </button>}
      {edit.reason && <p className="ai-suggestion-why">{edit.reason}</p>}
      <div className="ai-suggestion-buttons">
        {status === "proposed" && suggestion ? <>
          <button type="button" className="chat-accept" onClick={() => acceptAISuggestion(editor, suggestion)}>Accept</button>
          <button type="button" onClick={() => ignoreAISuggestion(editor, suggestion)}>Ignore</button>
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

type NoteActions = { onAccept: (note: ChatNote) => Promise<boolean>; onOpen: (reference: Reference) => void };

/** Puts suggested notes in the reference notes, one after the other, and marks those that were. */
function useAcceptNotes(chat: AIChat, onAccept: NoteActions["onAccept"]) {
  const [adding, setAdding] = useState(false);
  async function accept(notes: ChatNote[]) {
    if (adding) return;
    setAdding(true);
    try {
      for (const note of notes) if (note.status === "proposed" && await onAccept(note)) chat.decideNote(note.id, "accepted");
    } finally {
      setAdding(false);
    }
  }
  return { adding, accept };
}

/** Notes an answer suggests on references in the library. Nothing is written until the author adds them. */
function SuggestedNotes({ chat, notes, actions }: { chat: AIChat; notes: ChatNote[]; actions: NoteActions }) {
  const { adding, accept } = useAcceptNotes(chat, actions.onAccept);
  const waiting = notes.filter(({ status }) => status === "proposed");
  return <>
    <ul className="chat-edits" aria-label="Suggested notes">
      {notes.map((note) => {
        const { title } = referenceInfo(note.reference);
        return <li key={note.id} className={`chat-edit${note.status === "proposed" ? "" : ` chat-edit-${note.status}`}`} aria-label={`Suggested note: ${title}`}>
          <span className="chat-edit-field">{note.original ? "Change to your note" : note.existing ? "Addition to your note" : "Reference note"}</span>
          <strong className="chat-reference-title">{title}</strong>
          <span className="chat-reference-byline">{referenceByline(note.reference)}</span>
          {note.original ? <p className="ai-suggestion-change chat-note-text"><del>{note.original}</del>{" "}
            {note.shown ? <ins>{note.shown}</ins> : <span className="ai-removal">Remove</span>}</p>
            : <Markdown className="chat-note-text" text={note.shown} />}
          <div className="ai-suggestion-buttons">
            {note.status === "proposed" ? <>
              <button type="button" className="chat-accept" disabled={adding} onClick={() => void accept([note])}>{note.original ? "Accept" : "Add note"}</button>
              <button type="button" disabled={adding} onClick={() => chat.decideNote(note.id, "ignored")}>Ignore</button>
            </> : note.status === "ignored" ? <span className="chat-edit-status">Ignored</span> : <>
              <span className="chat-edit-status">In your notes</span>
              <button type="button" onClick={() => actions.onOpen(note.reference)}>Open note</button>
            </>}
          </div>
        </li>;
      })}
    </ul>
    {waiting.length > 1 && <div className="ai-suggestion-buttons chat-edits-all">
      <button type="button" className="chat-accept" disabled={adding} onClick={() => void accept(waiting)}>Add all {waiting.length} notes</button>
    </div>}
  </>;
}

/** Papers an answer suggests for the library, some with a note. Nothing is added until the author does. */
function SuggestedReferences({ chat, message, suggested, library, onAdd, actions }: {
  chat: AIChat; message: ChatMessage; suggested: ChatReference[]; library: Reference[]; onAdd: (references: Reference[]) => void; actions: NoteActions;
}) {
  const { adding, accept } = useAcceptNotes(chat, actions.onAccept);
  const notes = new Map(message.notes?.filter(({ paper }) => paper).map((note) => [note.reference.id, note]));
  function add(entries: ChatReference[]) {
    onAdd(entries.map(({ reference }) => reference));
    void accept(entries.flatMap(({ reference }) => notes.get(reference.id) ?? []));
  }
  const waiting = suggested.filter((entry) => referenceStatus(entry, library) === "waiting");
  return <>
    <ul className="chat-edits" aria-label="Suggested references">
      {suggested.map((entry) => {
        const { reference, reason } = entry;
        const { title } = referenceInfo(reference);
        const status = referenceStatus(entry, library);
        const note = notes.get(reference.id);
        return <li key={reference.id} className={`chat-edit${status === "waiting" ? "" : ` chat-edit-${status === "added" ? "accepted" : "ignored"}`}`} aria-label={`Suggested reference: ${title}`}>
          <strong className="chat-reference-title">{title}</strong>
          <span className="chat-reference-byline">{referenceByline(reference)}{typeof reference.URL === "string" && <>{" · "}
            <a href={reference.URL} target="_blank" rel="noreferrer">PubMed</a></>}</span>
          {reason && <span className="chat-reference-reason">{reason}</span>}
          {note && <div className="chat-note-with">
            <span className="chat-edit-field">Note to add with it</span>
            <Markdown className="chat-note-text" text={note.shown} />
          </div>}
          {status === "waiting" ? <div className="ai-suggestion-buttons">
            <button type="button" className="chat-accept" disabled={adding} onClick={() => add([entry])}>{note ? "Add with note" : "Add to library"}</button>
            {note && <button type="button" disabled={adding} onClick={() => onAdd([reference])}>Add without note</button>}
            <button type="button" disabled={Boolean(chat.busy)} onClick={() => chat.ignoreReference(message, reference.id)}>Ignore</button>
          </div> : <div className="ai-suggestion-buttons">
            <span className="chat-edit-status">{status === "ignored" ? "Ignored" : note?.status === "accepted" ? "In your library and notes" : "In your library"}</span>
            {status === "added" && note?.status === "proposed" && <button type="button" disabled={adding} onClick={() => void accept([note])}>Add note</button>}
            {status === "added" && note?.status === "accepted" && <button type="button" onClick={() => actions.onOpen(reference)}>Open note</button>}
          </div>}
        </li>;
      })}
    </ul>
    {waiting.length > 1 && <div className="ai-suggestion-buttons chat-edits-all">
      <button type="button" className="chat-accept" disabled={adding} onClick={() => add(waiting)}>
        Add all {waiting.length} {waiting.some(({ reference }) => notes.has(reference.id)) ? "with their notes" : "to library"}</button>
    </div>}
  </>;
}

function Answer({ editor, chat, message, suggestions, library, onAddReferences, noteActions }: {
  editor: Editor; chat: AIChat; message: ChatMessage; suggestions: Map<string, ListedSuggestion>;
  library: Reference[]; onAddReferences: (references: Reference[]) => void; noteActions: NoteActions;
}) {
  const [copied, setCopied] = useState(false);
  // Edits show as cards; reading and commenting are listed once each, quietly, above the answer.
  const done = [...new Set((message.actions ?? []).filter((action) => !/^Suggested (?:edit|a? ?(?:reference|note))/u.test(action)))];
  const ownNotes = message.notes?.filter(({ paper }) => !paper) ?? [];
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
          {message.edits.map((edit) => <EditCard key={edit.id} editor={editor} edit={edit} suggestion={suggestions.get(edit.id)} placed={chat.wasPlaced(edit.id)} />)}
        </ol>
        {waiting > 1 && <div className="ai-suggestion-buttons chat-edits-all">
          <button type="button" className="chat-accept" onClick={() => chat.acceptAll(message)}>Accept all {waiting}</button>
          <button type="button" onClick={() => chat.ignoreAll(message)}>Ignore all</button>
        </div>}
      </>}
      {message.references && <SuggestedReferences chat={chat} message={message} suggested={message.references} library={library} onAdd={onAddReferences} actions={noteActions} />}
      {ownNotes.length > 0 && <SuggestedNotes chat={chat} notes={ownNotes} actions={noteActions} />}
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

/** One of the author's messages, with the parts of answers it quotes set apart. */
function Question({ content }: { content: string }) {
  const blocks = splitQuotes(content);
  if (blocks.length === 1 && !blocks[0].quote) return <div className="chat-text">{content}</div>;
  return <>{blocks.map((block, index) => block.quote
    // biome-ignore lint/suspicious/noArrayIndexKey: the blocks of a sent message never change.
    ? <blockquote key={index} className="chat-bubble-quote">{block.text}</blockquote>
    // biome-ignore lint/suspicious/noArrayIndexKey: the blocks of a sent message never change.
    : <div key={index} className="chat-text">{block.text}</div>)}</>;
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

/** What a shortcut asks of the chat: to put the cursor in the message box, or to start or end dictation. */
export type ChatRequest = "focus" | "dictate";

export function ChatPanel({ editor, chat, keptDraft, language, request, onRequestDone, onClose, onConnections, onUsage, onDictation, references, onAddReferences, onAcceptNote, onOpenNote, notesShared, onNotesShared }: {
  editor: Editor; chat: AIChat;
  /** What is being typed, for when the panel comes back after another. */
  keptDraft: RefObject<string>;
  /** The manuscript's language tag, which dictation follows unless its settings say otherwise. */
  language: string;
  request: ChatRequest | null; onRequestDone: () => void;
  onClose: () => void; onConnections: () => void; onUsage: () => void; onDictation: () => void;
  /** The library, and adding the papers the chat suggests to it. */
  references: Reference[]; onAddReferences: (references: Reference[]) => void;
  /** Puts a suggested note in the reference notes, and opens the note on a reference. */
  onAcceptNote: NoteActions["onAccept"]; onOpenNote: NoteActions["onOpen"];
  /** Whether the model may read the reference notes of this document. */
  notesShared: boolean; onNotesShared: (shared: boolean) => void;
}) {
  const [view, setView] = useState<"chat" | "history">("chat");
  const [menu, setMenu] = useState(false);
  const [draft, setDraft] = useState(() => keptDraft.current);
  useEffect(() => { keptDraft.current = draft; }, [draft, keptDraft]);
  /** Parts of answers quoted in the next message, each with the author's comment. */
  const [quotes, setQuotes] = useState<ChatQuote[]>([]);
  /** Text selected in an answer, and where to show the button that quotes it. */
  const [picked, setPicked] = useState<{ text: string; top: number; left: number } | null>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const [estimate, setEstimate] = useState<ChatEstimate | null>(null);
  /** Undefined while loading; null when there is no connection to use. */
  const [price, setPrice] = useState<{ name: string; model: string; price: ModelPrice | null; caching: boolean } | null>();
  const [revision, setRevision] = useState(0);
  const [width, setWidth] = useState(savedWidth);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLOListElement>(null);
  /** Dictation: recording, then transcribing; null when idle. A status while recording is a live model loading. */
  const [dictation, setDictation] = useState<{ phase: "recording"; seconds: number; level: number; status: string | null } | { phase: "transcribing"; status: string } | null>(null);
  const [dictationError, setDictationError] = useState<DictationError | null>(null);
  /** The dictation under way, and the box as it was before it: live words go in between `start` and `end`. */
  const recording = useRef<{ dictation: Dictation; before: string; start: number; end: number; text: string; status: string | null } | null>(null);
  const transcribing = useRef<Dictation | null>(null);
  /** The dictation being started, before it records; null when none is, or it is no longer wanted. */
  const starting = useRef<object | null>(null);
  const suggestions = useEditorState({ editor, selector: ({ editor }) => editor ? chatSuggestions(editor) : new Map<string, ListedSuggestion>(), equalityFn: sameSuggestions });
  const context = useEditorState({ editor, selector: ({ editor }) => where(editor),
    equalityFn: (a, b) => Boolean(b) && a.empty === b?.empty && a.selected === b?.selected });

  useEffect(() => {
    localStorage.setItem(widthKey, String(width));
  }, [width]);
  useEffect(() => {
    const fit = () => setWidth((current) => clampWidth(current));
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  useEffect(() => { if (view === "chat") input.current?.focus(); }, [view]);

  // The connection and its price, for the estimate, again whenever the connections change.
  useEffect(() => {
    let controller = new AbortController();
    const load = () => {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      defaultAIConnection(signal)
        .then(async (connection) => {
          const listed = await connectionPrice(connection);
          if (!signal.aborted) setPrice({ name: connection.name, model: connection.model, price: listed, caching: connection.provider === "anthropic" });
        })
        .catch(() => { if (!signal.aborted) setPrice(null); });
    };
    load();
    window.addEventListener(aiConnectionsChanged, load);
    return () => {
      window.removeEventListener(aiConnectionsChanged, load);
      controller.abort();
    };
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
    setEstimate(chat.estimate(composeMessage(quotes, draft)));
  }, [chat.estimate, draft, quotes, revision]);

  // Quotes belong to the chat they came from.
  // biome-ignore lint/correctness/useExhaustiveDependencies: clears them when another chat opens.
  useEffect(() => { setQuotes([]); setPicked(null); }, [chat.chatId]);
  // Selecting text in an answer, with the mouse or Shift and the arrow keys, shows the Quote button; it goes when the
  // selection does.
  const picker = useRef(() => {});
  useEffect(() => {
    const check = () => { if (window.getSelection()?.isCollapsed !== false) setPicked(null); };
    const later = () => window.setTimeout(() => picker.current());
    const keys = (event: globalThis.KeyboardEvent) => { if (event.shiftKey || event.key === "Shift") picker.current(); };
    document.addEventListener("selectionchange", check);
    document.addEventListener("pointerup", later);
    document.addEventListener("keyup", keys);
    return () => {
      document.removeEventListener("selectionchange", check);
      document.removeEventListener("pointerup", later);
      document.removeEventListener("keyup", keys);
    };
  }, []);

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

  // The timer and the meter follow the recording.
  useEffect(() => {
    if (dictation?.phase !== "recording") return;
    const timer = window.setInterval(() => {
      const current = recording.current;
      if (current) setDictation({ phase: "recording", seconds: current.dictation.seconds, level: current.dictation.level(), status: current.status });
    }, 100);
    return () => window.clearInterval(timer);
  }, [dictation?.phase]);
  // Closing the chat stops the microphone and drops the recording, also one still starting.
  useEffect(() => () => {
    starting.current = null;
    recording.current?.dictation.cancel();
    transcribing.current?.cancel();
  }, []);

  // A shortcut, also with the chat already open and the focus elsewhere. From the history, the box takes the focus
  // when it is back.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once for each request.
  useEffect(() => {
    if (!request) return;
    onRequestDone();
    setView("chat");
    input.current?.focus();
    if (request !== "dictate") return;
    if (recording.current) void finishDictation();
    else if (!transcribing.current) void startDictation();
  }, [request]);

  async function startDictation() {
    // One at a time: the microphone takes a moment to start.
    if (starting.current) return;
    const attempt = {};
    starting.current = attempt;
    try {
      await beginDictation(() => starting.current === attempt);
    } finally {
      if (starting.current === attempt) starting.current = null;
    }
  }

  /** Starts recording, unless `wanted` says the author has left meanwhile. */
  async function beginDictation(wanted: () => boolean) {
    setDictationError(null);
    let state: DictationState;
    try {
      state = await dictationCall("/api/ai/dictation");
    } catch (error) {
      setDictationError(error as DictationError);
      return;
    }
    if (!wanted()) return;
    if (!state.settings.source) { onDictation(); return; }
    const box = input.current;
    const before = box?.value ?? draft;
    const start = box?.selectionStart ?? before.length;
    const end = box?.selectionEnd ?? before.length;
    const show = (text: string) => {
      const current = recording.current ?? finishing.current;
      if (!current) return;
      current.text = text;
      setDraft(insertDictation(before, start, end, text).value);
    };
    try {
      const started = await Dictation.start(state, whisperLanguage(state.settings.language, language), {
        onText: show,
        onStatus: (status) => {
          if (recording.current) recording.current.status = status;
          else if (transcribing.current && status) setDictation({ phase: "transcribing", status });
        },
        onLimit: () => void finishDictation(),
      });
      if (!wanted()) { started.cancel(); return; }
      recording.current = { dictation: started, before, start, end, text: "", status: null };
      setDictation({ phase: "recording", seconds: 0, level: 0, status: null });
    } catch (error) {
      setDictationError(error instanceof DictationError ? error : new DictationError(String(error)));
    }
  }

  /** The dictation being finished, so live words that arrive late still reach the box. */
  const finishing = useRef<NonNullable<typeof recording.current> | null>(null);

  async function finishDictation() {
    const current = recording.current;
    if (!current) return;
    recording.current = null;
    finishing.current = current;
    transcribing.current = current.dictation;
    setDictation({ phase: "transcribing", status: current.dictation.live ? "Finishing the transcription…" : "Preparing the recording…" });
    const put = (text: string) => {
      const result = insertDictation(current.before, Math.min(current.start, current.before.length), Math.min(current.end, current.before.length), text);
      setDraft(result.value);
      window.requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.setSelectionRange(result.caret, result.caret);
      });
    };
    try {
      const text = await current.dictation.finish();
      if (!text) throw new DictationError("No speech was heard. Try again, closer to the microphone.");
      put(text);
    } catch (error) {
      if ((error as Error).name === "AbortError") return;
      // Words already shown live stay in the box.
      if (current.text) put(current.text);
      else setDraft(current.before);
      setDictationError(error instanceof DictationError ? error : new DictationError((error as Error).message));
    } finally {
      if (transcribing.current === current.dictation) transcribing.current = null;
      if (finishing.current === current) finishing.current = null;
      setDictation(null);
    }
  }

  function cancelDictation() {
    const current = recording.current ?? finishing.current;
    recording.current = null;
    finishing.current = null;
    current?.dictation.cancel();
    transcribing.current = null;
    // The box goes back to what it was before the author spoke.
    if (current) setDraft(current.before);
    setDictation(null);
    input.current?.focus();
  }

  async function send(text: string, quoted: ChatQuote[] = quotes) {
    const message = composeMessage(quoted, text);
    // Not while dictating: the words so far may still change, and more would arrive after the message left.
    if (!message.trim() || chat.busy || dictation) return;
    setDraft("");
    setQuotes([]);
    const sent = await chat.send(message);
    // A message that failed or was stopped comes back to the box, quotes and all, to send again.
    if (!sent) {
      setDraft((current) => current || text);
      setQuotes((current) => current.length ? current : quoted);
    }
    input.current?.focus();
  }

  /** Text selected within one answer: shows the Quote button above it. */
  function pick() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount || !panel.current) { setPicked(null); return; }
    const range = selection.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const answer = (node instanceof Element ? node : node.parentElement)?.closest(".chat-answer");
    const text = selection.toString().trim();
    if (!answer || !list.current?.contains(answer) || !text) { setPicked(null); return; }
    const box = range.getBoundingClientRect();
    // The button is placed in the side panel, which the chat fills below the tabs.
    const frame = (panel.current.offsetParent ?? panel.current).getBoundingClientRect();
    const above = box.top - frame.top - 44;
    setPicked({
      text: text.slice(0, maxQuote),
      top: above > 56 ? above : box.bottom - frame.top + 8,
      left: Math.min(frame.width - 70, Math.max(70, box.left + box.width / 2 - frame.left)),
    });
  }

  picker.current = pick;

  function quote(text: string) {
    const added = { id: `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, text, comment: "" };
    setQuotes((current) => [...current, added]);
    setPicked(null);
    window.getSelection()?.removeAllRanges();
    window.requestAnimationFrame(() => document.getElementById(`chat-quote-${added.id}`)?.focus());
  }

  /** Enter sends, from the box or a quote's comment; Shift+Enter starts a new line. */
  function sendOnEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send(draft);
    }
  }

  function start(starter: ChatStarter) {
    if (!starter.fill) { void send(starter.prompt, []); return; }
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
    <dialog ref={panel} open className="side-panel chat-panel" aria-label="Chat with AI" style={{ width: `min(${width}px, 100vw)` }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        if (dictation) cancelDictation();
        else if (picked) setPicked(null);
        else if (menu) setMenu(false);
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
            <button type="button" role="menuitem" className="chat-menu-item" onClick={() => { setMenu(false); onDictation(); }}>Dictation…</button>
            <button type="button" role="menuitem" className="chat-menu-item" onClick={() => { setMenu(false); onUsage(); }}>AI usage in this document…</button>
            <button type="button" role="menuitemcheckbox" aria-checked={notesShared} className="chat-menu-item chat-menu-check"
              onClick={() => { setMenu(false); onNotesShared(!notesShared); }}>
              <span>Let AI read my reference notes<small className="chat-menu-note">In this document. They are sent to the model you choose.</small></span>
              {notesShared && <Icon name="check" size={15} />}
            </button>
          </div>}
        </span>
        <PanelClose onClose={onClose} />
      </header>

      {view === "history" ? <HistoryView chat={chat} onOpen={() => setView("chat")} /> : <>
        <div className="chat-scroll" onScroll={() => setPicked(null)}>
          {!chat.messages.length && !chat.busy && <Welcome empty={context.empty} selected={context.selected} onStart={start} />}
          <ol ref={list} className="chat-messages" aria-label="Conversation" aria-live="polite">
            {chat.messages.map((message) => message.role === "user"
              ? <li key={message.id} className="chat-message chat-question" aria-label="Your message"><Question content={message.content} /></li>
              : <Answer key={message.id} editor={editor} chat={chat} message={message} suggestions={suggestions}
                  library={references} onAddReferences={onAddReferences} noteActions={{ onAccept: onAcceptNote, onOpen: onOpenNote }} />)}
            {chat.busy && <li className="chat-message chat-thinking" role="status">
              <span className="chat-dots" aria-hidden="true"><span className="chat-dot" /><span className="chat-dot" /><span className="chat-dot" /></span>
              <span>{chat.busy} is answering…{chat.activity && <span className="chat-activity">{chat.activity}</span>}</span>
            </li>}
          </ol>
          {chat.error && <p role="alert" className="notice error">{chat.error}</p>}
        </div>
        {picked && <div className="chat-pick" style={{ top: picked.top, left: picked.left }}>
          <button type="button" className="chat-pick-button" title="Quote it in your next message, with your comment"
            onPointerDown={(event) => event.preventDefault()} onClick={() => quote(picked.text)}>
            <Icon name="quote" size={15} /> Quote
          </button>
        </div>}

        <form className="chat-composer" onSubmit={(event) => { event.preventDefault(); void send(draft); }}>
          {estimate?.long && <p className="chat-note chat-warning" role="note">
            This conversation is long for most models. Start a new chat to keep answers fast and cheap.
          </p>}
          <div className="chat-box">
            {context.selected > 0 && <span className="chat-context" title="Your selection is sent with your message">
              <Icon name="selection" size={14} /> Selection · {numbers.format(context.selected)} word{context.selected === 1 ? "" : "s"}
            </span>}
            {quotes.length > 0 && <ul className="chat-quotes" aria-label="Quotes">
              {quotes.map((entry) => (
                <li key={entry.id} className="chat-quote">
                  <div className="chat-quote-head">
                    <blockquote className="chat-quote-text">{entry.text}</blockquote>
                    <button type="button" className="icon-button chat-icon-button chat-icon-small" aria-label={`Remove the quote “${entry.text.slice(0, 40)}”`}
                      title="Remove" onClick={() => { setQuotes((current) => current.filter(({ id }) => id !== entry.id)); input.current?.focus(); }}>
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                  <textarea id={`chat-quote-${entry.id}`} className="chat-quote-comment" rows={1} maxLength={5000} value={entry.comment}
                    aria-label={`Your comment on “${entry.text.slice(0, 40)}”`} placeholder="Comment or ask about this…"
                    onChange={(event) => { const comment = event.target.value; setQuotes((current) => current.map((other) => other.id === entry.id ? { ...other, comment } : other)); }}
                    onKeyDown={sendOnEnter} />
                </li>
              ))}
            </ul>}
            <label className="visually-hidden" htmlFor="chat-input">Message</label>
            <textarea id="chat-input" ref={input} value={draft} rows={1} maxLength={20_000} readOnly={dictation !== null}
              placeholder={quotes.length ? "Anything else to add…" : context.empty ? "Describe what you want to write…" : "Ask anything about your manuscript…"}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={sendOnEnter} />
            <div className="chat-box-row">
              {dictation
                ? <span className="chat-dictation" role="status">
                    {dictation.phase === "recording"
                      ? <>
                          <span className="chat-dictation-dot" aria-hidden="true" />
                          <span className="chat-dictation-text">{dictation.status ?? "Listening…"} {formatSeconds(dictation.seconds)}</span>
                          <span className="chat-dictation-meter" aria-hidden="true"><span className="chat-dictation-level" style={{ transform: `scaleX(${dictation.level})` }} /></span>
                        </>
                      : <span className="chat-dictation-text">{dictation.status}</span>}
                  </span>
                : price ? <ModelPicker model={price.model} onConnections={onConnections} />
                : <span className="chat-model">{price === null
                    ? <button type="button" className="link-button" onClick={onConnections}>Add an AI connection</button> : ""}</span>}
              {dictation
                ? <button type="button" className="icon-button chat-icon-button" aria-label="Cancel dictation" title="Cancel (Esc)"
                    onClick={cancelDictation}><Icon name="close" size={16} /></button>
                : <button type="button" className="icon-button chat-icon-button chat-mic" aria-label="Dictate" title={`Dictate: speak your message (${mod}Alt+V)`}
                    onClick={() => void startDictation()}><Icon name="mic" size={17} /></button>}
              {/* Distinct keys: reusing one button would turn Stop into Send mid-click, and send the message again. */}
              {dictation?.phase === "recording"
                ? <button key="done" type="button" className="chat-send chat-dictation-done" aria-label="Stop and transcribe" title={`Stop and transcribe (${mod}Alt+V)`}
                    onClick={() => void finishDictation()}><Icon name="check" size={16} /></button>
                : chat.busy
                ? <button key="stop" type="button" className="chat-send chat-stop" aria-label="Stop" title="Stop" onClick={chat.stop}><Icon name="stop" size={16} /></button>
                : <button key="send" type="submit" className="chat-send" aria-label="Send" title="Send (Enter)" disabled={!composeMessage(quotes, draft).trim()}><Icon name="send" size={16} /></button>}
            </div>
          </div>
          {dictationError && <p role="alert" className="chat-note chat-warning">
            {dictationError.message}
            {dictationError.needsSettings && <> <button type="button" className="link-button" onClick={onDictation}>Dictation settings…</button></>}
          </p>}
          <p className="chat-footnote">
            {estimate && <span className="chat-estimate">About {numbers.format(estimate.tokens)} tokens to send
              {chat.messages.length ? `, ${numbers.format(estimate.fresh)} of them new` : ""}
              {cost !== null ? `, about ${formatCost(cost)}` : ""}, plus what it reads.</span>}
            {" "}AI can be wrong: check what it suggests.{notesShared && " It can read your reference notes."}
          </p>
        </form>
      </>}
    </dialog>
  );
}
