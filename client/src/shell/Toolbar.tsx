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
 * Which of the dock's groups fit beside its pinned controls, in the width of the area it floats over. When room runs short, the References button first
 * drops its style badge, keeping its name; then groups go into the More menu, the least used first (`order`).
 * Each width is measured while it is on the toolbar and kept, so the fit follows the window.
 */
function useFitting(ids: string[], order: string[], always: string[]) {
  const bar = useRef<HTMLFieldSetElement>(null);
  const widths = useRef(new Map<string, number>());
  const [fit, setFit] = useState<{ hidden: string[]; compact: boolean }>({ hidden: always, compact: false });
  const key = `${ids.join(" ")}|${order.join(" ")}|${always.join(" ")}`;

  useLayoutEffect(() => {
    const element = bar.current;
    const area = element?.parentElement;
    if (!element || !area) return;
    const measure = () => {
      for (const group of element.querySelectorAll<HTMLElement>(".toolbar-groups > [data-group]")) {
        widths.current.set(group.dataset.group ?? "", group.getBoundingClientRect().width);
      }
      const label = element.querySelector<HTMLElement>(".toolbar-pinned .toolbar-style");
      if (label && getComputedStyle(label).display !== "none") widths.current.set("label", label.getBoundingClientRect().width + 6);
      const style = getComputedStyle(element);
      const pinned = element.querySelector<HTMLElement>(".toolbar-pinned")?.getBoundingClientRect().width ?? 0;
      const [list, drop, kept] = key.split("|").map((part) => part.split(" "));
      const width = (id: string) => widths.current.get(id) ?? 0;
      // The room with the References button in full: its badge is measured once, while it shows.
      let room = area.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight) - 24 - 40
        - pinned - (fit.compact ? width("label") : 0);
      let used = list.reduce((sum, id) => sum + width(id), 0);
      let compact = false;
      if (used > room && !window.matchMedia("(max-width: 465px)").matches) {
        compact = true;
        room += width("label");
      }
      const hidden = [...kept];
      // The More button, always there, is counted in the room.
      for (const id of drop) {
        if (used <= room) break;
        hidden.push(id);
        used -= width(id);
      }
      if (used > room) compact = true;
      setFit((current) => current.compact === compact && current.hidden.join() === hidden.join() ? current : { hidden, compact });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => observer.disconnect();
  });

  return { bar, ...fit };
}

/** The tools used less often, and those that don't fit, above a button at the dock's end. */
function MoreTools({ disabled, children }: { disabled: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLFieldSetElement>(null);
  // Over the button, but kept inside the window.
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
const overflowOrder = ["insert", "emphasis", "style", "history"];
/** Tools kept in the More menu at any width: the dock holds what a manuscript needs most. */
const moreTools = ["marks", "text", "links", "lists", "details"];

/** The dock: a small bar floating over the foot of the page, with the writing tools. */
export function Toolbar({ editor, disabled, idle = false, citationStyle, openReferences, openFigure, openLink, openComments, openChat, commentCount }: {
  editor: Editor; disabled: boolean;
  /** Nothing to format: the notes are showing and none has the cursor. The pinned buttons still work. */
  idle?: boolean; citationStyle: CitationStyle;
  openReferences: () => void; openFigure: () => void; openLink: () => void; openComments: () => void; openChat: () => void; commentCount: number;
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
    { id: "insert", content: <>
          <ToolButton icon="equation" label="Equation" onClick={() => run().insertContent({ type: "equation" }).run()} />
          <ToolButton icon="table" label="Table" onClick={() => run().insertTable({ rows: 2, cols: 2 }).run()} />
          <ToolButton icon="figure" label={state.figureSelected ? "Edit figure" : "Figure"} onClick={openFigure} />
    </> },
    { id: "marks", content: <>
          <ToolButton icon="underline" label="Underline" shortcut={`${mod}U`} active={state.underline} onClick={() => run().toggleUnderline().run()} />
          <ToolButton icon="strike" label="Strikethrough" shortcut={`${mod}Shift+S`} active={state.strike} onClick={() => run().toggleStrike().run()} />
          <ToolButton icon="code" label="Inline code" shortcut={`${mod}E`} active={state.code} onClick={() => run().toggleCode().run()} />
          <ToolButton icon="superscript" label="Superscript" shortcut={`${mod}.`} active={state.superscript} onClick={() => run().toggleMark("superscript").run()} />
          <ToolButton icon="subscript" label="Subscript" shortcut={`${mod},`} active={state.subscript} onClick={() => run().toggleMark("subscript").run()} />
          <ToolButton icon="clear" label="Clear formatting" shortcut={`${mod}\\`} onClick={() => run().unsetAllMarks().run()} />
    </> },
    { id: "text", content: <>
          <TextFormattingControls editor={editor} />
    </> },
    { id: "links", content: <>
          <ToolButton icon="link" label="Link" shortcut={`${mod}K`} active={state.link} onClick={openLink} />
          <ToolButton icon="quote" label="Quote" shortcut={`${mod}Shift+B`} active={state.blockquote} onClick={() => run().toggleBlockquote().run()} />
    </> },
    { id: "lists", content: <>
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
    <div className="dock">
    <fieldset ref={bar} className={`toolbar${compact ? " toolbar-compact" : ""}`} aria-label="Manuscript formatting" disabled={disabled}>
      <fieldset className="toolbar-groups" disabled={idle}>{groups.filter(({ id }) => !hidden.includes(id)).map(group)}</fieldset>
      <div className="toolbar-group toolbar-pinned">
        <button type="button" className="text-button" aria-haspopup="dialog" aria-label="References" onClick={openReferences}
          title={`References · citation style: ${citationStyleLabels[citationStyle]}`}>
          <Icon name="references" /><span className="toolbar-label">References</span><small className="toolbar-style">{shortStyleLabel(citationStyle)}</small>
        </button>
        <button type="button" className="text-button" aria-haspopup="dialog" onClick={openComments}
          aria-label={`Comments (${commentCount} open)`} title="Comments">
          <Icon name="comment" />{commentCount > 0 && <span>{commentCount}</span>}
        </button>
        <button type="button" className="text-button ask-ai" aria-label="Chat with AI" title={`Chat with AI (${mod}Alt+J)`} onClick={openChat}>
          <Icon name="sparkle" /><span>Ask</span>
        </button>
      </div>
      <MoreTools disabled={idle}>{groups.filter(({ id }) => hidden.includes(id)).map(group)}</MoreTools>
    </fieldset>
    </div>
  );
}
