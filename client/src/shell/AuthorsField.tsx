import { type KeyboardEvent, useState } from "react";
import { Icon } from "./Icon.tsx";

/** Authors as removable chips. The manuscript keeps them as one newline-separated value. */
export function AuthorsField({ value, onChange, disabled }: { value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const authors = value.split("\n").map((author) => author.trim()).filter(Boolean);
  const [draft, setDraft] = useState("");

  function commit(text = draft) {
    const added = text.split(/[\n;]/u).map((author) => author.trim()).filter(Boolean);
    if (added.length) onChange([...authors, ...added].join("\n"));
    setDraft("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === ";") {
      event.preventDefault();
      commit();
    } else if (event.key === "Backspace" && !draft && authors.length) {
      event.preventDefault();
      setDraft(authors.at(-1) ?? "");
      onChange(authors.slice(0, -1).join("\n"));
    }
  }

  return (
    <fieldset className="authors-field">
      <legend className="field-label">Authors</legend>
      <ul className="author-chips" aria-label="Authors">
        {authors.map((author, index) => (
          <li key={`${author}#${authors.slice(0, index).filter((other) => other === author).length}`} className="author-chip">
            <span>{author}</span>
            <button type="button" aria-label={`Remove ${author}`} disabled={disabled}
              onClick={() => onChange(authors.filter((_, position) => position !== index).join("\n"))}>
              <Icon name="close" size={12} />
            </button>
          </li>
        ))}
        <li className="author-input">
          <input aria-label="Add author" placeholder={authors.length ? "Add author" : "Add authors, press Enter after each"}
            value={draft} disabled={disabled} onKeyDown={onKeyDown} onBlur={() => commit()}
            onChange={(event) => setDraft(event.target.value)}
            onPaste={(event) => {
              const text = event.clipboardData.getData("text");
              if (/[\n;]/u.test(text)) { event.preventDefault(); commit(`${draft}${text}`); }
            }} />
        </li>
      </ul>
    </fieldset>
  );
}
