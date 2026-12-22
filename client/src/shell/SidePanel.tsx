import { type KeyboardEvent, type ReactNode, useRef } from "react";
import { Icon } from "./Icon.tsx";

export type PanelName = "comments" | "references" | "chat" | "versions" | "profiles";

/** A side panel's Close button, shown at the end of the tabs. */
export function PanelClose({ onClose }: { onClose: () => void }) {
  return <button type="button" className="icon-button panel-close" aria-label="Close" title="Close" onClick={onClose}><Icon name="close" size={16} /></button>;
}

/** The panel beside the page, with tabs to go from one to another without closing it first. */
export function SidePanel({ current, commentCount, onOpen, children }: {
  current: PanelName; commentCount: number; onOpen: (panel: PanelName) => void; children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const tabs: { name: PanelName; label: string; count?: number }[] = [
    { name: "comments", label: "Comments", count: commentCount },
    { name: "references", label: "References" },
    { name: "chat", label: "Chat" },
    { name: "versions", label: "Versions" },
    // Opened from the menus, now and then: it takes a tab only while it shows.
    ...(current === "profiles" ? [{ name: "profiles" as const, label: "Profiles" }] : []),
  ];
  /** The arrow keys move between the tabs; Enter opens one, since a panel takes the focus as it opens. */
  function onKeyDown(event: KeyboardEvent) {
    const items = [...list.current?.querySelectorAll<HTMLElement>("[role=tab]") ?? []];
    const from = items.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowRight: from + 1, ArrowLeft: from - 1, Home: 0, End: items.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[(next + items.length) % items.length]?.focus();
  }
  return (
    <aside className={`side-dock${current === "chat" ? " is-chat" : ""}`} aria-label="Side panel">
      <div className="side-tabs" role="tablist" aria-label="Side panels" ref={list} onKeyDown={onKeyDown}>
        {tabs.map(({ name, label, count }) => (
          <button key={name} type="button" role="tab" className="side-tab" aria-selected={name === current} tabIndex={name === current ? 0 : -1}
            onClick={() => { if (name !== current) onOpen(name); }}>
            {label}{count ? <>{" "}<span className="side-tab-count">{count}</span></> : null}
          </button>
        ))}
      </div>
      {children}
    </aside>
  );
}
