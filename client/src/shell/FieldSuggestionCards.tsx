import type { Editor } from "@tiptap/react";
import { useSyncExternalStore } from "react";
import { acceptAISuggestion, ignoreAISuggestion } from "./aiCheck.ts";
import { fieldSuggestions, subscribeFieldSuggestions } from "./fieldSuggestions.ts";

/**
 * The AI's suggestions for a field such as the title or the abstract, under it: the text it changes struck through,
 * the new text, why, and Accept or Ignore. A plain text field cannot show them inside it, as the main text does.
 */
export function FieldSuggestions({ editor, field, name }: { editor: Editor | null; field: string; name: string }) {
  const all = useSyncExternalStore(subscribeFieldSuggestions, fieldSuggestions);
  const mine = all.filter((suggestion) => suggestion.field === field);
  if (!editor || !mine.length) return null;
  return (
    <ul className="field-suggestions" aria-label={`Suggested changes to the ${name.toLowerCase()}`}>
      {mine.map((suggestion) => (
        <li key={suggestion.id} className="field-suggestion" aria-label={`Suggested edit: ${suggestion.explanation}`}>
          <p className="ai-suggestion-change">
            {suggestion.original && <del>{suggestion.original}</del>}
            {suggestion.replacement ? <ins>{suggestion.replacement}</ins> : <span className="ai-removal">Remove</span>}
          </p>
          <p className="ai-suggestion-why">{suggestion.explanation} <span className="field-suggestion-source">{suggestion.source}</span></p>
          <div className="ai-suggestion-buttons">
            <button type="button" className="chat-accept" onClick={() => acceptAISuggestion(editor, suggestion)}>Accept</button>
            <button type="button" onClick={() => ignoreAISuggestion(editor, suggestion)}>Ignore</button>
          </div>
        </li>
      ))}
    </ul>
  );
}
