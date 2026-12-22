import { NodeSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { type DragEvent, useEffect, useState } from "react";
import { Icon } from "./Icon.tsx";

type Hovered = { element: HTMLElement; top: number; left: number };

/** The top-level block at a height on the page, if the pointer is over the page. */
function blockAt(editor: Editor, x: number, y: number) {
  const page = editor.view.dom.closest(".page, .note-card")?.getBoundingClientRect();
  if (!page || x < page.left || x > page.right) return null;
  for (const child of editor.view.dom.children) {
    const box = child.getBoundingClientRect();
    if (y >= box.top && y <= box.bottom && box.height > 0) return child as HTMLElement;
  }
  return null;
}

function blockStart(editor: Editor, element: HTMLElement) {
  const $pos = editor.state.doc.resolve(editor.view.posAtDOM(element, 0));
  return $pos.depth ? $pos.before(1) : $pos.pos;
}

/**
 * A handle beside the block under the pointer, as in Notion: drag it to move the block, or click it to
 * select the block. Moving sections from the keyboard stays in the outline.
 */
export function BlockHandle({ editor, canvas }: { editor: Editor; canvas: HTMLElement }) {
  const [hovered, setHovered] = useState<Hovered | null>(null);

  useEffect(() => {
    function track(event: MouseEvent) {
      if ((event.target as HTMLElement).closest?.(".block-handle")) return;
      if (!editor.isEditable || event.buttons) return;
      const element = blockAt(editor, event.clientX, event.clientY);
      if (!element) { setHovered(null); return; }
      const frame = canvas.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      const line = Number.parseFloat(getComputedStyle(element).lineHeight) || 24;
      setHovered((previous) => previous?.element === element && previous.top === box.top - frame.top + canvas.scrollTop ? previous : {
        element,
        top: box.top - frame.top + canvas.scrollTop + Math.max(0, (Math.min(line, box.height) - 24) / 2),
        left: editor.view.dom.getBoundingClientRect().left - frame.left + canvas.scrollLeft - 30,
      });
    }
    const hide = () => setHovered(null);
    canvas.addEventListener("mousemove", track);
    canvas.addEventListener("mouseleave", hide);
    editor.on("update", hide);
    // The page moves under a still pointer when a panel opens or something above the text appears.
    const resized = new ResizeObserver(hide);
    for (const element of [canvas, editor.view.dom, editor.view.dom.closest(".page, .note-card")]) if (element) resized.observe(element);
    return () => {
      resized.disconnect();
      canvas.removeEventListener("mousemove", track);
      canvas.removeEventListener("mouseleave", hide);
      editor.off("update", hide);
    };
  }, [editor, canvas]);

  if (!hovered) return null;

  function select() {
    if (!hovered) return null;
    const selection = NodeSelection.create(editor.state.doc, blockStart(editor, hovered.element));
    editor.view.dispatch(editor.state.tr.setSelection(selection));
    return selection;
  }

  function startDrag(event: DragEvent<HTMLButtonElement>) {
    const selection = select();
    if (!selection || !hovered) return;
    const slice = selection.content();
    const { dom, text } = editor.view.serializeForClipboard(slice);
    event.dataTransfer.clearData();
    event.dataTransfer.setData("text/html", dom.innerHTML);
    event.dataTransfer.setData("text/plain", text);
    event.dataTransfer.effectAllowed = "copyMove";
    event.dataTransfer.setDragImage(hovered.element, 0, 0);
    // ProseMirror moves the selected block when it is dropped inside the editor.
    editor.view.dragging = { slice, move: true };
  }

  return (
    <button type="button" className="block-handle" draggable tabIndex={-1} aria-label="Drag to move this block, or click to select it"
      title="Drag to move · Click to select" style={{ top: hovered.top, left: hovered.left }}
      onClick={() => { select(); editor.view.focus(); }} onDragStart={startDrag} onDragEnd={() => setHovered(null)}>
      <Icon name="grip" size={16} />
    </button>
  );
}
