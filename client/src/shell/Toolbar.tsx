import { type Editor, useEditorState } from "@tiptap/react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { editInlineMath, insertFootnote } from "./scientific.tsx";
import type { CitationStyle } from "../../../shared/manuscript.ts";
import { getTargets } from "../structure.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { mod } from "./MenuBar.tsx";
import { TextFormattingControls } from "./TextFormatting.tsx";

export const citationStyleLabels: Record<CitationStyle, string> = {
  apa: "APA (author–date)",
  vancouver: "Vancouver (numeric)",
  "american-medical-association": "AMA (11th edition)",
  ieee: "IEEE",
  nature: "Nature",
  "american-chemical-society": "ACS",
  "elsevier-harvard": "Harvard (Elsevier, with titles)",
  "chicago-author-date": "Chicago (18th edition, author–date)",
  "modern-language-association": "MLA (9th edition)",
};

/** A style's short name, such as "APA" or "Harvard", for the toolbar. */
export const shortStyleLabel = (style: CitationStyle) => citationStyleLabels[style].split(/[ (]/u)[0];

export function blockStyle(editor: Editor) {
  for (const level of [1, 2, 3] as const) if (editor.isActive("heading", { level })) return `heading${level}`;
  return editor.isActive("codeBlock") ? "codeBlock" : "paragraph";
}

export function setBlockStyle(editor: Editor, style: string) {
  const command = editor.chain().focus();
  if (style === "codeBlock") command.setCodeBlock().run();
  else if (style.startsWith("heading")) command.setHeading({ level: Number(style.slice(-1)) as 1 | 2 | 3 }).run();
  else command.setParagraph().run();
}

/** A toolbar button with its name written out, for the scientific tools. */
function NamedTool({ icon, label, title, onClick }: { icon: IconName; label: string; title: string; onClick: () => void }) {
  return <button type="button" className="text-button" aria-label={label} title={title} onClick={onClick}><Icon name={icon} /><span className="tool-name">{label}</span></button>;
}

export function ToolButton({ icon, label, shortcut, active, disabled, onClick }: {
  icon: IconName; label: string; shortcut?: string; active?: boolean; disabled?: boolean; onClick: () => void;
}) {
  return (
    <button type="button" className="icon-button" aria-label={label} title={shortcut ? `${label} (${shortcut})` : label}
      aria-pressed={active} disabled={disabled} onClick={onClick}>
      <Icon name={icon} />
    </button>
  );
}

/**
 * Which of the toolbar's groups fit beside its pinned controls. When room runs short, the scientific tools drop their
 * names, keeping their icons; then groups go into the More menu, the least used first (`order`).
 * Each width is measured while it is on the toolbar and kept, so the fit follows the window.
 */
function useFitting(ids: string[], order: string[], always: string[]) {
  const bar = useRef<HTMLFieldSetElement>(null);
  const widths = useRef(new Map<string, number>());
  const [fit, setFit] = useState<{ hidden: string[]; compact: boolean }>({ hidden: always, compact: false });
  const key = [ids, order, always].map((list) => list.join(" ")).join("|");

  useLayoutEffect(() => {
    const element = bar.current;
    if (!element) return;
    const measure = () => {
      const compactNow = element.classList.contains("toolbar-compact");
      for (const group of element.querySelectorAll<HTMLElement>(".toolbar-groups > [data-group]")) {
        widths.current.set(`${group.dataset.group}${compactNow ? " compact" : ""}`, group.getBoundingClientRect().width);
      }
      const style = getComputedStyle(element);
      const pinned = element.querySelector<HTMLElement>(".toolbar-pinned")?.getBoundingClientRect().width ?? 0;
      const [list, drop, kept] = key.split("|").map((part) => part.split(" "));
      // The More button is always there.
      const room = element.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight) - 48 - pinned;
      const width = (id: string, compact: boolean) => widths.current.get(compact ? `${id} compact` : id) ?? widths.current.get(id) ?? 0;
      const total = (shown: string[], compact: boolean) => shown.reduce((sum, id) => sum + width(id, compact), 0);
      const compact = total(list, false) > room;
      const hidden = [...kept];
      let shown = list;
      for (const id of drop) {
        if (total(shown, compact) <= room) break;
        hidden.push(id);
        shown = shown.filter((other) => other !== id);
      }
      setFit((current) => current.compact === compact && current.hidden.join() === hidden.join() ? current : { hidden, compact });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  });

  return { bar, ...fit };
}

/** The tools used less often, and those that don't fit, under a button after the others. */
function MoreTools({ disabled, children }: { disabled: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLFieldSetElement>(null);
  // Under the button, but kept inside the window: on a phone the button is at the toolbar's left edge.
  useLayoutEffect(() => {
    const element = panel.current;
    const button = area.current;
    if (!open || !element || !button) return;
    const anchor = button.getBoundingClientRect();
    const width = element.getBoundingClientRect().width;
    const left = Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8));
    element.style.left = `${left - anchor.left}px`;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      // The colour menus open from here but sit outside it in the page.
      const target = event.target as Element;
      if (!area.current?.contains(target) && !target.closest(".color-menu")) setOpen(false);
    };
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !area.current?.contains(document.activeElement)) return;
      event.stopPropagation();
      setOpen(false);
      area.current.querySelector<HTMLButtonElement>(".toolbar-more-button")?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", close, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", close, true);
    };
  }, [open]);
  return (
    <div className="toolbar-more" ref={area}>
      <button type="button" className="icon-button toolbar-more-button" aria-label="More tools" title="More tools"
        aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)}>
        <Icon name="more" />
      </button>
      {open && <fieldset ref={panel} className="toolbar-more-panel" aria-label="More tools" disabled={disabled}>{children}</fieldset>}
    </div>
  );
}

