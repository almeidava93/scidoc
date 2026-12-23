import { type Editor, useEditorState } from "@tiptap/react";
import type { Node } from "@tiptap/pm/model";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CommentAction, CommentThread } from "../../../shared/comments.ts";
import type { CitationItem, CitationStyle, Reference } from "../../../shared/manuscript.ts";
import type { CitationTarget } from "../CitationNode.tsx";
import { referenceInfo, referenceLabel } from "../references.ts";
import { type AISuggestion, acceptAISuggestion, aiSuggestionsKey, ignoreAISuggestion, listAISuggestions, showAISuggestion } from "./aiCheck.ts";
import { type AIReplies, type PendingThread, ThreadCard } from "./CommentsUI.tsx";
import { anchorPositions } from "./comments.ts";
import { Icon } from "./Icon.tsx";
import { type DocumentStyle, marginsOf, papers } from "../../../shared/document-style.ts";
import { cardGap, stackCards } from "./margin.ts";
import type { MarginKind, ViewPreferences } from "./preferences.ts";

/** The margin with its gaps, in pixels: as `.margin-open` in styles.css. */
const marginSpace = 304;

/** The width of the page beside the margin before zoom, in pixels: its paper's when the document has a style. */
export function pageBesideMargin(pageless: boolean, style?: DocumentStyle) {
  if (!style) return pageless ? 800 : 704;
  const paper = papers[style.paper].width * 96 / 25.4;
  // Without a page, only the lines keep the paper's width, with 32px on each side.
  return Math.round(pageless ? paper - 2 * marginsOf(style).sides * 96 / 2.54 + 64 : paper);
}

/** Whether the canvas has room for the margin beside a page this wide. */
export function useMarginFits(canvas: HTMLElement | null, pageWidth: number) {
  const [fits, setFits] = useState(false);
  useLayoutEffect(() => {
    if (!canvas) return;
    const measure = () => setFits(canvas.clientWidth >= pageWidth + marginSpace);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [canvas, pageWidth]);
  return fits;
}

const kinds: { kind: MarginKind; label: string; title: string }[] = [
  { kind: "comments", label: "Comments", title: "comments in the margin" },
  { kind: "references", label: "References", title: "references in the margin" },
  { kind: "assistant", label: "Assistant", title: "AI suggestions in the margin" },
];

/** What shows in the margin: each kind can be hidden to read without it. */
export function MarginFilters({ editor, threads, shown, onChange }: {
  editor: Editor; threads: CommentThread[]; shown: ViewPreferences["margin"]; onChange: (margin: ViewPreferences["margin"]) => void;
}) {
  const { cited, suggested } = useEditorState({ editor, selector: ({ editor }) => {
    const ids = new Set<string>();
    editor.state.doc.descendants((node) => {
      if (node.type.name === "citation") for (const { referenceId } of node.attrs.items as CitationItem[]) ids.add(referenceId);
    });
    return { cited: ids.size, suggested: listAISuggestions(editor.state).filter(({ field }) => !field).length };
  } });
  const counts = { comments: threads.filter(({ resolved }) => !resolved).length, references: cited, assistant: suggested };
  return (
    <fieldset className="margin-filters">
      <legend className="visually-hidden">Show in the margin</legend>
      {kinds.map(({ kind, label, title }) => (
        <button key={kind} type="button" data-kind={kind} className={shown[kind] ? "is-shown" : undefined} aria-label={`Margin: ${label} ${counts[kind]}`} aria-pressed={shown[kind]} title={`${shown[kind] ? "Hide" : "Show"} ${title}`}
          onClick={() => onChange({ ...shown, [kind]: !shown[kind] })}>
          {label} {counts[kind]}
        </button>
      ))}
    </fieldset>
  );
}

const numericStyles = new Set<CitationStyle>(["vancouver", "american-medical-association", "ieee", "nature", "american-chemical-society"]);

type Mention = { pos: number; node: Node; id: string; number: number };

/** Where each reference is first cited, gathered by paragraph: later citations of it add nothing to read. */
function firstMentions(doc: Node) {
  const seen = new Set<string>();
  const groups = new Map<Node, Mention[]>();
  doc.descendants((node, pos, parent) => {
    if (node.type.name !== "citation" || !parent) return;
    for (const { referenceId } of node.attrs.items as CitationItem[]) {
      if (seen.has(referenceId)) continue;
      seen.add(referenceId);
      groups.set(parent, [...groups.get(parent) ?? [], { pos, node, id: referenceId, number: seen.size }]);
    }
  });
  return [...groups.values()];
}

const readable = (text: string) => text.replaceAll("\uFFFC", "…");

function SuggestionCard({ editor, suggestion }: { editor: Editor; suggestion: AISuggestion & { id: string } }) {
  return (
    <section className="margin-suggestion" aria-label={`AI suggestion: ${suggestion.explanation || "edit"}`}>
      <p className="margin-suggestion-title"><Icon name="sparkle" size={15} />{suggestion.insert ? "Suggested addition" : "Suggested edit"}</p>
      {!suggestion.insert && <button type="button" className="ai-suggestion-change" title="Show in the text" onClick={() => showAISuggestion(editor, suggestion)}>
        <del>{readable(suggestion.original)}</del>
        {suggestion.replacement ? <ins>{readable(suggestion.replacement)}</ins> : <span className="ai-removal">Remove</span>}
      </button>}
      {suggestion.explanation && <p className="margin-suggestion-why">{suggestion.explanation}</p>}
      <div className="margin-actions">
        <button type="button" className="margin-accept" onClick={() => acceptAISuggestion(editor, suggestion)}>Accept</button>
        <button type="button" onClick={() => ignoreAISuggestion(editor, suggestion)}>Ignore</button>
      </div>
    </section>
  );
}

/** One card's place in the margin. It is handed over once, not on every render, so watching its size can settle. */
function MarginSlot({ id, top, keep, children }: { id: string; top: number; keep: (id: string, element: HTMLElement | null) => void; children: ReactNode }) {
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    keep(id, element.current);
    return () => keep(id, null);
  }, [id, keep]);
  return <div className="margin-slot" ref={element} style={{ top }}>{children}</div>;
}

