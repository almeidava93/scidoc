import { type KeyboardEvent, useEffect, useRef, useState } from "react";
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

/** A desktop-style menu bar (File, Edit, View, …) following the WAI-ARIA menu button pattern. */
export function MenuBar({ menus }: { menus: Menu[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (open === null) return;
    const close = (event: PointerEvent) => {
      if (!bar.current?.contains(event.target as Node)) setOpen(null);
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);

  useEffect(() => {
    if (open === null) return;
    bar.current?.querySelector<HTMLElement>(`[data-menu="${open}"] .menu-popup [role^="menuitem"]:not([aria-disabled="true"])`)?.focus();
  }, [open]);

  function move(index: number) {
    const next = (index + menus.length) % menus.length;
    setOpen(next);
    buttons.current[next]?.focus();
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>, index: number) {
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])')];
    const current = items.indexOf(document.activeElement as HTMLElement);
    const focus = (position: number) => items[(position + items.length) % items.length]?.focus();
    switch (event.key) {
      case "ArrowDown": focus(current + 1); break;
      case "ArrowUp": focus(current - 1); break;
      case "Home": focus(0); break;
      case "End": focus(items.length - 1); break;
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
              {menu.items.map((item, position) => {
                const previous = menu.items[position - 1];
                if ("separator" in item) return <hr key={`after-${previous && "label" in previous ? previous.label : position}`} className="menu-separator" />;
                if ("heading" in item) return <div key={item.heading} className="menu-heading" aria-hidden="true">{item.heading}</div>;
                const select = () => {
                  if (item.disabled) return;
                  setOpen(null);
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
              })}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

