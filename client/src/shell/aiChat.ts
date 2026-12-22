import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { type AgentMessage, maxAgentSteps, type ToolCall, type ToolImage, type ToolResult } from "../../../shared/ai-chat.ts";
import { maxReferencesSuggested, notesTool } from "../../../shared/agent-tools.ts";
import type { UsageEntry } from "../../../shared/ai-usage.ts";
import type { CommentAction, CommentThread, EditProposal } from "../../../shared/comments.ts";
import type { ChatSummary } from "../../../shared/chats.ts";
import type { CitationItem, CitationStyle, Reference } from "../../../shared/manuscript.ts";
import {
  type AdditionPreview, AICheckError, type AIConnectionSummary, type AISuggestion, acceptAllAISuggestions, addAISuggestions, defaultAIConnection, describeUsage, ignoreAISuggestion,
  insertionPosition, listAISuggestions, onAISuggestionDecided, placeholder, removeAISuggestions, sectionAround, usageSummary,
} from "./aiCheck.ts";
import { aiAuthorName, readableSegments, readableText, suggestionForEdit } from "./aiReview.ts";
import { describeChanges, describeFieldChanges, type FieldValues } from "./chatChanges.ts";
import { chatTitle, listSavedChats, loadChat, removeSavedChat, saveChat } from "./chatHistory.ts";
import { newCommentId } from "./comments.ts";
import { placeFieldSuggestion } from "./fieldSuggestions.ts";
import { bodyField, documentField, manuscriptFields } from "../../../shared/document-fields.ts";
import { describeInsertion, insertionNodes, type InsertContext, markdownInline, markdownInsertion } from "./insertMarkdown.ts";
import { getTargets } from "../structure.ts";
import { formatCitations } from "../citation-format.ts";
import type { JSONContent } from "@tiptap/core";
import { changeNote, type NoteChange } from "../note-suggestions.ts";
import { duplicateReference } from "../references.ts";
import { blockTexts, type BlockText, describePapers, documentMap, getTable, listComments, metadata, outline, paragraphRange, pubmedReferences, readAbstracts, readNotes, readParagraphs, readSection, references as readReferences, searchText, type SharedNote, viewFigure } from "./agentTools.ts";

/**
 * Chat with AI: a conversation about the manuscript in a side panel. The model is not sent the manuscript: each
 * message starts with a short context (the title, where the cursor is, the selection, and what the author did with
 * the model's edits), and the model reads what it needs with tools the editor runs on the live document (see
 * shared/agent-tools.ts and agentTools.ts): the outline, metadata, sections, paragraphs, search, tables, figures,
 * references and comments. It proposes edits (shown as AI suggestions linked to the message), comments on passages
 * and replies in open threads. Earlier messages are sent again exactly as they were, so the provider can reuse its
 * cache. The editor drives the loop, one request per step, up to a limit the model is told about as it goes. If a
 * step fails after tools have run, what they did stays and the answer says it stopped early.
 *
 * Connections that cannot use tools get the plain chat: the manuscript's text with the latest message, and one
 * answer with its edits. Conversations are saved in the workspace (see chatHistory.ts), never in versions or exports.
 */

export type ChatEditStatus = "proposed" | "accepted" | "ignored";
/**
 * An edit the chat proposed; with `insert`, new text to add (`original` is empty), and `preview`, how it draws.
 * `gone` marks a proposed edit the model was told is no longer in the text.
 */
export type ChatEdit = EditProposal & {
  id: string; reason: string; status: ChatEditStatus; reported: ChatEditStatus; insert?: true; preview?: AdditionPreview; gone?: true;
  /** For an edit to a field beside the main text, such as the title: its id (see shared/document-fields.ts). */
  field?: string;
};
/** A paper the chat suggested for the library, and what the model was last told became of it. */
export type ChatReference = { reference: Reference; reason: string; ignored?: true; reported: "waiting" | "added" | "ignored" };
/**
 * A reference note the chat suggested: text to add to the reference's note, starting it if there is none, or with
 * `original` a change to a passage of it. With `paper`, it is for a paper suggested in the same answer.
 */
export type ChatNote = NoteChange & {
  id: string; reference: Reference; status: ChatEditStatus; reported: ChatEditStatus;
  /** The note as the card shows it: Markdown, with citations and cross-references as they read. */
  shown: string;
  paper?: true; existing?: true;
};
export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  /** What the chat shows. */
  content: string;
  /** What the model was sent, kept as it was so later turns repeat it exactly. */
  sent: string;
  edits?: ChatEdit[];
  /** Edits the model proposed that were left out: their text was not found, or they repeated or overlapped another. */
  dropped?: number;
  /** For an answer: the tools it called and their results, kept as they were so later turns repeat them exactly. */
  steps?: AgentMessage[];
  /** Papers from PubMed it suggested for the library. */
  references?: ChatReference[];
  /** Reference notes it suggested. */
  notes?: ChatNote[];
  /** What it did beyond answering, such as "Commented on “…”". */
  actions?: string[];
  /** For an answer: who wrote it, and what it used. */
  source?: string;
  usage?: string;
  connection?: { id: string; model: string; name: string };
};

/** The manuscript's text a connection without tools is sent; the server takes 450,000 characters. */
const textLimit = 420_000;
/** Instructions and tool definitions, beyond the conversation, for the estimate. */
const promptTokens = 3000;
export const chatAnswerTokens = 1500;
/** Past this, a conversation is slow and costly, and may not fit the model: suggest starting a new chat. */
export const longContextTokens = 150_000;

let nextId = 1;
const id = (prefix: string) => `${prefix}${Date.now().toString(36)}${(nextId++).toString(36)}`;
const quoted = (text: string) => `“${text}”`;

/** Where the author is: the selection, and the paragraph and section around the cursor. */
function whereAuthorIs(editor: Editor) {
  const { selection } = editor.state;
  const segments = readableSegments(editor);
  const paragraph = documentMap(editor).paragraphs.find(({ from, to }) => selection.from >= from && selection.from < to);
  const section = sectionAround(editor, selection.from);
  const selected = selection.empty ? null : readableText(segments, selection.from, selection.to).slice(0, 20_000) || null;
  return { selection: selected, near: selection.empty ? null : { from: selection.from, to: selection.to }, paragraph, section: section.what };
}

/** The chat's edits still waiting in the text, by id. */
function liveEdits(editor: Editor) {
  return new Set(listAISuggestions(editor.state).flatMap(({ chatEditId }) => chatEditId ? [chatEditId] : []));
}

/** The manuscript as the model knows it. */
type Seen = { blocks: BlockText[]; fields: FieldValues };

/**
 * What a message starts with: the title, where the author is, what they did with the model's edits, and what changed
 * in the manuscript since. `seen` is the main text as the message before described it, and the title and abstract as
 * the model last saw them; null when not known.
 */
