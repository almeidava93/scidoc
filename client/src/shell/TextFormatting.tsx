import { autoUpdate, flip, FloatingFocusManager, FloatingPortal, offset, shift, useClick, useDismiss, useFloating, useInteractions, useRole } from "@floating-ui/react";
import { type Editor, useEditorState } from "@tiptap/react";
import { useState } from "react";
import { fontSizes } from "../../../shared/manuscript.ts";
import { Icon } from "./Icon.tsx";

/** Text colours that print well and stay readable on white, the page colour of every export. */
export const textColors = [
  ["Red", "#c62828"], ["Orange", "#d84315"], ["Brown", "#6d4c41"], ["Green", "#2e7d32"],
  ["Teal", "#00796b"], ["Blue", "#1565c0"], ["Purple", "#6a1b9a"], ["Gray", "#616161"],
] as const;

/** Highlight colours. The first is the default for the shortcut and the toolbar button. */
export const highlightColors = [
  ["Yellow", "#fff176"], ["Green", "#c5e1a5"], ["Blue", "#b3e5fc"], ["Pink", "#f8bbd0"],
  ["Orange", "#ffcc80"], ["Purple", "#e1bee7"], ["Gray", "#e0e0e0"],
] as const;

export const defaultFontSize = 11;

/** Steps the font size of the selection through the size list, like Word's Grow and Shrink Font. */
export function stepFontSize(editor: Editor, step: 1 | -1) {
  editor.commands.focus();
  return editor.commands.keyboardShortcut(step > 0 ? "Mod->" : "Mod-<");
}

function ColorMenu({ editor, mark, label, icon, colors, noneLabel }: {
  editor: Editor; mark: "textColor" | "highlight"; label: string; icon: "textColor" | "highlight";
  colors: readonly (readonly [string, string])[]; noneLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const current = useEditorState({ editor, selector: ({ editor }) => editor.getAttributes(mark).color as string | undefined });
  const { refs, floatingStyles, context } = useFloating({
    open, onOpenChange: setOpen, placement: "bottom-start", strategy: "fixed",
    whileElementsMounted: autoUpdate, middleware: [offset(4), flip(), shift({ padding: 8 })],
  });
  const { getReferenceProps, getFloatingProps } = useInteractions([useClick(context), useDismiss(context), useRole(context, { role: "dialog" })]);
  const apply = (color?: string) => {
    const chain = editor.chain().focus();
    (color ? chain.setMark(mark, { color }) : chain.unsetMark(mark)).run();
    setOpen(false);
    // Back to the text, like Word, rather than to the toolbar button the menu would return focus to.
    requestAnimationFrame(() => editor.commands.focus());
  };
  const currentName = colors.find(([, value]) => value === current)?.[0];

  return (
    <>
      <button type="button" ref={refs.setReference} className="icon-button color-button" aria-label={label}
        title={currentName ? `${label}: ${currentName}` : label} aria-pressed={Boolean(current)} {...getReferenceProps()}>
        <Icon name={icon} />
        <span className="color-bar" style={{ background: current ?? (mark === "highlight" ? "transparent" : "var(--text)") }} />
      </button>
      {open && (
        <FloatingPortal>
          <FloatingFocusManager context={context} modal={false}>
            <div ref={refs.setFloating} style={floatingStyles} className="color-menu" role="dialog" aria-label={label} {...getFloatingProps()}>
              <div className="color-swatches" style={{ gridTemplateColumns: `repeat(${(colors.length + 1) % 3 === 0 ? 3 : 4}, 1.75rem)` }}>
                {/* The default sits first in the palette: the document's own text colour, or no highlight. */}
                <button type="button" className={`color-swatch ${mark === "highlight" ? "swatch-none" : "swatch-default"}`}
                  aria-label={noneLabel} title={noneLabel} aria-pressed={!current} onClick={() => apply()} />
                {colors.map(([name, value]) => (
                  <button key={value} type="button" className="color-swatch" aria-label={name} title={name}
                    aria-pressed={current === value} style={{ background: value }} onClick={() => apply(value)} />
                ))}
              </div>
            </div>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
}

/** Font size, text colour, and highlight controls for the toolbar. */
export function TextFormattingControls({ editor }: { editor: Editor }) {
  const size = useEditorState({ editor, selector: ({ editor }) => Number(editor.getAttributes("fontSize").size) || defaultFontSize });
  return (
    <>
      <select aria-label="Font size" title="Font size (points)" className="size-select" value={size}
        onChange={(event) => {
          const next = Number(event.currentTarget.value);
          const chain = editor.chain().focus();
          (next === defaultFontSize ? chain.unsetMark("fontSize") : chain.setMark("fontSize", { size: next })).run();
        }}>
        {fontSizes.map((value) => <option key={value} value={value}>{value}</option>)}
      </select>
      <ColorMenu editor={editor} mark="textColor" label="Text colour" icon="textColor" colors={textColors} noneLabel="Default" />
      <ColorMenu editor={editor} mark="highlight" label="Highlight" icon="highlight" colors={highlightColors} noneLabel="No highlight" />
    </>
  );
}
