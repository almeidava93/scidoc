import { type Editor, useEditorState } from "@tiptap/react";
import { editInlineMath, insertFootnote } from "./scientific.tsx";
import { type CitationStyle, citationStyleSchema } from "../../../shared/manuscript.ts";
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

export function Toolbar({ editor, disabled, citationStyle, onCitationStyle, openReferences, openFigure, openLink, openComments, commentCount }: {
  editor: Editor; disabled: boolean; citationStyle: CitationStyle; onCitationStyle: (style: string) => void;
  openReferences: () => void; openFigure: () => void; openLink: () => void; openComments: () => void; commentCount: number;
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

  return (
    <fieldset className="toolbar" aria-label="Manuscript formatting" disabled={disabled}>
      <div className="toolbar-group">
        <ToolButton icon="undo" label="Undo" shortcut={`${mod}Z`} disabled={!state.canUndo} onClick={() => run().undo().run()} />
        <ToolButton icon="redo" label="Redo" shortcut={`${mod}Y`} disabled={!state.canRedo} onClick={() => run().redo().run()} />
      </div>
      <div className="toolbar-group">
        <select aria-label="Text style" className="style-select" value={state.block}
          onChange={(event) => setBlockStyle(editor, event.currentTarget.value)}>
          <option value="paragraph">Body text</option>
          <option value="heading1">Heading 1</option>
          <option value="heading2">Heading 2</option>
          <option value="heading3">Heading 3</option>
          <option value="codeBlock">Code block</option>
        </select>
      </div>
      <div className="toolbar-group">
        <ToolButton icon="bold" label="Bold" shortcut={`${mod}B`} active={state.bold} onClick={() => run().toggleBold().run()} />
        <ToolButton icon="italic" label="Italic" shortcut={`${mod}I`} active={state.italic} onClick={() => run().toggleItalic().run()} />
        <ToolButton icon="underline" label="Underline" shortcut={`${mod}U`} active={state.underline} onClick={() => run().toggleUnderline().run()} />
        <ToolButton icon="strike" label="Strikethrough" shortcut={`${mod}Shift+S`} active={state.strike} onClick={() => run().toggleStrike().run()} />
        <ToolButton icon="code" label="Inline code" shortcut={`${mod}E`} active={state.code} onClick={() => run().toggleCode().run()} />
        <ToolButton icon="superscript" label="Superscript" shortcut={`${mod}.`} active={state.superscript} onClick={() => run().toggleMark("superscript").run()} />
        <ToolButton icon="subscript" label="Subscript" shortcut={`${mod},`} active={state.subscript} onClick={() => run().toggleMark("subscript").run()} />
        <ToolButton icon="clear" label="Clear formatting" shortcut={`${mod}\\`} onClick={() => run().unsetAllMarks().run()} />
      </div>
      <div className="toolbar-group">
        <TextFormattingControls editor={editor} />
      </div>
      <div className="toolbar-group">
        <ToolButton icon="link" label="Link" shortcut={`${mod}K`} active={state.link} onClick={openLink} />
        <ToolButton icon="quote" label="Quote" shortcut={`${mod}Shift+B`} active={state.blockquote} onClick={() => run().toggleBlockquote().run()} />
      </div>
      <div className="toolbar-group">
        <ToolButton icon="bullets" label="Bullets" shortcut={`${mod}Shift+8`} active={state.bulletList} onClick={() => run().toggleBulletList().run()} />
        <ToolButton icon="numbered" label="Numbered list" shortcut={`${mod}Shift+7`} active={state.orderedList} onClick={() => run().toggleOrderedList().run()} />
        <ToolButton icon="outdent" label="Decrease indent" shortcut="Shift+Tab" disabled={!state.canOutdent} onClick={() => run().liftListItem("listItem").run()} />
        <ToolButton icon="indent" label="Increase indent" shortcut="Tab" disabled={!state.canIndent} onClick={() => run().sinkListItem("listItem").run()} />
      </div>
      <div className="toolbar-group">
        <ToolButton icon="equation" label="Equation" onClick={() => run().insertContent({ type: "equation" }).run()} />
        <ToolButton icon="sigma" label="Inline math" onClick={() => editInlineMath()} />
        <ToolButton icon="footnote" label="Footnote" shortcut={`${mod}Alt+F`} disabled={!state.canFootnote} onClick={() => insertFootnote(editor)} />
        <ToolButton icon="table" label="Table" onClick={() => run().insertTable({ rows: 2, cols: 2 }).run()} />
        <ToolButton icon="figure" label={state.figureSelected ? "Edit figure" : "Figure"} onClick={openFigure} />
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
      </div>
      <div className="toolbar-group toolbar-citations">
        <button type="button" className="text-button" aria-haspopup="dialog" onClick={openReferences}>
          <Icon name="references" /><span>References</span>
        </button>
        <select aria-label="Citation style" className="citation-style-select" value={citationStyle}
          onChange={(event) => onCitationStyle(event.target.value)}>
          {citationStyleSchema.options.map((style) => <option key={style} value={style}>{citationStyleLabels[style]}</option>)}
        </select>
        <button type="button" className="text-button" aria-haspopup="dialog" onClick={openComments}
          aria-label={`Comments (${commentCount} open)`} title="Comments">
          <Icon name="comment" /><span>{commentCount || ""}</span>
        </button>
      </div>
    </fieldset>
  );
}
