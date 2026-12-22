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

/** A desktop-style menu bar (File, Edit, View, …) following the WAI-ARIA menu button pattern. */
export function MenuBar({ menus }: { menus: Menu[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  useCloseOutside(open !== null, bar, () => setOpen(null));

  useEffect(() => {
    if (open === null) return;
    bar.current?.querySelector<HTMLElement>(`[data-menu="${open}"] .menu-popup ${enabledItems}`)?.focus();
  }, [open]);

  function move(index: number) {
    const next = (index + menus.length) % menus.length;
    setOpen(next);
    buttons.current[next]?.focus();
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>, index: number) {
    if (moveFocus(event)) return;
    switch (event.key) {
      case "ArrowRight": move(index + 1); break;
      case "ArrowLeft": move(index - 1); break;
      case "Escape": setOpen(null); buttons.current[index]?.focus(); break;
      case "Tab": setOpen(null); return;
      default: return;
    }
    event.preventDefault();
  }

  return (
    <div className="menu-bar" role="menubar" aria-label="Main menu" ref={bar}>
      {menus.map((menu, index) => (
        <div className="menu" key={menu.label} data-menu={index}>
          <button type="button" role="menuitem" className="menu-button" aria-haspopup="menu" aria-expanded={open === index}
            ref={(element) => { buttons.current[index] = element; }}
            onClick={() => setOpen(open === index ? null : index)}
            onPointerEnter={() => { if (open !== null && open !== index) setOpen(index); }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") { event.preventDefault(); setOpen(index); }
              if (event.key === "ArrowRight") { event.preventDefault(); buttons.current[(index + 1) % menus.length]?.focus(); }
              if (event.key === "ArrowLeft") { event.preventDefault(); buttons.current[(index - 1 + menus.length) % menus.length]?.focus(); }
            }}>
            {menu.label}
          </button>
          {open === index && (
            <div className="menu-popup" role="menu" aria-label={menu.label} onKeyDown={(event) => onMenuKeyDown(event, index)}>
              <MenuItems items={menu.items} onDone={() => setOpen(null)} />
            </div>
          )}
        </div>
      ))}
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
