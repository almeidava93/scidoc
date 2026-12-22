import { Fragment, useEffect, useState } from "react";
import { type Editor, useEditorState } from "@tiptap/react";
import { targetHref } from "../../shared/structure.ts";
import { currentSection } from "./shell/StatusBar.tsx";
import { getTargets, moveSection, sectionMoves } from "./structure.ts";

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

/** The section to mark: where the cursor was last put, or, once the page is scrolled, what is on screen. */
function useReadingSection(editor: Editor, canvas: HTMLElement | null) {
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

export function Outline({ editor, canvas, disabled }: { editor: Editor; canvas: HTMLElement | null; disabled: boolean }) {
  const targets = useEditorState({ editor, selector: ({ editor }) => getTargets(editor), equalityFn: (previous, next) => previous === next });
  const current = useReadingSection(editor, canvas);
  const sections = targets.filter(({ kind }) => kind === "heading");
  const moves = sectionMoves(editor.state.doc, targets);

  return (
    <nav className="outline" aria-label="Manuscript outline">
      <h2>Outline</h2>
      {sections.length === 0 ? <p>Headings you add appear here.</p> : (
        <ul>
          {sections.map(({ id, title, level, number, appendix }, index) => (<Fragment key={id}>
            {appendix && !sections[index - 1]?.appendix && <li className="outline-appendix">Appendix</li>}
            <li data-level={level} className={id === current ? "current" : undefined}>
              <a href={targetHref(id)} aria-current={id === current ? "location" : undefined}>
                <span className="outline-number">{number}</span> {title}
              </a>
              <div className="section-moves">
                <button type="button" aria-label={`Move ${title} up`} disabled={disabled || !moves.get(id)?.up} onClick={() => moveSection(editor, id, -1)}>↑</button>
                <button type="button" aria-label={`Move ${title} down`} disabled={disabled || !moves.get(id)?.down} onClick={() => moveSection(editor, id, 1)}>↓</button>
              </div>
            </li>
          </Fragment>))}
        </ul>
      )}
    </nav>
  );
}
