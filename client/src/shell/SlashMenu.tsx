import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { type Editor, useEditorState } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "./Icon.tsx";
import { insertAppendix } from "../structure.ts";
import { editInlineMath, insertFootnote } from "./scientific.tsx";

type Range = { from: number; to: number };
type Storage = { onKeyDown: ((event: KeyboardEvent) => boolean) | null; dismissed: number | null };

/** Routes keys to the open slash menu and remembers a menu dismissed with Escape. */
export const SlashCommands = Extension.create<object, Storage>({
  name: "slashCommands",
  addStorage: () => ({ onKeyDown: null, dismissed: null }),
  addProseMirrorPlugins() {
    const storage = this.storage;
    return [new Plugin({
      key: new PluginKey("slashCommands"),
      props: { handleKeyDown: (_, event) => storage.onKeyDown?.(event) ?? false },
    })];
  },
});

function slashStorage(editor: Editor) {
  return (editor.storage as unknown as Record<string, Storage>).slashCommands;
}

export function slashMatch(editor: Editor): (Range & { query: string }) | null {
  const { selection } = editor.state;
  const { $from } = selection;
  if (!selection.empty || !editor.isEditable || !["paragraph", "heading"].includes($from.parent.type.name)) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
  const match = /(?:^|\s)\/([\p{L}\p{N}-]{0,24})$/u.exec(before);
  if (!match) return null;
  const from = $from.pos - match[1].length - 1;
  if (slashStorage(editor)?.dismissed === from) return null;
  return { from, to: $from.pos, query: match[1].toLowerCase() };
}

export type SlashActions = { openFigure: () => void; openReferences: () => void; openLink: () => void; openSymbols: () => void };
type Command = { title: string; description: string; icon: IconName; keywords: string; run: (editor: Editor, range: Range, actions: SlashActions) => void };

const deleted = (editor: Editor, range: Range) => editor.chain().focus().deleteRange(range);