/** The order groups go into the More menu as the window narrows. */
const overflowOrder = ["comment", "scripts", "insert", "emphasis", "style", "history"];
/** Tools kept in the More menu at any width: the toolbar holds what a manuscript needs most. */
const moreTools = ["marks", "text", "lists", "details"];

export function Toolbar({ editor, disabled, idle = false, openReferences, openFigure, openLink, addComment, launchers }: {
  editor: Editor; disabled: boolean;
  /** Nothing to format: the notes are showing and none has the cursor. The pinned buttons still work. */
  idle?: boolean;
  openReferences: () => void; openFigure: () => void; openLink: () => void; addComment?: () => void;
  /** What opens the side panels, at the far end, while none is open. */
  launchers: ReactNode;
}) {
  const state = useEditorState({
    editor,
    selector: ({ editor }) => ({
      block: blockStyle(editor),
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      underline: editor.isActive("underline"),
      strike: editor.isActive("strike"),
      code: editor.isActive("code"),
      superscript: editor.isActive("superscript"),
      subscript: editor.isActive("subscript"),
      canFootnote: editor.can().insertContent({ type: "footnote" }) && !editor.isActive("footnote"),
      link: editor.isActive("link"),
      blockquote: editor.isActive("blockquote"),
      bulletList: editor.isActive("bulletList"),
      orderedList: editor.isActive("orderedList"),
      canUndo: editor.can().undo(),
      canRedo: editor.can().redo(),
      canIndent: editor.can().sinkListItem("listItem"),
      canOutdent: editor.can().liftListItem("listItem"),
      targets: getTargets(editor),
      canReference: editor.state.selection.$from.parent.type.contentMatch.matchType(editor.schema.nodes.crossReference) !== null,
      figureSelected: editor.isActive("figure"),
    }),
  });
  const run = () => editor.chain().focus();

  const groups: { id: string; content: ReactNode }[] = [
    { id: "history", content: <>
          <ToolButton icon="undo" label="Undo" shortcut={`${mod}Z`} disabled={!state.canUndo} onClick={() => run().undo().run()} />
          <ToolButton icon="redo" label="Redo" shortcut={`${mod}Y`} disabled={!state.canRedo} onClick={() => run().redo().run()} />
    </> },
    { id: "style", content: <>
          <select aria-label="Text style" className="style-select" value={state.block}
            onChange={(event) => setBlockStyle(editor, event.currentTarget.value)}>
            <option value="paragraph">Body text</option>
            <option value="heading1">Heading 1</option>
            <option value="heading2">Heading 2</option>
            <option value="heading3">Heading 3</option>
            <option value="codeBlock">Code block</option>
          </select>
    </> },
    { id: "emphasis", content: <>
          <ToolButton icon="bold" label="Bold" shortcut={`${mod}B`} active={state.bold} onClick={() => run().toggleBold().run()} />
          <ToolButton icon="italic" label="Italic" shortcut={`${mod}I`} active={state.italic} onClick={() => run().toggleItalic().run()} />
    </> },
    { id: "scripts", content: <>
          <ToolButton icon="superscript" label="Superscript" shortcut={`${mod}.`} active={state.superscript} onClick={() => run().toggleMark("superscript").run()} />
          <ToolButton icon="subscript" label="Subscript" shortcut={`${mod},`} active={state.subscript} onClick={() => run().toggleMark("subscript").run()} />
    </> },
    { id: "comment", content: <>
          <ToolButton icon="link" label="Link" shortcut={`${mod}K`} active={state.link} onClick={openLink} />
          <ToolButton icon="comment" label="Add comment" shortcut={`${mod}Alt+M`} disabled={!addComment} onClick={() => addComment?.()} />
    </> },
    { id: "insert", content: <>
          <NamedTool icon="references" label="Cite" title={`Cite a reference (${mod}Alt+C)`} onClick={openReferences} />
          <NamedTool icon="equation" label="Equation" title="Equation" onClick={() => run().insertContent({ type: "equation" }).run()} />
          <NamedTool icon="table" label="Table" title="Table" onClick={() => run().insertTable({ rows: 2, cols: 2 }).run()} />
          <NamedTool icon="figure" label={state.figureSelected ? "Edit figure" : "Figure"} title={state.figureSelected ? "Edit figure" : "Figure"} onClick={openFigure} />
    </> },
    { id: "marks", content: <>
          <ToolButton icon="underline" label="Underline" shortcut={`${mod}U`} active={state.underline} onClick={() => run().toggleUnderline().run()} />
          <ToolButton icon="strike" label="Strikethrough" shortcut={`${mod}Shift+S`} active={state.strike} onClick={() => run().toggleStrike().run()} />
          <ToolButton icon="code" label="Inline code" shortcut={`${mod}E`} active={state.code} onClick={() => run().toggleCode().run()} />
          <ToolButton icon="clear" label="Clear formatting" shortcut={`${mod}\\`} onClick={() => run().unsetAllMarks().run()} />
    </> },
    { id: "text", content: <>
          <TextFormattingControls editor={editor} />
    </> },
    { id: "lists", content: <>
          <ToolButton icon="quote" label="Quote" shortcut={`${mod}Shift+B`} active={state.blockquote} onClick={() => run().toggleBlockquote().run()} />
          <ToolButton icon="bullets" label="Bullets" shortcut={`${mod}Shift+8`} active={state.bulletList} onClick={() => run().toggleBulletList().run()} />
          <ToolButton icon="numbered" label="Numbered list" shortcut={`${mod}Shift+7`} active={state.orderedList} onClick={() => run().toggleOrderedList().run()} />
          <ToolButton icon="outdent" label="Decrease indent" shortcut="Shift+Tab" disabled={!state.canOutdent} onClick={() => run().liftListItem("listItem").run()} />
          <ToolButton icon="indent" label="Increase indent" shortcut="Tab" disabled={!state.canIndent} onClick={() => run().sinkListItem("listItem").run()} />
    </> },
    { id: "details", content: <>
          <ToolButton icon="sigma" label="Inline math" onClick={() => editInlineMath()} />
          <ToolButton icon="footnote" label="Footnote" shortcut={`${mod}Alt+F`} disabled={!state.canFootnote} onClick={() => insertFootnote(editor)} />
          {/* A list behind an icon: the select keeps the keyboard and the platform's own picker. */}
          <span className="icon-select" title={state.targets.length ? "Cross-reference"
            : "Cross-reference: the manuscript has no headings, figures, tables or equations to refer to yet"}>
            <Icon name="crossReference" />
            <select aria-label="Insert cross-reference" className="reference-select" value=""
            disabled={!state.canReference || state.targets.length === 0}
            onChange={(event) => {
              const targetId = event.currentTarget.value;
              if (targetId) run().insertContent({ type: "crossReference", attrs: { targetId } }).run();
            }}>
            <option value="">Cross-reference</option>
            {state.targets.map(({ id, label, title }) => (
              <option key={id} value={id}>{title ? `${label} · ${title}` : label}</option>
            ))}
            </select>
          </span>
    </> },
  ];
  const { bar, hidden, compact } = useFitting(groups.map(({ id }) => id).filter((id) => !moreTools.includes(id)), overflowOrder, moreTools);
  const group = ({ id, content }: (typeof groups)[number]) => <div key={id} className="toolbar-group" data-group={id}>{content}</div>;

  return (
    <fieldset ref={bar} className={`toolbar${compact ? " toolbar-compact" : ""}`} aria-label="Manuscript formatting" disabled={disabled}>
      <fieldset className="toolbar-groups" disabled={idle}>{groups.filter(({ id }) => !hidden.includes(id)).map(group)}</fieldset>
      <MoreTools disabled={idle}>{groups.filter(({ id }) => hidden.includes(id)).map(group)}</MoreTools>
      <div className="toolbar-pinned">{launchers}</div>
    </fieldset>
  );
}
