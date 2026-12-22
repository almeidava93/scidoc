import type { Editor } from "@tiptap/react";
import { useEffect, useState } from "react";
import { getTargets } from "../structure.ts";

/** The heading of the section holding a position, by default the cursor's. */
export function currentSection(editor: Editor, position = editor.state.selection.from) {
  let current: ReturnType<typeof getTargets>[number] | undefined;
  for (const target of getTargets(editor)) {
    if (target.kind !== "heading") continue;
    if (target.pos > position) break;
    current = target;
  }
  return current;
}

/** The section being read: the last heading above a line near the top of the view, or none before the first. */
function sectionOnScreen(editor: Editor, canvas: HTMLElement) {
  const box = canvas.getBoundingClientRect();
  const line = box.top + Math.min(160, box.height / 3);
  // At the very end, the last sections may be too short to reach the line.
  const atEnd = canvas.scrollTop > 0 && canvas.scrollTop + canvas.clientHeight >= canvas.scrollHeight - 2;
  let current: string | undefined;
  for (const { id, kind } of getTargets(editor)) {
    if (kind !== "heading") continue;
    const top = editor.view.dom.querySelector(`[data-target-id="${CSS.escape(id)}"]`)?.getBoundingClientRect().top;
    if (top === undefined) continue;
    if (top > (atEnd ? box.bottom - 120 : line)) break;
    current = id;
  }
  return current;
}

/** The section to mark in the outline and name in the status bar: where the cursor was last put, or, once the page is scrolled, what is on screen. */
export function useReadingSection(editor: Editor, canvas: HTMLElement | null) {
  const [current, setCurrent] = useState(() => currentSection(editor)?.id);
  useEffect(() => {
    const byCursor = () => setCurrent(currentSection(editor)?.id);
    editor.on("selectionUpdate", byCursor);
    editor.on("update", byCursor);
    let frame = 0;
    const byScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        if (canvas && !editor.isDestroyed) setCurrent(sectionOnScreen(editor, canvas));
      });
    };
    canvas?.addEventListener("scroll", byScroll, { passive: true });
    return () => {
      editor.off("selectionUpdate", byCursor);
      editor.off("update", byCursor);
      canvas?.removeEventListener("scroll", byScroll);
      window.cancelAnimationFrame(frame);
    };
  }, [editor, canvas]);
  return current;
}
