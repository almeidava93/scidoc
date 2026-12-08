import { type Editor, useEditorState } from "@tiptap/react";
import { targetHref } from "../../shared/structure.ts";
import { getTargets, moveSection, sectionMoves } from "./structure.ts";

export function Outline({ editor, disabled }: { editor: Editor; disabled: boolean }) {
  const targets = useEditorState({ editor, selector: ({ editor }) => getTargets(editor) });
  const sections = targets.filter(({ kind }) => kind === "heading");
  const moves = sectionMoves(editor.state.doc, targets);

  return (
    <nav className="outline" aria-label="Manuscript outline">
      <h2>Outline</h2>
      {sections.length === 0 ? <p>Add a heading to build the outline.</p> : (
        <ul>
          {sections.map(({ id, title, level, number }) => (
            <li key={id} data-level={level}>
              <a href={targetHref(id)}>{number} {title}</a>
              <div className="section-moves">
                <button type="button" aria-label={`Move ${title} up`} disabled={disabled || !moves.get(id)?.up} onClick={() => moveSection(editor, id, -1)}>↑</button>
                <button type="button" aria-label={`Move ${title} down`} disabled={disabled || !moves.get(id)?.down} onClick={() => moveSection(editor, id, 1)}>↓</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