function contextFor(editor: Editor, fields: FieldValues, answers: ChatMessage[], seen: Seen | null, library: Reference[]) {
  const where = whereAuthorIs(editor);
  const outcomes = [editOutcomes(answers, liveEdits(editor)), referenceOutcomes(answers, library), noteOutcomes(answers)].filter(Boolean).join("\n");
  const changes = !answers.length ? ""
    : seen ? [describeFieldChanges(seen.fields, fields), describeChanges(seen.blocks, blockTexts(editor))].filter(Boolean).join("\n")
    : "This chat was reopened, so what changed in the manuscript since your last answer is not known. Read the parts you work on again before proposing edits to them.";
  const empty = !documentMap(editor).paragraphs.length;
  return [
    "<context>",
    `Title: ${fields.title.trim() || "(untitled)"}`,
    empty ? "The manuscript has no text yet."
      : `The author's cursor is ${where.paragraph ? `in ¶${where.paragraph.number}, ` : ""}in ${where.section.startsWith("“") ? `the section ${where.section}` : where.section}.`,
    ...(outcomes ? [outcomes] : []),
    ...(changes ? [changes] : []),
    "</context>",
  ].join("\n");
}

/** The manuscript as the reader sees it, for a connection that cannot read it with tools. */
function plainManuscript(editor: Editor, title: string, abstract: string) {
  let size = 0;
  const lines: string[] = [];
  for (const { text } of readableSegments(editor)) {
    const line = text.trim();
    if (!line || size + line.length > textLimit) continue;
    size += line.length;
    lines.push(line);
  }
  return [`Title: ${title.trim() || "(untitled)"}`, ...(abstract.trim() ? [`Abstract: ${abstract.trim()}`] : []),
    lines.length ? "The text, one paragraph per line:" : "There is no text yet.", ...lines].join("\n");
}

/**
 * What became of the model's edits since it was last told: accepted or ignored by the author, or gone from the text
 * because the text it changes was edited first (or the chat was reopened).
 */
function editOutcomes(answers: ChatMessage[], live: Set<string>) {
  const lines: string[] = [];
  answers.forEach((answer, index) => {
    answer.edits?.forEach((edit, number) => {
      if (edit.status !== edit.reported) lines.push(`- Your answer ${index + 1}, edit ${number + 1}: ${edit.status}.`);
      else if (dropped(edit, live)) {
        lines.push(`- Your answer ${index + 1}, edit ${number + 1}: no longer in the text, because the text it changes was edited first, or the chat was reopened. Propose it again, quoting the text as it is now, if it is still needed.`);
      }
    });
  });
  return lines.length ? `What the author did with your edits:\n${lines.join("\n")}` : "";
}

/** Which of the notes the model suggested the author added or ignored since it was last told. */
function noteOutcomes(answers: ChatMessage[]) {
  const lines = answers.flatMap(({ notes }) => notes ?? []).filter(({ status, reported }) => status !== reported)
    .map(({ reference, status }) => `- On [${reference.id}]: ${status === "accepted" ? "added to their notes" : "ignored"}.`);
  return lines.length ? `What the author did with the notes you suggested:\n${lines.join("\n")}` : "";
}

/** What became of a suggested paper: in the library, however it got there, or ignored. */
export function referenceStatus({ reference, ignored }: ChatReference, library: Reference[]): ChatReference["reported"] {
  return duplicateReference(library, reference) ? "added" : ignored ? "ignored" : "waiting";
}

/** What became of the papers the model suggested since it was last told, with the ids to cite them by. */
function referenceOutcomes(answers: ChatMessage[], library: Reference[]) {
  const lines = answers.flatMap(({ references }) => references ?? []).flatMap((suggested) => {
    const status = referenceStatus(suggested, library);
    if (status === suggested.reported) return [];
    const what = `- [${suggested.reference.id}] “${clip(String(suggested.reference.title ?? ""), 120)}”`;
    if (status === "added") return [`${what}: in the library now. Cite it as [@${duplicateReference(library, suggested.reference)?.id}].`];
    return [`${what}: ${status === "ignored" ? "ignored" : "no longer in the library"}.`];
  });
  return lines.length ? `What the author did with the references you suggested:\n${lines.join("\n")}` : "";
}

/** A proposed edit that dropped out of the text, and the model hasn't been told yet. */
const dropped = (edit: ChatEdit, live: Set<string>) => edit.status === "proposed" && !edit.gone && !live.has(edit.id);

/** The conversation's edits once the model has been told what became of them. */
function reportedEdits(messages: ChatMessage[], live: Set<string>, library: Reference[]) {
  return messages.map((message) => message.notes ? { ...message, notes: message.notes.map((note) => ({ ...note, reported: note.status })) } : message)
    .map((message) => message.references
    ? { ...message, references: message.references.map((suggested) => ({ ...suggested, reported: referenceStatus(suggested, library) })) } : message)
    .map((message) => message.edits
    ? { ...message, edits: message.edits.map((edit): ChatEdit => ({ ...edit, reported: edit.status, ...(dropped(edit, live) && { gone: true as const }) })) }
    : message);
}

/** An answer as the model sees it again in later turns: frozen, so the conversation's start never changes. */
function sentAnswer(reply: string, edits: ChatEdit[], dropped: number) {
  if (!edits.length && !dropped) return reply;
  return [reply, "", ...(edits.length ? ["[Edits proposed in this answer:",
    ...edits.map(({ original, replacement, insert, field }, index) => insert ? `${index + 1}. Add: “${replacement.slice(0, 300)}”`
      : `${index + 1}. ${field ? `In the ${documentField(field)?.name.toLowerCase() ?? field}: ` : ""}“${original.slice(0, 300)}” → “${replacement.slice(0, 300)}”`)] : ["["]),
  ...(dropped ? [`(${dropped} more could not be placed: their text was not found in the manuscript.)`] : []), "]"].join("\n").slice(0, 40_000);
}

function question(block: string, content: string, selection: string | null) {
  return `${block}\n\n${content}${selection?.trim() ? `\n\n(The author has selected this text: “${selection.trim()}”.)` : ""}`;
}

/**
 * An answer's tool steps as later turns send them: figures' images are dropped once the answer is done, to keep the
 * conversation small. The model is told it saw them, and can look again.
 */
function withoutPictures(steps: AgentMessage[]): AgentMessage[] {
  return steps.map((message) => message.role !== "tool" ? message : { ...message, results: message.results.map(({ images, ...result }) =>
    images?.length ? { ...result, content: `${result.content}\n(You saw the image in this step; view the figure again to see it now.)` } : result) });
}

const notesPrivate = "The author does not share their reference notes. They can allow it in this chat's ⋯ menu.";

