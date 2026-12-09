import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Menu } from "./MenuBar.tsx";

type Command = { id: string; label: string; group: string; shortcut?: string; disabled?: boolean; run: () => void };

/** Every menu command, labelled with its menu and the nearest heading so "Word (DOCX)" reads as an export. */
function commandsFrom(menus: Menu[]): Command[] {
  const commands: Command[] = [];
  for (const menu of menus) {
    let heading = "";
    for (const item of menu.items) {
      if ("separator" in item) { heading = ""; continue; }
      if ("heading" in item) { heading = item.heading.replace(/\s*\(.*\)$/u, ""); continue; }
      const group = heading ? `${menu.label} › ${heading}` : menu.label;
      commands.push({ id: `${group} › ${item.label}`, label: item.label, group, shortcut: item.shortcut, disabled: item.disabled, run: item.onSelect });
    }
  }
  return commands;
}

/** Ctrl+Shift+P: search every menu command by name and run it from the keyboard. */
export function CommandPalette({ menus, onClose }: { menus: Menu[]; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listId = useId();
  const commands = useMemo(() => commandsFrom(menus), [menus]);
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  const matches = commands.filter(({ id }) => words.every((word) => id.toLowerCase().includes(word)))
    // Commands whose own name matches come before those matched only by their menu.
    .sort((a, b) => Number(!words.every((w) => a.label.toLowerCase().includes(w))) - Number(!words.every((w) => b.label.toLowerCase().includes(w))));
  const current = matches[Math.min(index, matches.length - 1)];

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  });

  function run(command?: Command) {
    if (!command || command.disabled) return;
    dialog.current?.close();
    // Run after the palette closes so commands that open dialogs or move focus are not undone by it.
    requestAnimationFrame(command.run);
  }

  return (
    <dialog ref={dialog} className="command-palette" aria-label="Command palette" onClose={onClose}>
      <input role="combobox" aria-label="Search commands" aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={current ? `${listId}-${matches.indexOf(current)}` : undefined}
        placeholder="Search commands…" value={query}
        onChange={(event) => { setQuery(event.target.value); setIndex(0); }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") { event.preventDefault(); setIndex((value) => Math.min(value + 1, matches.length - 1)); }
          if (event.key === "ArrowUp") { event.preventDefault(); setIndex((value) => Math.max(value - 1, 0)); }
          if (event.key === "Enter") { event.preventDefault(); run(current); }
        }} />
      <div role="listbox" id={listId} ref={list} aria-label="Commands" className="command-list">
        {matches.map((command, position) => (
          // The search field handles the keyboard for the list.
          <div key={command.id} id={`${listId}-${position}`} role="option" tabIndex={-1} aria-selected={command === current}
            aria-disabled={command.disabled || undefined} onMouseMove={() => setIndex(position)} onClick={() => run(command)} onKeyDown={() => {}}>
            <span className="command-label">{command.label}</span>
            <span className="command-group">{command.group}</span>
            {command.shortcut && <kbd>{command.shortcut}</kbd>}
          </div>
        ))}
      </div>
      {!matches.length && <p className="command-empty">No matching commands</p>}
    </dialog>
  );
}
