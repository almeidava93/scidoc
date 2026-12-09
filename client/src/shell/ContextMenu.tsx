import type { Editor } from "@tiptap/react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { type MenuItem, mod } from "./MenuBar.tsx";
import { acceptAISuggestion, type AISuggestion, aiSuggestionAt, ignoreAISuggestion } from "./aiCheck.ts";
import { addToDictionary, applySuggestion, ignoreIssue, type Issue, issueAt } from "./proofing.ts";

type Actions = {
  openLink: () => void; addComment: () => void; openReferences: () => void; onNotice: (message: string) => void;
  /** Absent while a check runs. */
  checkWithAI?: () => void;
};
type Position = { x: number; y: number; issue?: Issue; suggestion?: AISuggestion };

function inTable(editor: Editor) {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth--) if ($from.node(depth).type.name === "table") return true;
  return false;
}

async function paste(editor: Editor, onNotice: (message: string) => void) {
  try {
    // Prefer formatted text so a pasted paragraph keeps its emphasis and links, as Ctrl+V would.
    for (const item of await navigator.clipboard.read()) {
      if (item.types.includes("text/html")) {
        editor.view.pasteHTML(await (await item.getType("text/html")).text());
        return;
      }
    }
    editor.view.pasteText(await navigator.clipboard.readText());
  } catch {
    onNotice(`The browser did not allow pasting from this menu. Press ${mod}V to paste.`);
  }
}

/** The menu items for the cursor or selection, like Word's and Google Docs' right-click menu. */
function itemsFor(editor: Editor, actions: Actions, issue?: Issue, suggestion?: AISuggestion): MenuItem[] {
  const empty = editor.state.selection.empty;
  const chain = () => editor.chain().focus();
  const clipboard = (command: "cut" | "copy") => () => {
    editor.view.focus();
    if (!document.execCommand(command)) actions.onNotice(`Press ${mod}${command === "cut" ? "X" : "C"} to ${command}.`);
  };
  const items: MenuItem[] = suggestion ? [
    { heading: suggestion.explanation, note: true },
    { label: suggestion.replacement.replaceAll("\uFFFC", "…") ? `Change to “${suggestion.replacement.replaceAll("\uFFFC", "…")}”` : `Remove “${suggestion.original}”`,
      onSelect: () => acceptAISuggestion(editor, suggestion) },
    { label: "Ignore", onSelect: () => ignoreAISuggestion(editor, suggestion) },
    { heading: `Suggested by ${suggestion.source}`, note: true },
    { separator: true },
  ] : issue ? [
    // Suggestions come first, as in Word and Google Docs.
    { heading: issue.message, note: true },
    ...issue.suggestions.map((replacement) => ({ label: replacement || `Remove “${issue.problem}”`, onSelect: () => applySuggestion(editor, issue, replacement) })),
    ...(issue.suggestions.length ? [] : [{ label: "No suggestions", disabled: true, onSelect: () => {} }]),
    { label: "Ignore", onSelect: () => ignoreIssue(editor, issue) },
    ...(issue.kind === "spelling" ? [{ label: `Add “${issue.problem}” to dictionary`, onSelect: () => addToDictionary(editor, issue.problem) }] : []),
    { separator: true },
  ] : [];
  items.push(
    { label: "Cut", shortcut: `${mod}X`, disabled: empty, onSelect: clipboard("cut") },
    { label: "Copy", shortcut: `${mod}C`, disabled: empty, onSelect: clipboard("copy") },
    { label: "Paste", shortcut: `${mod}V`, onSelect: () => void paste(editor, actions.onNotice) },
    { separator: true },
    { label: editor.isActive("link") ? "Edit link…" : "Link…", shortcut: `${mod}K`, onSelect: actions.openLink },
    { label: "Comment", shortcut: `${mod}Alt+M`, disabled: empty, onSelect: actions.addComment },
    { label: "Cite…", onSelect: () => { editor.commands.setTextSelection(editor.state.selection.to); actions.openReferences(); } },
  );
  if (!empty && actions.checkWithAI) items.push({ label: "Check with AI", onSelect: actions.checkWithAI });
  if (inTable(editor)) {
    const can = editor.can();
    items.push({ separator: true }, { heading: "Table" },
      { label: "Insert row above", onSelect: () => chain().addRowBefore().run() },
      { label: "Insert row below", onSelect: () => chain().addRowAfter().run() },
      { label: "Insert column left", onSelect: () => chain().addColumnBefore().run() },
      { label: "Insert column right", onSelect: () => chain().addColumnAfter().run() },
      { label: "Delete row", disabled: !can.deleteRow(), onSelect: () => chain().deleteRow().run() },
      { label: "Delete column", disabled: !can.deleteColumn(), onSelect: () => chain().deleteColumn().run() },
      { label: "Delete table", onSelect: () => chain().deleteTable().run() });
  }
  items.push({ separator: true }, { label: "Clear formatting", shortcut: `${mod}\\`, disabled: empty, onSelect: () => chain().unsetAllMarks().run() });
  return items;
}