export const slashCommands: Command[] = [
  { title: "Body text", description: "Plain paragraph", icon: "paragraph", keywords: "text paragraph normal",
    run: (editor, range) => deleted(editor, range).setParagraph().run() },
  ...([1, 2, 3] as const).map((level): Command => ({
    title: `Heading ${level}`, description: level === 1 ? "Numbered section" : `Level ${level} subsection`, icon: "heading",
    keywords: `h${level} heading section title`, run: (editor, range) => deleted(editor, range).setHeading({ level }).run(),
  })),
  { title: "Bulleted list", description: "Unordered list", icon: "bullets", keywords: "bullet list ul unordered",
    run: (editor, range) => deleted(editor, range).toggleBulletList().run() },
  { title: "Numbered list", description: "Ordered list", icon: "numbered", keywords: "numbered ordered list ol",
    run: (editor, range) => deleted(editor, range).toggleOrderedList().run() },
  { title: "Quote", description: "Block quotation", icon: "quote", keywords: "quote blockquote citation",
    run: (editor, range) => deleted(editor, range).toggleBlockquote().run() },
  { title: "Citation", description: "Cite references from the library", icon: "references", keywords: "cite citation reference bibliography",
    run: (editor, range, actions) => { deleted(editor, range).run(); actions.openReferences(); } },
  { title: "Equation", description: "Numbered display equation", icon: "equation", keywords: "equation math latex formula",
    run: (editor, range) => deleted(editor, range).insertContent({ type: "equation" }).run() },
  { title: "Inline math", description: "Formula inside a sentence", icon: "sigma", keywords: "math inline formula latex katex",
    run: (editor, range) => { deleted(editor, range).run(); editInlineMath(); } },
  { title: "Footnote", description: "Note at the bottom of the page", icon: "footnote", keywords: "footnote note",
    run: (editor, range) => { deleted(editor, range).run(); insertFootnote(editor); } },
  { title: "Table", description: "Numbered table with a caption", icon: "table", keywords: "table grid",
    run: (editor, range) => deleted(editor, range).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { title: "Figure", description: "Upload an image with a caption", icon: "figure", keywords: "figure image picture photo",
    run: (editor, range, actions) => { deleted(editor, range).run(); actions.openFigure(); } },
  { title: "Link", description: "Link to a web page", icon: "link", keywords: "link url hyperlink",
    run: (editor, range, actions) => { deleted(editor, range).run(); actions.openLink(); } },
  { title: "Special character", description: "Greek letters, math, and units", icon: "omega", keywords: "symbol special character greek math unit",
    run: (editor, range, actions) => { deleted(editor, range).run(); actions.openSymbols(); } },
  { title: "Code block", description: "Preformatted code", icon: "code", keywords: "code block pre",
    run: (editor, range) => deleted(editor, range).setCodeBlock().run() },
  { title: "Horizontal line", description: "Separator", icon: "minus", keywords: "divider rule line hr separator",
    run: (editor, range) => deleted(editor, range).setHorizontalRule().run() },
  { title: "Appendix", description: "Lettered sections after the references", icon: "outline", keywords: "appendix supplementary supplement annex",
    run: (editor, range) => { deleted(editor, range).run(); insertAppendix(editor); } },
];

export function filterSlashCommands(query: string) {
  if (!query) return slashCommands;
  return slashCommands.filter(({ title, keywords }) => `${title} ${keywords}`.toLowerCase().split(/\s+/u).some((word) => word.startsWith(query))
    || title.toLowerCase().includes(query));
}

/** Notion-style block menu: type / at the start of a word to insert blocks without leaving the keyboard. */
export function SlashMenu({ editor, actions }: { editor: Editor; actions: SlashActions }) {
  const match = useEditorState({
    editor,
    selector: ({ editor }) => slashMatch(editor),
    equalityFn: (a, b) => a?.from === b?.from && a?.to === b?.to && a?.query === b?.query,
  });
  // A reference note has no appendix.
  const items = match ? filterSlashCommands(match.query).filter(({ title }) => title !== "Appendix" || editor.schema.nodes.appendix) : [];
  // The highlighted item resets whenever the query changes.
  const menuKey = match ? `${match.from}:${match.query}` : "";
  const [selection, setSelection] = useState({ key: "", index: 0 });
  const active = selection.key === menuKey ? selection.index : 0;
  const setActive = (update: (index: number) => number) => setSelection({ key: menuKey, index: update(active) });
  const open = Boolean(match && items.length);

  const latest = useRef({ open, match, items, active, setActive, actions });
  latest.current = { open, match, items, active, setActive, actions };

  useEffect(() => {
    const storage = slashStorage(editor);
    if (!storage) return;
    storage.onKeyDown = (event) => {
      const { open, match, items, active, setActive, actions } = latest.current;
      if (!open || !match) return false;
      if (event.key === "ArrowDown") { setActive((index) => (index + 1) % items.length); return true; }
      if (event.key === "ArrowUp") { setActive((index) => (index - 1 + items.length) % items.length); return true; }
      if (event.key === "Enter" || event.key === "Tab") { items[active]?.run(editor, match, actions); return true; }
      if (event.key === "Escape") { storage.dismissed = match.from; editor.view.dispatch(editor.state.tr); return true; }
      return false;
    };
    return () => { storage.onKeyDown = null; };
  }, [editor]);

  useEffect(() => {
    const storage = slashStorage(editor);
    if (storage && match === null && storage.dismissed !== null && !editor.state.doc.textBetween(
      Math.max(0, storage.dismissed), Math.min(editor.state.doc.content.size, storage.dismissed + 1)).startsWith("/")) {
      storage.dismissed = null;
    }
  });

  if (!open || !match) return null;
  const coords = editor.view.coordsAtPos(match.from);
  const left = Math.min(coords.left, window.innerWidth - 300);
  // Open below the caret, or above it when the bottom of the window is too close.
  const position = coords.bottom + 326 > window.innerHeight && coords.top > window.innerHeight / 2
    ? { bottom: window.innerHeight - coords.top + 6, left, maxHeight: Math.min(320, coords.top - 14) }
    : { top: coords.bottom + 6, left };

  return (
    <div className="slash-menu" role="listbox" aria-label="Insert block" style={position}
      onMouseDown={(event) => event.preventDefault()}>
      {items.map((item, index) => (
        <div key={item.title} role="option" aria-selected={index === active} className="slash-item" tabIndex={-1}
          onMouseEnter={() => setActive(() => index)} onClick={() => item.run(editor, match, actions)}
          onKeyDown={() => {}} ref={(element) => { if (index === active) element?.scrollIntoView({ block: "nearest" }); }}>
          <span className="slash-icon"><Icon name={item.icon} /></span>
          <span><strong>{item.title}</strong><small>{item.description}</small></span>
        </div>
      ))}
    </div>
  );
}
