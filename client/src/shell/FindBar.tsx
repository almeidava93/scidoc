import { closeHistory } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import { type Editor, useEditorState } from "@tiptap/react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { findKey, setFind } from "./find.ts";
import { Icon } from "./Icon.tsx";

/** Docs-style find and replace bar (Ctrl+F, Ctrl+H) that highlights every match in the manuscript. */
export function FindBar({ editor, replace: startWithReplace, onClose }: { editor: Editor; replace: boolean; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(() => {
    const { from, to, empty } = editor.state.selection;
    const selected = empty ? "" : editor.state.doc.textBetween(from, to, " ");
    return selected.length <= 80 && !selected.includes("\n") ? selected : "";
  });
  const [replacement, setReplacement] = useState("");
  const [showReplace, setShowReplace] = useState(startWithReplace);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const state = useEditorState({ editor, selector: ({ editor }) => {
    const find = findKey.getState(editor.state);
    return { count: find?.matches.length ?? 0, current: find?.current ?? -1 };
  } });

  useEffect(() => { setShowReplace((shown) => shown || startWithReplace); input.current?.focus(); input.current?.select(); }, [startWithReplace]);

  useEffect(() => {
    editor.view.dispatch(setFind(editor.state.tr, { query, caseSensitive, wholeWord, current: 0 }));
  }, [editor, query, caseSensitive, wholeWord]);

  // ProseMirror only scrolls to the selection when the editor has focus, and focus stays in this bar,
  // so bring the current match to the middle of the page whenever it changes (also while typing).
  const matchStart = useEditorState({ editor, selector: ({ editor }) => {
    const find = findKey.getState(editor.state);
    return find?.matches[find.current]?.from ?? null;
  } });
  useEffect(() => {
    if (matchStart === null) return;
    const { node } = editor.view.domAtPos(matchStart);
    const element = node instanceof Element ? node : node.parentElement;
    const current = editor.view.dom.querySelector(".find-match.current") ?? element;
    current?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [editor, matchStart]);

  useEffect(() => () => {
    if (!editor.isDestroyed) editor.view.dispatch(setFind(editor.state.tr, { query: "" }));
  }, [editor]);

  function select(index: number) {
    const find = findKey.getState(editor.state);
    if (!find?.matches.length) return;
    const current = (index + find.matches.length) % find.matches.length;
    const match = find.matches[current];
    if (!match) return;
    const transaction = setFind(editor.state.tr, { current })
      .setSelection(TextSelection.create(editor.state.doc, match.from, match.to));
    editor.view.dispatch(transaction);
  }

  function go(step: 1 | -1) {
    select((findKey.getState(editor.state)?.current ?? -1) + step);
  }

  function replaceCurrent() {
    const find = findKey.getState(editor.state);
    const match = find?.matches[find.current];
    if (!find || !match) return;
    editor.view.dispatch(editor.state.tr.insertText(replacement, match.from, match.to));
    select(find.current);
  }

  function replaceAll() {
    const find = findKey.getState(editor.state);
    if (!find?.matches.length) return;
    // Replace all is one undo step of its own, never merged with the typing before it.
    const transaction = closeHistory(editor.state.tr);
    for (const match of [...find.matches].reverse()) transaction.insertText(replacement, match.from, match.to);
    editor.view.dispatch(transaction);
    // The buttons disable once nothing matches, so keep focus in the bar for Escape and further searches.
    input.current?.focus();
  }

  function close() {
    onClose();
    editor.commands.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") { event.preventDefault(); close(); }
    if (event.key === "Enter" && event.currentTarget === input.current) { event.preventDefault(); go(event.shiftKey ? -1 : 1); }
  }

  const status = !query ? "" : state.count === 0 ? "No results" : `${state.current + 1} of ${state.count}`;

  return (
    <search className="find-bar" aria-label="Find and replace" onKeyDown={onKeyDown}>
      <div className="find-row">
        <button type="button" className="icon-button find-toggle" aria-label={showReplace ? "Hide replace" : "Show replace"}
          aria-expanded={showReplace} onClick={() => setShowReplace(!showReplace)}>
          <Icon name={showReplace ? "chevronDown" : "chevronRight"} size={14} />
        </button>
        <input ref={input} aria-label="Find" placeholder={editor.schema.nodes.appendix ? "Find in manuscript" : "Find in this note"} value={query} onKeyDown={onKeyDown}
          onChange={(event) => setQuery(event.target.value)} />
        <output className="find-count" aria-live="polite">{status}</output>
        <button type="button" className="icon-button" aria-label="Previous match" disabled={!state.count} onClick={() => go(-1)}><Icon name="chevronUp" size={16} /></button>
        <button type="button" className="icon-button" aria-label="Next match" disabled={!state.count} onClick={() => go(1)}><Icon name="chevronDown" size={16} /></button>
        <button type="button" className="find-option" aria-pressed={caseSensitive} title="Match case" aria-label="Match case"
          onClick={() => setCaseSensitive(!caseSensitive)}>Aa</button>
        <button type="button" className="find-option" aria-pressed={wholeWord} title="Whole words only" aria-label="Whole words only"
          onClick={() => setWholeWord(!wholeWord)}>ab</button>
        <button type="button" className="icon-button" aria-label="Close find" onClick={close}><Icon name="close" size={14} /></button>
      </div>
      {showReplace && <div className="find-row replace-row">
        <input aria-label="Replace with" placeholder="Replace with" value={replacement} onChange={(event) => setReplacement(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); replaceCurrent(); } }} />
        <button type="button" disabled={!state.count} onClick={replaceCurrent}>Replace</button>
        <button type="button" disabled={!state.count} onClick={replaceAll}>Replace all</button>
      </div>}
    </search>
  );
}
