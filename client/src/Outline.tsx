import { Fragment } from "react";
import { type Editor, useEditorState } from "@tiptap/react";
import { targetHref } from "../../shared/structure.ts";
import { currentSection } from "./shell/StatusBar.tsx";
import { getTargets, moveSection, sectionMoves } from "./structure.ts";

export function Outline({ editor, disabled }: { editor: Editor; disabled: boolean }) {
  const { targets, current } = useEditorState({
    editor,
    selector: ({ editor }) => ({ targets: getTargets(editor), current: currentSection(editor)?.id }),
    equalityFn: (previous, next) => previous?.targets === next?.targets && previous?.current === next?.current,
  });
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