/**
 * A right-click menu in the manuscript. Right-clicking outside the selection moves the cursor there first.
 * On a spelling or grammar issue it starts with the suggestions. Shift+right-click opens the browser's own menu.
 */
export function EditorContextMenu({ editor, ...actions }: { editor: Editor } & Actions) {
  const [position, setPosition] = useState<Position | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  useEffect(() => {
    const dom = editor.view.dom;
    function open(event: MouseEvent) {
      if (event.shiftKey || !editor.isEditable) return;
      event.preventDefault();
      const target = editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
      const { from, to } = editor.state.selection;
      if (target && (target.pos < from || target.pos > to)) editor.commands.setTextSelection(target.pos);
      // An AI suggestion takes the menu over a spelling or grammar issue at the same place.
      const suggestion = target ? aiSuggestionAt(editor.state, target.pos) : undefined;
      const issue = target && !suggestion ? issueAt(editor.state, target.pos) : undefined;
      setPosition({ x: event.clientX, y: event.clientY, issue, suggestion });
    }
    dom.addEventListener("contextmenu", open);
    return () => dom.removeEventListener("contextmenu", open);
  }, [editor]);

  useEffect(() => {
    if (!position) return;
    const element = menu.current;
    if (element) {
      // Keep the menu inside the window, opening upward or leftward near the edges.
      const box = element.getBoundingClientRect();
      element.style.left = `${Math.max(4, Math.min(position.x, window.innerWidth - box.width - 4))}px`;
      element.style.top = `${Math.max(4, position.y + box.height > window.innerHeight ? position.y - box.height : position.y)}px`;
      element.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus({ preventScroll: true });
    }
    const close = (event: Event) => { if (!menu.current?.contains(event.target as Node)) setPosition(null); };
    const closeNow = () => setPosition(null);
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("resize", closeNow);
    window.addEventListener("blur", closeNow);
    // Close when the reader scrolls, but not when the editor scrolls the cursor into view as the menu opens.
    window.addEventListener("wheel", closeNow, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("resize", closeNow);
      window.removeEventListener("blur", closeNow);
      window.removeEventListener("wheel", closeNow);
    };
  }, [position]);

  if (!position) return null;
  const items = itemsFor(editor, actionsRef.current, position.issue, position.suggestion);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const enabled = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? [])];
    const index = enabled.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown") { event.preventDefault(); enabled[(index + 1) % enabled.length]?.focus(); }
    if (event.key === "ArrowUp") { event.preventDefault(); enabled[(index - 1 + enabled.length) % enabled.length]?.focus(); }
    if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); setPosition(null); editor.view.focus(); }
  }

  return (
    // A menu about a suggestion or an issue has a fixed width, so long explanations and replacements wrap.
    <div ref={menu} className={`menu-popup context-menu${position.suggestion || position.issue ? " has-note" : ""}`} role="menu"
      aria-label={position.suggestion ? `AI suggestion: ${position.suggestion.explanation}`
        : position.issue ? `${position.issue.kind === "spelling" ? "Spelling" : "Grammar"}: ${position.issue.message}` : "Editing actions"} style={{ left: position.x, top: position.y }}
      onKeyDown={onKeyDown} onContextMenu={(event) => event.preventDefault()}>
      {items.map((item, position) => {
        const previous = items[position - 1];
        if ("separator" in item) return <hr key={`after-${previous && "label" in previous ? previous.label : "start"}`} className="menu-separator" />;
        if ("heading" in item) return <div key={item.heading} className={`menu-heading${item.note ? " menu-note" : ""}`} aria-hidden="true">{item.heading}</div>;
        return (
          <button key={item.label} type="button" tabIndex={-1} role="menuitem" aria-disabled={item.disabled || undefined}
            // Keep the editor's selection while clicking, so Cut and Copy act on it.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (item.disabled) return;
              setPosition(null);
              item.onSelect();
            }}>
            <span className="menu-check" />
            <span className="menu-label">{item.label}</span>
            {item.shortcut && <kbd>{item.shortcut}</kbd>}
          </button>
        );
      })}
      <div className="menu-heading context-menu-hint" aria-hidden="true">Shift+right-click for the browser menu</div>
    </div>
  );
}
