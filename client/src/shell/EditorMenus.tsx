import { type Editor, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { NodeSelection } from "@tiptap/pm/state";
import { Icon, type IconName } from "./Icon.tsx";
import { mod } from "./MenuBar.tsx";
import { highlightColors } from "./TextFormatting.tsx";

const noInlineFormatting = ["codeBlock", "equation"];

function MenuButton({ icon, label, shortcut, active, onClick }: {
  icon: IconName; label: string; shortcut?: string; active?: boolean; onClick: () => void;
}) {
  return (
    <button type="button" className="icon-button" aria-label={label} title={shortcut ? `${label} (${shortcut})` : label}
      aria-pressed={active} onMouseDown={(event) => event.preventDefault()} onClick={onClick}>
      <Icon name={icon} />
    </button>
  );
}

/** Notion- and Docs-style formatting menu that floats above selected text. */
export function SelectionMenu({ editor, scrollTarget, openLink, openReferences, addComment }: {
  editor: Editor; scrollTarget: HTMLElement; openLink: () => void; openReferences: () => void; addComment?: () => void;
}) {
  const state = useEditorState({
    editor,
    selector: ({ editor }) => ({
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      underline: editor.isActive("underline"),
      strike: editor.isActive("strike"),
      code: editor.isActive("code"),
      highlight: editor.isActive("highlight"),
      link: editor.isActive("link"),
    }),
  });
  const run = () => editor.chain().focus();

  return (
    <BubbleMenu editor={editor} pluginKey="selectionMenu" className="floating-menu" role="toolbar" aria-label="Selection formatting"
      options={{ placement: "top", offset: 8, scrollTarget, flip: true, shift: { padding: 8 } }}
      shouldShow={({ editor, state, from, to }) => {
        if (!editor.isEditable || from === to || state.selection instanceof NodeSelection) return false;
        const parent = state.selection.$from.parent.type.name;
        return !noInlineFormatting.includes(parent) && state.doc.textBetween(from, to).trim().length > 0;
      }}>
      <MenuButton icon="bold" label="Bold" shortcut={`${mod}B`} active={state.bold} onClick={() => run().toggleBold().run()} />
      <MenuButton icon="italic" label="Italic" shortcut={`${mod}I`} active={state.italic} onClick={() => run().toggleItalic().run()} />
      <MenuButton icon="underline" label="Underline" shortcut={`${mod}U`} active={state.underline} onClick={() => run().toggleUnderline().run()} />
      <MenuButton icon="strike" label="Strikethrough" active={state.strike} onClick={() => run().toggleStrike().run()} />
      <MenuButton icon="code" label="Inline code" active={state.code} onClick={() => run().toggleCode().run()} />
      <MenuButton icon="highlight" label="Highlight" shortcut={`${mod}Shift+H`} active={state.highlight}
        onClick={() => run().toggleMark("highlight", { color: highlightColors[0][1] }).run()} />
      <span className="floating-menu-divider" />
      <MenuButton icon="link" label="Link" shortcut={`${mod}K`} active={state.link} onClick={openLink} />
      <MenuButton icon="references" label="Cite" onClick={() => {
        editor.commands.setTextSelection(editor.state.selection.to);
        openReferences();
      }} />
      {addComment && <MenuButton icon="comment" label="Comment" shortcut={`${mod}Alt+M`} onClick={addComment} />}
      <MenuButton icon="clear" label="Clear formatting" onClick={() => run().unsetAllMarks().run()} />
    </BubbleMenu>
  );
}

/** Docs-style card for the link under the cursor: open, edit, or remove it. */
export function LinkCard({ editor, scrollTarget, openLink }: { editor: Editor; scrollTarget: HTMLElement; openLink: () => void }) {
  const href = useEditorState({ editor, selector: ({ editor }) => editor.getAttributes("link").href as string | undefined });

  return (
    <BubbleMenu editor={editor} pluginKey="linkCard" className="floating-menu link-card" role="group" aria-label="Link"
      options={{ placement: "bottom-start", offset: 6, scrollTarget, flip: true, shift: { padding: 8 } }}
      shouldShow={({ editor, from, to }) => from === to && editor.isActive("link")}>
      <a href={href} target="_blank" rel="noopener noreferrer" className="link-card-url" title={href}>{href}</a>
      <span className="floating-menu-divider" />
      <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={openLink}>Edit</button>
      <button type="button" onMouseDown={(event) => event.preventDefault()}
        onClick={() => editor.chain().focus().extendMarkRange("link").unsetLink().run()}>Remove</button>
    </BubbleMenu>
  );
}
