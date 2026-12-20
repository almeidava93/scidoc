import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import { Markdown } from "./Markdown.tsx";
import {
  type AICheckProgress, acceptAISuggestion, acceptAllAISuggestions, clearAISuggestions, ignoreAISuggestion, type ListedSuggestion, listAISuggestions,
  showAISuggestion,
} from "./aiCheck.ts";

/**
 * AI → AI suggestions: every AI suggestion in document order, with Accept and Ignore for each and
 * Accept all and Clear for the lot. While a check runs, it shows the check's progress and Stop.
 */

const categories: Record<string, string> = {
  review: "From a comment", chat: "From the chat", spelling: "Spelling", grammar: "Grammar", punctuation: "Punctuation", "word choice": "Word choice", clarity: "Clarity", consistency: "Consistency",
};
const shown = (text: string) => text.replaceAll("￼", "…");

/** The heading of the section a position is in, to group suggestions. */
function sectionAt(editor: Editor, position: number) {
  let title = "";
  editor.state.doc.forEach((node, offset) => {
    if (offset < position && node.type.name === "heading") title = node.textContent;
  });
  return title;
}

function same(a: ListedSuggestion[] | null, b: ListedSuggestion[] | null) {
  return a === b || (a !== null && b !== null && a.length === b.length
    && a.every((suggestion, index) => suggestion.id === b[index].id && suggestion.from === b[index].from && suggestion.to === b[index].to));
}

export function AISuggestionsPanel({ editor, progress, onStop, onClose, onOpenComment }: {
  editor: Editor;
  progress: AICheckProgress | null;
  onStop: () => void;
  onClose: () => void;
  /** Opens the comment thread an edit came from. */
  onOpenComment: (threadId: string) => void;
}) {
  const suggestions = useEditorState({ editor, selector: ({ editor }) => listAISuggestions(editor.state), equalityFn: same });

  const show = (suggestion: ListedSuggestion) => showAISuggestion(editor, suggestion);

  let section: string | null = null;
  return (
    <dialog open className="side-panel ai-suggestions-panel" aria-labelledby="ai-suggestions-title"
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }} onClose={onClose}>
      <header className="dialog-header">
        <h2 id="ai-suggestions-title">AI suggestions</h2>
        <button type="button" onClick={onClose}>Close</button>
      </header>
      {progress && (
        <div className="ai-progress" role="status" aria-label="AI check progress">
          <p>{progress.message}</p>
          <progress max={progress.total} value={progress.done} aria-label={`${progress.done} of ${progress.total} parts checked`} />
          <div className="ai-progress-row">
            <span>{progress.done} of {progress.total} part{progress.total === 1 ? "" : "s"} checked · {progress.found} suggestion{progress.found === 1 ? "" : "s"}</span>
            <button type="button" onClick={onStop}>Stop</button>
          </div>
        </div>
      )}
      {suggestions.length > 0 && (
        <div className="ai-suggestions-actions">
          <span>{suggestions.length} suggestion{suggestions.length === 1 ? "" : "s"}</span>
          <button type="button" onClick={() => acceptAllAISuggestions(editor)}>Accept all</button>
          <button type="button" onClick={() => clearAISuggestions(editor)}>Clear</button>
        </div>
      )}
      {!suggestions.length && !progress && (
        <p className="empty-state">
          No AI suggestions. Use AI → Check with AI for the selection or section, or AI → Check manuscript with AI… for everything.
        </p>
      )}
      <ol className="ai-suggestion-list" aria-label="AI suggestions">
        {suggestions.map((suggestion) => {
          const title = sectionAt(editor, suggestion.from);
          const heading = title !== section ? title : null;
          section = title;
          return (
            <li key={suggestion.id} aria-label={`${categories[suggestion.category] ?? suggestion.category}: ${suggestion.explanation}`}>
              {heading !== null && heading !== "" && <h3>{heading}</h3>}
              {suggestion.insert ? <div className="ai-suggestion-change ai-suggestion-addition">
                <span className="ai-addition">Add</span>
                <Markdown text={suggestion.replacement} />
              </div> : <button type="button" className="ai-suggestion-change" onClick={() => show(suggestion)} title="Show in the text">
                <del>{shown(suggestion.original)}</del>
                {suggestion.replacement ? <ins>{shown(suggestion.replacement)}</ins> : <span className="ai-removal">Remove</span>}
              </button>}
              <p className="ai-suggestion-why"><span className="ai-badge">{categories[suggestion.category] ?? suggestion.category}</span> {suggestion.explanation}</p>
              <div className="ai-suggestion-buttons">
                <button type="button" onClick={() => acceptAISuggestion(editor, suggestion)}>Accept</button>
                {suggestion.insert && <button type="button" className="link-button" onClick={() => show(suggestion)}>Show in the text</button>}
                <button type="button" onClick={() => ignoreAISuggestion(editor, suggestion)}>Ignore</button>
                {suggestion.threadId && <button type="button" className="link-button" onClick={() => onOpenComment(suggestion.threadId as string)}>Open comment</button>}
                <span className="ai-suggestion-source">{suggestion.source}</span>
              </div>
            </li>
          );
        })}
      </ol>
    </dialog>
  );
}