/** Earlier steps without what the model read in the reference notes, for when the author no longer shares them. */
function withoutNotes(steps: AgentMessage[]): AgentMessage[] {
  // A change to a note quotes it.
  const unquoted = (call: ToolCall) => call.name === "suggest_note" && call.input.original ? { ...call, input: { ...call.input, original: "(private)" } } : call;
  return steps.map((message) => message.role === "assistant" && message.toolCalls ? { ...message, toolCalls: message.toolCalls.map(unquoted) }
    : message.role !== "tool" ? message : { ...message, results: message.results.map((result) =>
    result.name !== notesTool ? result
      // A step's last result ends with how many steps are left.
      : { ...result, content: `${notesPrivate}${/\n\n\[(?:Steps left|Answer now)[^\]]*\]$/u.exec(result.content)?.[0] ?? ""}` }) });
}

/** The conversation as the model is sent it: each question, then the answer's tool steps and its final text. */
function historyOf(messages: ChatMessage[]): AgentMessage[] {
  return messages.flatMap((message): AgentMessage[] => message.role === "user"
    ? [{ role: "user", content: message.sent }]
    : [...message.steps ?? [], { role: "assistant", content: message.sent }]);
}

/**
 * The citations in new blocks as they will read, in the manuscript's style, for the preview: formatted after the
 * manuscript's own citations, so numbered styles carry on from them.
 */
function previewCitations(editor: Editor, blocks: JSONContent[], references: Reference[], style: CitationStyle) {
  const added: CitationItem[][] = [];
  const walk = (node: JSONContent) => {
    if (node.type === "citation") added.push(node.attrs?.items as CitationItem[]);
    node.content?.forEach(walk);
  };
  blocks.forEach(walk);
  if (!added.length) return [];
  const existing: CitationItem[][] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === "citation") existing.push(node.attrs.items as CitationItem[]);
  });
  try {
    const { labels } = formatCitations([...existing, ...added], new Map(references.map((reference) => [reference.id, reference])), style);
    return added.map((_, index) => new DOMParser().parseFromString(labels.get(existing.length + index) ?? "", "text/html").body.textContent?.trim() ?? "");
  } catch {
    return [];
  }
}

/** Connections that turned out not to use tools, in this window. */
const plainConnections = new Set<string>();

const clip = (text: string, length = 80) => text.length > length ? `${text.slice(0, length - 1)}…` : text;
const field = (input: Record<string, unknown>, name: string) => typeof input[name] === "string" ? (input[name] as string) : "";

/** Where a quote is in the text as it is now: the place nearest `near`, or the first place it appears. */
function findQuote(editor: Editor, quote: string, near: { from: number; to: number } | null) {
  const wanted = quote.trim();
  if (!wanted) return null;
  const places: { from: number; to: number }[] = [];
  for (const segment of readableSegments(editor)) {
    for (let start = segment.text.indexOf(wanted); start >= 0; start = segment.text.indexOf(wanted, start + 1)) {
      const from = segment.offsets[start];
      const to = segment.offsets[start + wanted.length - 1] + 1;
      if (from >= 0 && to > from) places.push({ from, to });
      if (!near) break;
    }
    if (!near && places.length) break;
  }
  const distance = ({ from }: { from: number }) => !near ? 0 : from >= near.from && from < near.to ? -1 : Math.abs(from - near.from);
  return places.sort((a, b) => distance(a) - distance(b))[0] ?? null;
}

/**
 * An edit whose replacement has formatting, citations, cross-references, maths or footnotes, written as in
 * insert_text: each piece between the atoms it keeps parsed to inline content, and the replacement as it will read.
 * Unchanged when it is plain text; a problem when it cites a reference or labels a target that doesn't exist.
 */
function withInlineMarkup(editor: Editor, suggestion: AISuggestion, references: Reference[], style: CitationStyle): AISuggestion | { problem: string } {
  const context: InsertContext = {
    references: new Set(references.map(({ id: referenceId }) => referenceId)),
    targets: new Map(getTargets(editor).map((target) => [target.label.toLowerCase(), target.id])),
  };
  const parsed = suggestion.replacement.split(placeholder).map((piece) => markdownInline(piece, context));
  const problems = [...new Set(parsed.flatMap(({ problems: found }) => found))];
  if (problems.length) return { problem: problems.join(" ") };
  if (!parsed.some(({ marked }) => marked)) return suggestion;
  if (parsed.some(({ content }) => !insertionNodes(editor.schema, [{ type: "paragraph", ...(content.length && { content }) }]))) {
    return { problem: "the replacement could not be turned into text. Simplify its formatting and try again." };
  }
  const labels: Record<string, string> = Object.assign({}, ...parsed.map(({ labels: found }) => found));
  const cited = previewCitations(editor, [{ type: "paragraph", content: parsed.flatMap(({ content }) => content) }], references, style);
  let citation = 0;
  const reads = (nodes: JSONContent[]): string => nodes.map((node) => {
    if (node.type === "text") return node.text ?? "";
    if (node.type === "crossReference") return labels[String(node.attrs?.targetId)] ?? "";
    if (node.type === "citation") return cited[citation++] ?? "";
    if (node.type === "inlineMath") return String(node.attrs?.latex ?? "");
    return "";
  }).join("");
  return { ...suggestion, replacement: parsed.map(({ content }) => reads(content)).join(placeholder), inline: parsed.map(({ content }) => content) };
}

/** What a tool gives back: text for the model, and for view_figure the figure's image. */
type Outcome = { content: string; images?: ToolImage[] };

