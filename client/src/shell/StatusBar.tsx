import { type Editor, useEditorState } from "@tiptap/react";
import { getTargets } from "../structure.ts";
import { countWords, wordCounts } from "../wordCount.ts";
import { Icon } from "./Icon.tsx";
import type { ViewPreferences } from "./preferences.ts";

const format = new Intl.NumberFormat();

/** Finds the heading that contains the selection, for the outline and the status bar. */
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

export function StatusBar({ editor, notes, view, onView, zoomBy, onWordCount }: {
  editor: Editor; view: ViewPreferences;
  /** How many reference notes there are, while they show instead of the manuscript. */
  notes: number | null;
  onView: (change: Partial<ViewPreferences>) => void; zoomBy: (step: -1 | 1) => void; onWordCount: () => void;
}) {
  const stats = useEditorState({
    editor,
    selector: ({ editor }) => {
      const { doc, selection } = editor.state;
      let citations = 0;
      doc.descendants((node) => { if (node.type.name === "citation") citations += 1; });
      const targets = getTargets(editor);
      const section = currentSection(editor);
      return {
        // The main text, as journals count it; the word count dialog lists the rest.
        words: wordCounts(doc).main,
        selected: selection.empty ? 0 : countWords(doc.textBetween(selection.from, selection.to, "\n", " ")),
        citations,
        figures: targets.filter(({ kind }) => kind === "figure").length,
        tables: targets.filter(({ kind }) => kind === "table").length,
        section: section ? `${section.number} ${section.title}` : "",
      };
    },
  });
  const plural = (count: number, word: string) => `${format.format(count)} ${word}${count === 1 ? "" : "s"}`;

  return (
    <footer className="status-bar">
      {notes !== null ? <span>{plural(notes, "reference note")}</span> : <>
      <span className="status-section" title="Current section">{stats.section || "No section"}</span>
      <button type="button" className="status-words" onClick={onWordCount}
        title="Words in the main text, without the abstract, headings, tables, footnotes or appendix. Click for the full count.">
        {stats.selected ? `${format.format(stats.selected)} of ${plural(stats.words, "word")}` : plural(stats.words, "word")}
      </button>
      <span>{plural(stats.citations, "citation")}</span>
      <span className="status-optional">{plural(stats.figures, "figure")} · {plural(stats.tables, "table")}</span>
      </>}
      <span className="status-spacer" />
      <fieldset className="segmented">
        <legend className="visually-hidden">Page layout</legend>
        <button type="button" aria-pressed={!view.pageless} onClick={() => onView({ pageless: false })}>Page</button>
        <button type="button" aria-pressed={view.pageless} onClick={() => onView({ pageless: true })}>Pageless</button>
      </fieldset>
      <fieldset className="zoom-control">
        <legend className="visually-hidden">Zoom</legend>
        <button type="button" className="icon-button" aria-label="Zoom out" disabled={view.zoom <= 50} onClick={() => zoomBy(-1)}><Icon name="minus" size={14} /></button>
        <button type="button" className="zoom-value" aria-label={`Zoom ${view.zoom}%, reset to 100%`} onClick={() => onView({ zoom: 100 })}>{view.zoom}%</button>
        <button type="button" className="icon-button" aria-label="Zoom in" disabled={view.zoom >= 200} onClick={() => zoomBy(1)}><Icon name="plus" size={14} /></button>
      </fieldset>
    </footer>
  );
}