/**
 * The margin: comments, the references cited and the AI's suggestions, each beside the text it is about. It shows
 * where the page leaves room; in a narrower window the panels hold the same things.
 */
export function MarginRail({ editor, canvas, fits, shown, threads, pending, active, act, onActivate, onDelete, newThread, ai, references, citationStyle, onEditCitation, filters }: {
  editor: Editor; canvas: HTMLElement; fits: boolean; shown: ViewPreferences["margin"]; threads: CommentThread[]; pending: PendingThread | null;
  active: string | null; act: (action: CommentAction) => Promise<boolean>; onActivate: (id: string) => void; onDelete: (thread: CommentThread) => void;
  newThread: ReactNode; ai?: AIReplies; references: Reference[]; citationStyle: CitationStyle; onEditCitation: (target: CitationTarget) => void;
  /** The buttons at the margin's top that say what it shows. */
  filters: ReactNode;
}) {
  const { doc, suggestions } = useEditorState({ editor, selector: ({ editor }) => ({ doc: editor.state.doc, suggestions: aiSuggestionsKey.getState(editor.state) }),
    equalityFn: (a, b) => a?.doc === b?.doc && a?.suggestions === b?.suggestions });
  const library = useMemo(() => new Map(references.map((reference) => [reference.id, reference])), [references]);
  const cards = useRef(new Map<string, HTMLElement>());
  const top = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<{ left: number; tops: Map<string, number> }>({ left: 0, tops: new Map() });
  const [tick, setTick] = useState(0);
  // Cards grow when a reply arrives, which moves the cards below them.
  const resizes = useRef<ResizeObserver | null>(null);
  const keepCard = useCallback((id: string, element: HTMLElement | null) => {
    const previous = cards.current.get(id);
    if (previous) resizes.current?.unobserve(previous);
    if (element) { cards.current.set(id, element); resizes.current?.observe(element); } else cards.current.delete(id);
  }, []);

  const items = useMemo(() => {
    if (!fits) return [];
    const list: { id: string; pos: number; render: () => ReactNode }[] = [];
    if (shown.comments) {
      const positions = anchorPositions(doc);
      if (pending) list.push({ id: pending.threadId, pos: positions.get(pending.threadId) ?? 0, render: () => newThread });
      for (const thread of threads) {
        const pos = positions.get(thread.id);
        if (thread.resolved || pos === undefined || thread.id === pending?.threadId) continue;
        list.push({ id: thread.id, pos, render: () => <ThreadCard thread={thread} act={act} active={active === thread.id} ai={ai}
          onActivate={() => onActivate(thread.id)} onDelete={() => onDelete(thread)} /> });
      }
    }
    if (shown.references) for (const group of firstMentions(doc)) {
      list.push({ id: `references-${group[0].id}`, pos: group[0].pos, render: () => (
        <ul className="margin-references" aria-label="References cited here">
          {group.map(({ id, number, node }) => {
            const reference = library.get(id);
            // The citation may move before it is changed, so its place is looked up when needed.
            const getPos = () => {
              let found: number | undefined;
              editor.state.doc.descendants((candidate, at) => { if (candidate === node) found = at; return found === undefined; });
              return found;
            };
            return <li key={id}><button type="button" title={reference ? `${referenceInfo(reference).title}. Click to change the citation.` : undefined}
              onClick={() => onEditCitation({ getPos, node })}>
              {numericStyles.has(citationStyle) && <span className="margin-reference-number">{number}</span>}
              <span className="margin-reference-text">{reference
                ? <><strong>{referenceLabel(reference)}</strong> {referenceInfo(reference).title}</>
                : <span className="missing-reference">Missing from the library: {id}</span>}</span>
            </button></li>;
          })}
        </ul>) });
    }
    // A suggestion a comment made shows in that comment's card.
    if (shown.assistant && suggestions) for (const suggestion of listAISuggestions(editor.state)) {
      if (suggestion.field || (suggestion.threadId && shown.comments)) continue;
      list.push({ id: `suggestion-${suggestion.id}`, pos: suggestion.from, render: () => <SuggestionCard editor={editor} suggestion={suggestion} /> });
    }
    return list.sort((a, b) => a.pos - b.pos);
  }, [fits, shown, doc, suggestions, threads, pending, active, act, ai, newThread, onActivate, onDelete, library, citationStyle, onEditCitation, editor]);

  useEffect(() => {
    const bump = () => setTick((value) => value + 1);
    const observer = new ResizeObserver(bump);
    const page = canvas.querySelector(".page");
    if (page) observer.observe(page);
    observer.observe(canvas);
    for (const card of cards.current.values()) observer.observe(card);
    resizes.current = observer;
    return () => { observer.disconnect(); resizes.current = null; };
  }, [canvas]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick measures again after the page or a card changes size.
  useLayoutEffect(() => {
    const page = canvas.querySelector(".page");
    if (!page || !fits || editor.isDestroyed) return;
    const box = canvas.getBoundingClientRect();
    const left = page.getBoundingClientRect().right - box.left + canvas.scrollLeft;
    const size = editor.state.doc.content.size;
    const placed = items.map(({ id, pos }) => ({
      id,
      top: editor.view.coordsAtPos(Math.min(pos + 1, size)).top - box.top + canvas.scrollTop - 2,
      height: cards.current.get(id)?.offsetHeight ?? 96,
    })).sort((a, b) => a.top - b.top);
    const floor = top.current ? top.current.offsetTop + top.current.offsetHeight + cardGap : 0;
    const tops = stackCards(placed, pending?.threadId ?? active, floor);
    setLayout((previous) => previous.left === left && previous.tops.size === tops.size && [...tops].every(([id, top]) => previous.tops.get(id) === top)
      ? previous : { left, tops });
  }, [canvas, editor, items, fits, pending, active, tick]);

  return (
    <aside className="margin-rail" aria-label="Margin" hidden={!fits} style={{ left: layout.left }}>
      <div className="margin-top" ref={top}>{filters}</div>
      {items.map(({ id, render }) => (
        <MarginSlot key={id} id={id} top={layout.tops.get(id) ?? 0} keep={keepCard}>{render()}</MarginSlot>
      ))}
    </aside>
  );
}
