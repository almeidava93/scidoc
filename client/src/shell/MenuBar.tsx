import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Icon } from "./Icon.tsx";

export type MenuItem =
  | {
    label: string; shortcut?: string; disabled?: boolean; checked?: boolean; onSelect: () => void;
    /** A short second line saying what the command does, when its name alone is not clear. */
    description?: string;
  }
  | { separator: true }
  | { heading: string; note?: boolean };

export type Menu = { label: string; items: MenuItem[] };

export const mod = typeof navigator !== "undefined" && /Mac|iPhone|iPad/u.test(navigator.platform) ? "⌘" : "Ctrl+";

const enabledItems = '[role^="menuitem"]:not([aria-disabled="true"])';

/** Moves between a menu's commands with the arrow keys, Home and End. Answers whether it used the key. */
function moveFocus(event: KeyboardEvent<HTMLElement>) {
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(enabledItems)];
  const current = items.indexOf(document.activeElement as HTMLElement);
  const next = { ArrowDown: current + 1, ArrowUp: current - 1, Home: 0, End: items.length - 1 }[event.key];
  if (next === undefined) return false;
  event.preventDefault();
  items[(next + items.length) % items.length]?.focus();
  return true;
}

function MenuItems({ items, onDone }: { items: MenuItem[]; onDone: () => void }): ReactNode {
  return items.map((item, position) => {
    const previous = items[position - 1];
    if ("separator" in item) return <hr key={`after-${previous && "label" in previous ? previous.label : position}`} className="menu-separator" />;
    if ("heading" in item) return <div key={item.heading} className="menu-heading" aria-hidden="true">{item.heading}</div>;
    const select = () => {
      if (item.disabled) return;
      onDone();
      item.onSelect();
    };
    const content = <>
      <span className="menu-check">{item.checked && <Icon name="check" size={14} />}</span>
      <span className="menu-label">{item.label}{item.description && <small className="menu-description">{item.description}</small>}</span>
      {item.shortcut && <kbd>{item.shortcut}</kbd>}
    </>;
    // The description is read after the name, not as part of it, so the name stays short to say or search for.
    const described = item.description ? { "aria-label": item.label, "aria-description": item.description } : {};
    return item.checked === undefined
      ? <button key={item.label} type="button" tabIndex={-1} role="menuitem" aria-disabled={item.disabled || undefined} onClick={select} {...described}>{content}</button>
      : <button key={item.label} type="button" tabIndex={-1} role="menuitemcheckbox" aria-checked={item.checked}
        aria-disabled={item.disabled || undefined} onClick={select} {...described}>{content}</button>;
  });
}

/** Closes a popup when the pointer goes down outside `area`. */
function useCloseOutside(open: boolean, area: React.RefObject<HTMLElement | null>, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!area.current?.contains(event.target as Node)) latest.current(); };
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
  }, [open, area]);
}

/**
 * Every command, behind one button: the menus (File, Edit, View, …) on the left and the chosen menu's commands beside
 * them, so a command is two clicks away. F10 opens it from the keyboard, as in desktop apps.
 */
export function MainMenu({ menus }: { menus: Menu[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const names = useRef<(HTMLButtonElement | null)[]>([]);
  const hover = useRef(0);
  const close = (focus = false) => {
    window.clearTimeout(hover.current);
    setOpen(null);
    if (focus) button.current?.focus();
  };
  useCloseOutside(open !== null, area, () => close());

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "F10" || event.shiftKey || event.ctrlKey || event.altKey || document.querySelector("dialog:modal")) return;
      event.preventDefault();
      setOpen((current) => current === null ? 0 : null);
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); window.clearTimeout(hover.current); };
  }, []);

  const opened = open !== null;
  useEffect(() => { if (opened) names.current[0]?.focus(); }, [opened]);

  function show(index: number) {
    window.clearTimeout(hover.current);
    const next = (index + menus.length) % menus.length;
    setOpen(next);
    names.current[next]?.focus();
  }

  function onNamesKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (open === null) return;
    const next = { ArrowDown: open + 1, ArrowUp: open - 1, Home: 0, End: menus.length - 1 }[event.key];
    if (next !== undefined) show(next);
    else if (event.key === "ArrowRight" || event.key === "Enter" || event.key === " ") {
      area.current?.querySelector<HTMLElement>(`.menu-commands ${enabledItems}`)?.focus();
    } else return;
    event.preventDefault();
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape and Tab close the menu from anywhere in it.
    <div className="main-menu" ref={area} onKeyDown={(event) => {
      if (open === null) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
      if (event.key === "Tab") close();
    }}>
      <button type="button" ref={button} className="icon-button main-menu-button" aria-label="Main menu" title="Main menu (F10)" aria-haspopup="menu" aria-expanded={opened}
        onClick={() => opened ? close() : setOpen(0)}>
        <Icon name="menu" size={20} />
      </button>
      {open !== null && <div className="menu-sheet">
        <div className="menu-names" role="menubar" aria-label="Main menu" aria-orientation="vertical" onKeyDown={onNamesKeyDown}>
          {menus.map((menu, index) => (
            <button key={menu.label} type="button" role="menuitem" className="menu-name" aria-haspopup="menu" aria-expanded={open === index}
              tabIndex={open === index ? 0 : -1} ref={(element) => { names.current[index] = element; }}
              onClick={() => show(index)}
              // A short wait, so crossing a name on the way to a command doesn't change the menu.
              onPointerEnter={(event) => {
                window.clearTimeout(hover.current);
                if (event.pointerType === "mouse") hover.current = window.setTimeout(() => setOpen(index), 120);
              }}
              onPointerLeave={() => window.clearTimeout(hover.current)}>
              {menu.label}<Icon name="chevronRight" size={14} />
            </button>
          ))}
        </div>
        <div className="menu-commands" role="menu" aria-label={menus[open].label} onKeyDown={(event) => {
          if (event.key === "ArrowLeft") { event.preventDefault(); names.current[open]?.focus(); } else moveFocus(event);
        }}>
          <MenuItems items={menus[open].items} onDone={() => close()} />
        </div>
      </div>}
    </div>
  );
}

/** A button that opens a single menu, such as Export. */
export function MenuButton({ label, items, className, disabled }: { label: string; items: MenuItem[]; className?: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  useCloseOutside(open, area, () => setOpen(false));
  useEffect(() => { if (open) area.current?.querySelector<HTMLElement>(`.menu-popup ${enabledItems}`)?.focus(); }, [open]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape and Tab close the menu from anywhere in it.
    <div className="menu" ref={area} onKeyDown={(event) => {
      if (!open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        area.current?.querySelector("button")?.focus();
      }
      if (event.key === "Tab") setOpen(false);
    }}>
      <button type="button" className={className} disabled={disabled} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}<Icon name="chevronDown" size={14} />
      </button>
      {open && <div className="menu-popup" role="menu" aria-label={label} onKeyDown={moveFocus}>
        <MenuItems items={items} onDone={() => setOpen(false)} />
      </div>}
    </div>
  );
}