/** Runs the model's tool calls on the live document, and says what each did, for the model. */
function toolRunner(editor: Editor, options: {
  act: Act; near: { from: number; to: number } | null; threads: CommentThread[]; connection: AIConnectionSummary;
  /** The details as they are now: the author can change them, or accept a suggestion, while the model works. */
  details: () => { title: string; abstract: string; authors: string; language: string; citationStyle: CitationStyle; references: Reference[] };
  /** The model was given the title and abstract as they are now. */
  readFields: () => void;
  model: () => string;
  signal: AbortSignal;
  /** The reference notes as they are now, or null when the author doesn't share them. */
  notes: () => Promise<SharedNote[] | null>;
  place: (edit: EditProposal & { reason: string }, near: { from: number; to: number } | null) => number | "missing" | "overlaps" | { problem: string };
  /** Suggests a change to a plain-text field such as the title; an empty `original` fills an empty field. */
  placeField: (edit: EditProposal & { reason: string; field: string }) => number | { problem: string };
  /** Adds new text as a suggestion after the top-level block holding `after`, at the start (0) or at the end (null). */
  insert: (addition: { text: string; reason: string; blocks: JSONContent[]; labels: Record<string, string>; citations: string[] },
    after: number | null) => number;
  /** Suggests a paper for the library, for the author to add or ignore. */
  suggestReference: (reference: Reference, reason: string) => void;
  /** The text of the author's note on a reference, or null: to place a suggestion, never shown to the model. */
  noteOn: (reference: Reference) => Promise<JSONContent | null>;
  notesShared: () => boolean;
  suggestNote: (note: Omit<ChatNote, "id" | "status" | "reported">) => void;
  did: (action: string) => void;
}) {
  /** Papers found in PubMed during this answer, by id. */
  const papers = new Map<string, Reference>();
  const suggested = new Set<string>();
  const noted = new Set<string>();
  /** Suggests a note, or says why it can't. */
  async function suggestNote(reference: Reference, markdown: string, original: string | undefined, paper: boolean) {
    const library = options.details().references;
    const context: InsertContext = {
      references: new Set(library.map(({ id: referenceId }) => referenceId)),
      targets: new Map(getTargets(editor).map((target) => [target.label.toLowerCase(), target.id])),
    };
    const { blocks, problems } = original && !markdown ? { blocks: [], problems: [] } : markdownInsertion(markdown, context);
    if (problems.length) return { problem: problems.join(" ") };
    if (original === undefined && !blocks.length) return { problem: "give the text of the note." };
    if (original !== undefined && (blocks.length > 1 || (blocks[0] && blocks[0].type !== "paragraph"))) return { problem: "a change to a passage must stay within one paragraph." };
    if (original === undefined && noted.has(reference.id)) return { problem: "you already suggested a note on it in this answer." };
    if (original !== undefined && !options.notesShared()) return { problem: notesPrivate };
    const current = await options.noteOn(reference);
    const change: NoteChange = { blocks, ...(original !== undefined && { original }) };
    if (!changeNote(current, change)) {
      return { problem: original === undefined ? "that text could not be turned into a note. Simplify its structure and try again."
        : current ? "that text is not in the note exactly once, within one paragraph and without citations in it. Read the note and quote it exactly." : "there is no note on it yet. Leave original out to start one." };
    }
    const cited = previewCitations(editor, blocks, library, options.details().citationStyle);
    let citation = 0;
    const shown = markdown.replace(/\[@[^\]]+\]/gu, (written) => cited[citation++] ?? written).replace(/\[\[([^\]]+)\]\]/gu, "$1");
    noted.add(reference.id);
    options.suggestNote({ ...change, reference, shown, ...(paper && { paper: true as const }), ...(current && { existing: true as const }) });
    return { existing: Boolean(current) };
  }
  let missed = 0;
  const author = () => ({ name: options.connection.name, model: options.model() });
  const text = (content: string): Outcome => ({ content });
  /** The field a call names: null for the main text, or why it cannot be used. */
  function chosenField(input: Record<string, unknown>) {
    const wanted = typeof input.field === "string" ? input.field.trim().toLowerCase() : "";
    if (!wanted || wanted === bodyField) return null;
    const found = documentField(wanted);
    if (!found) return { problem: `there is no field “${wanted}”. The fields: ${manuscriptFields.map(({ id: fieldId }) => fieldId).join(", ")}.` };
    return found;
  }
  /** What a plain-text field cannot hold. */
  function plainProblem(value: string, multiline: boolean, name: string) {
    if (/\[@|\[\[|\^\[/u.test(value)) return `the ${name.toLowerCase()} is plain text: write it without citations, cross-references or footnotes.`;
    if (!multiline && /\n/u.test(value)) return `the ${name.toLowerCase()} is one line: write it without line breaks.`;
    return null;
  }
  function placeInField(field: NonNullable<ReturnType<typeof chosenField>>, original: string, replacement: string, reason: string): Outcome {
    if ("problem" in field) {
      missed++;
      return text(`Not placed: ${field.problem}`);
    }
    const problem = plainProblem(replacement, field.multiline, field.name);
    if (problem) {
      missed++;
      return text(`Not placed: ${problem}`);
    }
    const placed = options.placeField({ field: field.id, original, replacement, reason });
    if (typeof placed === "object") {
      missed++;
      return text(`Not placed: ${placed.problem}`);
    }
    options.did(`Suggested edit ${placed}`);
    return text(`Placed as suggested edit ${placed} to the ${field.name.toLowerCase()}, for the author to accept or ignore.`);
  }
  async function run(call: ToolCall): Promise<Outcome> {
    const input = call.input;
    if (editor.isDestroyed) return text("The editor was closed.");
    switch (call.name) {
      case "get_outline":
        options.did("Read the outline");
        return text(clip(outline(editor), 200_000));
      case "get_metadata":
        options.did("Read the title and abstract");
        options.readFields();
        return text(clip(metadata(editor, options.details()), 200_000));
      case "read_section": {
        const wanted = field(input, "section");
        const section = readSection(editor, wanted);
        if (!section) return text(`There is no section called “${wanted}”. The outline:\n${outline(editor)}`);
        options.did(wanted.trim() ? `Read ${quoted(section.what)}` : "Read the manuscript");
        return text(clip(`The text of ${wanted.trim() ? `the section ${section.what}` : "the manuscript"} as it is now:\n${section.text}`, 200_000));
      }
      case "read_paragraphs": {
        const result = readParagraphs(editor, input.from, input.to);
        const range = /^¶(\d+)–¶(\d+)/u.exec(result);
        options.did(range ? range[1] === range[2] ? `Read ¶${range[1]}` : `Read ¶${range[1]}–¶${range[2]}` : "Read paragraphs");
        return text(clip(result, 200_000));
      }
      case "search_text": {
        const query = field(input, "query");
        options.did(`Searched for ${quoted(clip(query.trim(), 60))}`);
        return text(clip(searchText(editor, query, { caseSensitive: input.case_sensitive === true, wholeWords: input.whole_words === true }), 200_000));
      }
      case "get_table": {
        const wanted = field(input, "table");
        options.did(`Read ${clip(wanted.trim(), 40) || "a table"}`);
        return text(clip(getTable(editor, wanted), 200_000));
      }
      case "view_figure": {
        const figure = await viewFigure(editor, field(input, "figure"));
        if (figure.label) options.did(`Looked at ${figure.label}`);
        return { content: clip(figure.content, 200_000), ...(figure.images && { images: figure.images }) };
      }
      case "get_references": {
        const query = field(input, "query");
        options.did(query.trim() ? `Searched the references for ${quoted(clip(query.trim(), 60))}` : "Read the references");
        return text(clip(readReferences(editor, options.details().references, query, input.from), 200_000));
      }
      case "get_abstracts": {
        const { count, text: abstracts } = await readAbstracts(options.details().references, papers, input.ids, options.signal);
        if (count) options.did(`Read ${count === 1 ? "an abstract" : `${count} abstracts`}`);
        return text(clip(abstracts, 200_000));
      }
      case "search_pubmed": {
        const query = field(input, "query").trim().slice(0, 500);
        if (!query) return text("Give the words to search PubMed for.");
        options.did(`Searched PubMed for ${quoted(clip(query, 100))}`);
        const found = await pubmedReferences(query, options.signal);
        if ("problem" in found) return text(`The search failed: ${found.problem}`);
        for (const paper of found) papers.set(paper.id, paper);
        return text(clip(describePapers(found, options.details().references, query), 200_000));
      }
      case "suggest_references": {
        const wanted = (Array.isArray(input.references) ? input.references : []).slice(0, maxReferencesSuggested) as { id?: unknown; reason?: unknown; note?: unknown }[];
        const lines: string[] = [];
        for (const entry of wanted) {
          const paperId = String(entry?.id ?? "").trim().replace(/^\[?@?|\]$/gu, "").toLowerCase();
          const pmid = /^(?:pmid:\s*)?([1-9]\d{0,11})$/u.exec(paperId)?.[1];
          if (!pmid) { lines.push(`- [${clip(paperId, 60)}] Not suggested: give an id from search_pubmed, such as pmid:12345678.`); continue; }
          let paper = papers.get(`pmid:${pmid}`);
          // Its details always come from PubMed, never from the model.
          if (!paper) {
            const found = await pubmedReferences(`pmid:${pmid}`, options.signal);
            if ("problem" in found) { lines.push(`- [pmid:${pmid}] Not suggested: ${found.problem}`); continue; }
            paper = found.find(({ PMID }) => PMID === pmid);
          }
          if (!paper) { lines.push(`- [pmid:${pmid}] Not suggested: PubMed has no such paper.`); continue; }
          const known = duplicateReference(options.details().references, paper);
          if (known) { lines.push(`- [pmid:${pmid}] Not suggested: it is already in the library. Cite it as [@${known.id}].${entry.note ? " For a note on it, use suggest_note." : ""}`); continue; }
          if (suggested.has(paper.id)) { lines.push(`- [pmid:${pmid}] Already suggested in this answer.`); continue; }
          suggested.add(paper.id);
          options.suggestReference(paper, typeof entry.reason === "string" ? entry.reason.trim().slice(0, 500) : "");
          const markdown = typeof entry.note === "string" ? entry.note.trim().slice(0, 10_000) : "";
          const note = markdown ? await suggestNote(paper, markdown, undefined, true) : null;
          lines.push(`- [pmid:${pmid}] Suggested${note && !("problem" in note) ? " with its note" : ""}, for the author to add or ignore. It cannot be cited until they add it.${note && "problem" in note ? ` Its note was left out: ${note.problem} Give it again with suggest_note.` : ""}`);
        }
        if (suggested.size) options.did(`Suggested ${suggested.size === 1 ? "a reference" : "references"}`);
        return text(lines.join("\n") || "Give the papers to suggest, with their ids from search_pubmed.");
      }
      case "suggest_note": {
        const referenceId = field(input, "id").trim().replace(/^\[?@?|\]$/gu, "");
        const known = options.details().references.find((entry) => entry.id === referenceId);
        // A paper suggested in this answer, whose note was left out.
        const paper = suggested.has(referenceId.toLowerCase()) ? papers.get(referenceId.toLowerCase()) : undefined;
        const reference = known ?? paper;
        if (!reference) return text("Not suggested: there is no reference with this id in the library. For a paper that is not in it yet, use suggest_references with a note.");
        const original = field(input, "original").trim() || undefined;
        const result = await suggestNote(reference, field(input, "text").trim().slice(0, 10_000), original, !known);
        if ("problem" in result) return text(`Not suggested: ${result.problem}`);
        options.did("Suggested a note");
        return text(original ? "Suggested the change, for the author to accept or ignore."
          : `Suggested the note, for the author to add or ignore.${result.existing ? " They already have a note on this reference; yours would go at its end." : ""}`);
      }
      case notesTool: {
        const notes = await options.notes();
        if (!notes) return text(notesPrivate);
        const query = field(input, "query");
        options.did(query.trim() ? `Searched your reference notes for ${quoted(clip(query.trim(), 60))}` : "Read your reference notes");
        return text(clip(readNotes(editor, notes, query), 100_000));
      }
      case "list_comments":
        options.did("Read the comments");
        return text(clip(listComments(editor, options.threads, input.include_resolved === true), 200_000));
      case "propose_edit": {
        const original = field(input, "original").trim();
        const replacement = field(input, "replacement").trim();
        if (!original || original === replacement) return text("Not placed: give the text to replace and a different replacement.");
        const target = chosenField(input);
        if (target) return placeInField(target, original, replacement, field(input, "reason").trim().slice(0, 500));
        const near = paragraphRange(editor, input.paragraph) ?? options.near;
        const placed = options.place({ original, replacement, reason: field(input, "reason").trim().slice(0, 500) }, near);
        if (placed === "missing") {
          missed++;
          return text("Not placed: that text is not in the manuscript as it is now. Read the text and quote it exactly.");
        }
        if (placed === "overlaps") {
          missed++;
          return text("Not placed: it overlaps another edit you proposed in this answer. Combine them into one.");
        }
        if (typeof placed === "object") {
          missed++;
          return text(`Not placed: ${placed.problem}`);
        }
        options.did(`Suggested edit ${placed}`);
        return text(`Placed as suggested edit ${placed}, for the author to accept or ignore.`);
      }
      case "insert_text": {
        const added = field(input, "text").trim().slice(0, 40_000);
        const target = chosenField(input);
        if (target) {
          if (!added) return text("Not placed: give the text to add.");
          return placeInField(target, "", added, field(input, "reason").trim().slice(0, 500));
        }
        const context: InsertContext = {
          references: new Set(options.details().references.map(({ id: referenceId }) => referenceId)),
          targets: new Map(getTargets(editor).map((target) => [target.label.toLowerCase(), target.id])),
        };
        const { blocks, problems, labels } = markdownInsertion(added, context);
        if (problems.length) return text(`Not placed: ${problems.join(" ")}`);
        if (!blocks.length) return text("Not placed: give the text to add.");
        if (!insertionNodes(editor.schema, blocks)) return text("Not placed: that text could not be turned into manuscript blocks. Simplify its structure and try again.");
        let after: number | null = null;
        if (input.after === 0) after = 0;
        else if (input.after !== undefined && input.after !== null) {
          const range = paragraphRange(editor, input.after);
          if (!range) return text(`Not placed: there is no paragraph ¶${String(input.after)}. Read the outline for the paragraph numbers as they are now.`);
          after = range.from + 1;
        }
        const citations = previewCitations(editor, blocks, options.details().references, options.details().citationStyle);
        const placed = options.insert({ text: added, reason: field(input, "reason").trim().slice(0, 500), blocks, labels, citations }, after);
        options.did(`Suggested edit ${placed}`);
        return text(`Placed as suggested edit ${placed} (${describeInsertion(blocks)}), for the author to accept or ignore. It is not in the text until they accept it, so paragraph numbers have not changed.`);
      }
      case "add_comment": {
        const quote = field(input, "quote");
        const body = field(input, "comment").trim();
        const range = findQuote(editor, quote, paragraphRange(editor, input.paragraph));
        if (!body) return text("Not added: the comment is empty.");
        if (!range) return text("Not added: that passage is not in the manuscript as it is now. Read the text and quote it exactly.");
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
          return text("Not added: the comment could not be saved.");
        }
        options.did(`Commented on “${clip(quote.trim(), 60)}”`);
        return text(`Added the comment, in a new thread [${threadId}].`);
      }
      case "reply_to_comment": {
        const thread = options.threads.find(({ id: threadId }) => threadId === field(input, "thread").replace(/^\[|\]$/gu, ""));
        const body = field(input, "reply").trim();
        if (!thread || thread.resolved) return text("Not posted: there is no open thread with that id.");
        if (!body) return text("Not posted: the reply is empty.");
        const created = await options.act({ action: "reply", threadId: thread.id, commentId: newCommentId(), author: aiAuthorName(author()),
          body: body.slice(0, 5000), ai: { connectionId: options.connection.id, model: options.model() } });
        if (!created) return text("Not posted: the reply could not be saved.");
        options.did(`Replied in the thread on “${clip(thread.quote, 60)}”`);
        return text("Posted the reply.");
      }
      default:
        return text(`There is no tool called ${call.name}.`);
    }
  }
  return { run, place: options.place, missed: () => missed };
}

export type ChatEstimate = { tokens: number; fresh: number; long: boolean };

type Act = (action: CommentAction) => Promise<boolean>;

export function useAIChat({ editor, threads, title, abstract, authors, citationStyle, references, language, notes, act, onNotice, onNeedsConnection }: {
  editor: Editor | null; threads: CommentThread[]; title: string; abstract: string;
  /** The authors as JSON text, as the editor keeps them. */
  authors: string; citationStyle: CitationStyle; references: Reference[]; language: string; act: Act;
  /** Whether the author lets the model read their reference notes, and how to. */
  notes: { shared: boolean; read: () => Promise<SharedNote[]>; on: (reference: Reference) => Promise<JSONContent | null> };
  onNotice: (message: string) => void; onNeedsConnection: () => void;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  /** What the model is doing now, such as "Read “Methods”". */
  const [activity, setActivity] = useState<string | null>(null);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  /** The saved chat this conversation is, once it has a message; and the saved chats to reopen. */
  const [chatId, setChatId] = useState<string | null>(null);
  const created = useRef("");
  const [chats, setChats] = useState<ChatSummary[]>([]);
  /** The messages of a chat just reopened: unchanged, they need no saving. */
  const opened = useRef<ChatMessage[]>([]);
  /** The manuscript as the model knows it, to tell it what changed since; null when not known. */
  const seen = useRef<Seen | null>(null);
  /** The manuscript's details as they are now, for an answer that is under way while they change. */
  const details = useRef({ title, abstract, authors, language, citationStyle, references });
  details.current = { title, abstract, authors, language, citationStyle, references };
  /** The permission as it is now: the author can take it back while the model works. */
  const sharedNotes = useRef(notes);
  sharedNotes.current = notes;
  /** Edits placed in the text since the page opened; the others came from a chat saved earlier. */
  const placedHere = useRef(new Set<string>());
  /** Edits accepted or ignored since the page opened: their chat may not be the one open, and learns it when it is. */
  const decided = useRef(new Map<string, ChatEditStatus>());
  /** The same for suggested notes, which can also be decided while an answer is being written. */
  const decidedNotes = useRef(new Map<string, ChatEditStatus>());
  const withDecidedNotes = useCallback((list: ChatMessage[]) => list.map((message) => message.notes?.some(({ id: noteId, status }) => (decidedNotes.current.get(noteId) ?? status) !== status)
    ? { ...message, notes: message.notes.map((note) => ({ ...note, status: decidedNotes.current.get(note.id) ?? note.status })) } : message), []);
  /** Saves the conversation now, when its last change is still waiting to be. */
  const saveNow = useRef<(() => void) | null>(null);

  const refreshChats = useCallback(async () => {
    try {
      setChats(await listSavedChats());
    } catch {
      // The list stays as it was; saving and opening report their own problems.
    }
  }, []);
  useEffect(() => { void refreshChats(); }, [refreshChats]);

  // Each change to the conversation is saved, a moment later; the chat panel lists it with the others.
  useEffect(() => {
    if (!chatId || !messages.length || messages === opened.current) return;
    const save = () => {
      window.clearTimeout(timer);
      saveNow.current = null;
      saveChat({ id: chatId, title: chatTitle(messages), created: created.current, updated: new Date().toISOString(), messages })
        .then(refreshChats)
        .catch((failure: unknown) => onNotice(failure instanceof Error ? failure.message : "This chat could not be saved."));
    };
    const timer = window.setTimeout(save, 400);
    saveNow.current = save;
    return () => window.clearTimeout(timer);
  }, [chatId, messages, refreshChats, onNotice]);

  // Accepting or ignoring a chat edit anywhere, in the text, the suggestions panel or the chat, updates its card.
  useEffect(() => onAISuggestionDecided(({ chatEditId }, status) => {
    if (!chatEditId) return;
    decided.current.set(chatEditId, status);
    setMessages((list) => list.map((message) => message.edits?.some(({ id: editId }) => editId === chatEditId)
      ? { ...message, edits: message.edits.map((edit) => edit.id === chatEditId ? { ...edit, status } : edit) }
      : message));
  }), []);

  /**
   * What the next message would send before the model reads anything: tokens in all, and how many are new since
   * the last turn. What the model reads with its tools comes on top.
   */
  const estimate = useCallback((draft: string): ChatEstimate | null => {
    if (!editor) return null;
    const block = contextFor(editor, { title, abstract }, messages.filter(({ role }) => role === "assistant"), seen.current, references);
    const before = JSON.stringify(historyOf(messages)).length;
    const fresh = Math.ceil((block.length + draft.length) / 4) + promptTokens;
    const tokens = Math.ceil(before / 4) + fresh;
    return { tokens, fresh, long: tokens > longContextTokens };
  }, [editor, messages, title, abstract, references]);

  const send = useCallback(async (text: string) => {
    const content = text.trim();
    if (!editor || !content || controller.current) return false;
    const abort = new AbortController();
    controller.current = abort;
    setError("");
    // Edits still in the text now: those that dropped out are reported in this message, once.
    const live = liveEdits(editor);
    const library = details.current.references;
    const fieldsNow = (): FieldValues => ({ title: details.current.title, abstract: details.current.abstract });
    // What the model last saw of the title and abstract: now, then each time it reads them. A change it has not
    // read by the end of its answer is reported with the next message.
    let seenFields = fieldsNow();
    // The main text as this message describes it. An edit made during the answer is reported with the next message,
    // even if the model happened to read it: which parts it read, and when, is not tracked.
    const seenBlocks = blockTexts(editor);
    const block = contextFor(editor, seenFields, messages.filter(({ role }) => role === "assistant"), seen.current, library);
    const where = whereAuthorIs(editor);
    const ask: ChatMessage = { id: id("m"), role: "user", content, sent: question(block, content, where.selection) };
    const conversation = [...messages, ask];
    setMessages(conversation);
    if (!chatId) {
      created.current = new Date().toISOString();
      setChatId(id("chat"));
    }
    setBusy("AI");
    setActivity(null);
    // What this turn did, kept to undo its suggestions if it fails or is stopped.
    const placed: AISuggestion[] = [];
    const edits: ChatEdit[] = [];
    const suggestions: ChatReference[] = [];
    const noteSuggestions: ChatNote[] = [];
    const actions: string[] = [];
    const usages: UsageEntry[] = [];
    let dropped = 0;
    // The tool steps so far, and who is answering: kept if the turn fails after tools have run.
    const steps: AgentMessage[] = [];
    let source = "";
    let answering: ChatMessage["connection"];
    const placeField = (edit: EditProposal & { reason: string; field: string }) => {
      const editId = id("e");
      const suggestion = placeFieldSuggestion({ from: 0, to: 0, original: edit.original, replacement: edit.replacement, field: edit.field,
        category: "chat", explanation: edit.reason || "Suggested in the chat.", source, chatEditId: editId });
      if ("problem" in suggestion) return suggestion;
      placed.push(suggestion);
      edits.push({ original: edit.original, replacement: edit.replacement, reason: edit.reason, field: edit.field, id: editId, status: "proposed", reported: "proposed" });
      placedHere.current.add(editId);
      return edits.length;
    };
    try {
      const connection = await defaultAIConnection(abort.signal);
      setBusy(connection.name);
      source = `${connection.name}, ${connection.model}`;
      let model = connection.model;
      answering = { id: connection.id, model, name: connection.name };
      const tools = toolRunner(editor, { act, near: where.near, threads, connection, model: () => model, signal: abort.signal,
        notes: async () => sharedNotes.current.shared ? sharedNotes.current.read() : null,
        details: () => details.current,
        readFields: () => { seenFields = fieldsNow(); },
        place: (edit, near) => {
          const editId = id("e");
          const found = editor.isDestroyed ? null : suggestionForEdit(editor, edit, {
            chatEditId: editId, category: "chat", source, explanation: edit.reason || "Suggested in the chat.", near,
          });
          if (!found) {
            // A model without tools names no field: an edit whose text is in the title or abstract goes there.
            for (const { id: fieldId, kind } of manuscriptFields) {
              if (kind !== "plain") continue;
              const inField = placeField({ ...edit, field: fieldId });
              if (typeof inField === "number") return inField;
            }
            return "missing";
          }
          const suggestion = withInlineMarkup(editor, found, details.current.references, details.current.citationStyle);
          if ("problem" in suggestion) return suggestion;
          if (placed.some((other) => suggestion.from < other.to && other.from < suggestion.to)) return "overlaps";
          placed.push(suggestion);
          addAISuggestions(editor, [suggestion]);
          // The card shows the new text as it will read: "Appendix B" rather than the [[Appendix B]] it was written as.
          edits.push({ ...edit, replacement: suggestion.replacement, id: editId, status: "proposed", reported: "proposed" });
          placedHere.current.add(editId);
          return edits.length;
        },
        placeField,
        insert: (addition, after) => {
          const editId = id("e");
          const position = insertionPosition(editor.state.doc, after);
          const suggestion: AISuggestion = { from: position, to: position, original: "", replacement: addition.text, insert: true,
            blocks: addition.blocks, labels: addition.labels, citations: addition.citations, category: "chat",
            explanation: addition.reason || "Suggested in the chat.", source, chatEditId: editId };
          placed.push(suggestion);
          addAISuggestions(editor, [suggestion]);
          placedHere.current.add(editId);
          edits.push({ original: "", replacement: addition.text, reason: addition.reason, id: editId, status: "proposed", reported: "proposed", insert: true,
            preview: { blocks: addition.blocks, labels: addition.labels, citations: addition.citations } });
          return edits.length;
        },
        suggestReference: (reference, reason) => { suggestions.push({ reference, reason, reported: "waiting" }); },
        noteOn: (reference) => sharedNotes.current.on(reference),
        notesShared: () => sharedNotes.current.shared,
        suggestNote: (note) => { noteSuggestions.push({ ...note, id: id("n"), status: "proposed", reported: "proposed" }); },
        did: (action) => { actions.push(action); setActivity(action); } });

      const history = historyOf(conversation);
      let reply = "";
      let sent = "";
      for (let step = 0; ; step++) {
        const allowed = sharedNotes.current.shared;
        const earlier = [...history, ...steps];
        const response = await fetch("/api/ai/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ connectionId: connection.id, language, messages: allowed ? earlier : withoutNotes(earlier), notes: allowed,
            final: step >= maxAgentSteps - 1, plain: plainConnections.has(connection.id),
            // Only a connection without tools reads this, and only before its first tool call.
            ...(step === 0 && { manuscript: plainManuscript(editor, details.current.title, details.current.abstract) }) }),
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
        answering = { id: connection.id, model, name: connection.name };
        if (result.mode === "plain") {
          // The connection cannot use tools: the answer brings its edits with it.
          plainConnections.add(connection.id);
          if (result.fallback) onNotice(`${result.fallback} It answered without reading, commenting or replying, and will for the rest of this session.`);
          for (const edit of result.edits ?? []) if (typeof tools.place(edit, where.near) !== "number") dropped++;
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
        const results: ToolResult[] = [];
        for (const call of calls) {
          if (abort.signal.aborted) throw new DOMException("Stopped", "AbortError");
          const outcome = await tools.run(call);
          results.push({ id: call.id, name: call.name, content: outcome.content, ...(outcome.images && { images: outcome.images }) });
        }
        // The model sees its budget with every result: the step after the last it may take must be an answer.
        const left = maxAgentSteps - 2 - step;
        const last = results[results.length - 1];
        last.content = `${last.content}\n\n[${left > 0 ? `Steps left: ${left}, then you must answer.` : "Answer now: you have no steps left for tools."}]`;
        // A call and its results go in together, so a stopped turn never leaves a call without its result.
        steps.push({ role: "assistant", content: result.text ?? "", toolCalls: calls }, { role: "tool", results });
      }
      dropped += tools.missed();
      seen.current = { blocks: seenBlocks, fields: seenFields };
      setMessages([...withDecidedNotes(reportedEdits(conversation, live, library)), {
        id: id("m"), role: "assistant", content: reply, sent, steps: withoutPictures(steps), edits, dropped, actions, source, ...(suggestions.length && { references: suggestions }), ...(noteSuggestions.length && { notes: noteSuggestions }),
        usage: usages.length ? describeUsage(usageSummary(usages)) : undefined,
        connection: { id: connection.id, model, name: connection.name },
      }]);
      return true;
    } catch (failure) {
      // Once tools have run, a failure keeps what they did: the suggestions, comments and replies stay, and the
      // answer says it stopped early, so the next message carries on from there. A stop asked for undoes them.
      if (!abort.signal.aborted && steps.length && !editor.isDestroyed) {
        const message = failure instanceof Error ? failure.message : "The AI chat failed.";
        const content = `I stopped before finishing: ${message}${actions.length ? " What I did before that stays." : ""}`;
        seen.current = { blocks: seenBlocks, fields: seenFields };
        setMessages([...withDecidedNotes(reportedEdits(conversation, live, library)), {
          id: id("m"), role: "assistant", content,
          sent: sentAnswer(`[This answer stopped early because of an error: ${message}${actions.length ? ` Before that, you did this: ${actions.join("; ")}.` : ""}]`, edits, 0),
          steps: withoutPictures(steps), edits, dropped: 0, actions, source, ...(suggestions.length && { references: suggestions }), ...(noteSuggestions.length && { notes: noteSuggestions }),
          usage: usages.length ? describeUsage(usageSummary(usages)) : undefined,
          connection: answering,
        }]);
        onNotice(`The AI chat stopped early: ${message} What it did so far stays.`);
        if (failure instanceof AICheckError && failure.needsConnection) onNeedsConnection();
        return true;
      }
      // The question goes back to the box, to send again; the model has seen nothing new. Its suggestions go too;
      // comments and replies it already posted stay, and the notice says so.
      if (!editor.isDestroyed && placed.length) {
        const ids = new Set(edits.map(({ id: editId }) => editId));
        removeAISuggestions(editor, ({ chatEditId }) => Boolean(chatEditId && ids.has(chatEditId)));
      }
      setMessages(withDecidedNotes(messages));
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
  }, [editor, messages, chatId, threads, language, act, onNotice, onNeedsConnection, withDecidedNotes]);

  const stop = useCallback(() => controller.current?.abort(), []);

  /** Takes this conversation's suggestions still waiting out of the text; those of other chats stay. */
  const removeWaiting = useCallback(() => {
    if (!editor) return;
    const ids = new Set(messages.flatMap(({ edits }) => edits?.map(({ id: editId }) => editId) ?? []));
    removeAISuggestions(editor, ({ chatEditId }) => Boolean(chatEditId && ids.has(chatEditId)));
  }, [editor, messages]);

  const clear = useCallback(() => {
    saveNow.current?.();
    opened.current = [];
    seen.current = null;
    setChatId(null);
    setMessages([]);
    setError("");
  }, []);

  /** Leaves this conversation, saved, for an empty one: its suggestions still waiting in the text go. */
  const newChat = useCallback(() => {
    controller.current?.abort();
    removeWaiting();
    clear();
  }, [removeWaiting, clear]);

  /**
   * An empty conversation for a panel that opens. Closing and opening the panel is not a decision about the last one:
   * its suggestions stay in the text, and an answer still being written is shown rather than stopped.
   */
  const startFresh = useCallback(() => {
    if (!controller.current) clear();
  }, [clear]);

  /** Reopens a saved chat to carry on with it. Its edits are suggestions in the text only if they still wait there. */
  const openChat = useCallback(async (chatToOpen: string) => {
    if (chatToOpen === chatId) return;
    try {
      const saved = await loadChat(chatToOpen);
      controller.current?.abort();
      saveNow.current?.();
      removeWaiting();
      const stored = saved.messages as ChatMessage[];
      // What the author did with its edits while another chat was open.
      const missed = ({ id: editId, status }: ChatEdit) => (decided.current.get(editId) ?? status) !== status;
      const loaded = withDecidedNotes(stored.map((message) => message.edits?.some(missed)
        ? { ...message, edits: message.edits.map((edit) => ({ ...edit, status: decided.current.get(edit.id) ?? edit.status })) } : message));
      // Unchanged, it needs no saving.
      opened.current = loaded.some((message, index) => message !== stored[index]) ? [] : loaded;
      seen.current = null;
      created.current = saved.created;
      setChatId(saved.id);
      setMessages(loaded);
      setError("");
    } catch (failure) {
      onNotice(failure instanceof Error ? failure.message : "That chat could not be opened.");
    }
  }, [chatId, removeWaiting, onNotice, withDecidedNotes]);

  const deleteChat = useCallback(async (chatToDelete: string) => {
    try {
      await removeSavedChat(chatToDelete);
      if (chatToDelete === chatId) newChat();
      await refreshChats();
    } catch (failure) {
      onNotice(failure instanceof Error ? failure.message : "That chat could not be deleted.");
    }
  }, [chatId, newChat, refreshChats, onNotice]);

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

  /** Leaves suggested papers out of the library. Not while an answer is being written, which would undo it. */
  const ignoreReference = useCallback((message: ChatMessage, referenceId: string) => {
    if (controller.current) return;
    setMessages((list) => list.map((other) => other.id !== message.id ? other : { ...other,
      references: other.references?.map((entry) => entry.reference.id === referenceId ? { ...entry, ignored: true as const } : entry) }));
  }, []);

  const decideNote = useCallback((noteId: string, status: "accepted" | "ignored") => {
    decidedNotes.current.set(noteId, status);
    setMessages(withDecidedNotes);
  }, [withDecidedNotes]);

  /** Whether an edit was placed in the text since the page opened, rather than in a chat saved earlier. */
  const wasPlaced = useCallback((editId: string) => placedHere.current.has(editId), []);

  return { messages, busy, activity, error, estimate, send, stop, newChat, startFresh, chatId, chats, refreshChats, openChat, deleteChat, waiting, acceptAll, ignoreAll,
    addAsComment, wasPlaced, ignoreReference, decideNote };
}

export type AIChat = ReturnType<typeof useAIChat>;
