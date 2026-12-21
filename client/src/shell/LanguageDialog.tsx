import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "./Icon.tsx";
import { documentLanguages } from "./languages.ts";
import { proofingAvailable } from "./proofing.ts";

/**
 * Tools → Document language…: a short searchable list instead of one menu item per language.
 * Typing filters by name or tag; Enter picks the first match.
 */
export function LanguageDialog({ language, onChange, onClose }: {
  language: string; onChange: (tag: string) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const listId = useId();
  const terms = query.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const matches = documentLanguages(language)
    .filter(([tag, name]) => terms.every((term) => `${name} ${tag}`.toLocaleLowerCase().includes(term)));

  useEffect(() => {
    dialog.current?.showModal();
    search.current?.focus();
  }, []);

  function choose(tag: string) {
    if (tag !== language) onChange(tag);
    dialog.current?.close();
  }

  return (
    <dialog ref={dialog} className="small-dialog language-dialog" aria-labelledby={`${listId}-title`} onClose={onClose}>
      <header className="dialog-header">
        <h2 id={`${listId}-title`}>Document language</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <input ref={search} type="search" aria-label="Search languages" placeholder="Search languages" value={query} aria-controls={listId}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && matches[0]) { event.preventDefault(); choose(matches[0][0]); }
          if (event.key === "ArrowDown") { event.preventDefault(); dialog.current?.querySelector<HTMLButtonElement>(".language-option")?.focus(); }
        }} />
      <ul id={listId} className="language-options" aria-label="Languages">
        {matches.map(([tag, name]) => (
          <li key={tag}>
            <button type="button" className="language-option" aria-current={tag === language || undefined} onClick={() => choose(tag)}
              onKeyDown={(event) => {
                const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
                if (!step) return;
                event.preventDefault();
                const options = [...(dialog.current?.querySelectorAll<HTMLButtonElement>(".language-option") ?? [])];
                const next = options.indexOf(event.currentTarget) + step;
                (next < 0 ? search.current : options[Math.min(next, options.length - 1)])?.focus();
              }}>
              <span className="language-check">{tag === language && <Icon name="check" size={14} />}</span>
              <span>{name}<small>{tag}{proofingAvailable(tag) ? " · spelling and grammar" : ""}</small></span>
            </button>
          </li>
        ))}
      </ul>
      {!matches.length && <p className="ai-note">No language matches “{query}”.</p>}
      <p className="ai-note">Spelling and grammar checks, the AI chat and exports follow the document language.</p>
    </dialog>
  );
}
