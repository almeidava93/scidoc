import { storage } from "../storage.ts";
import { useCallback, useState } from "react";

/** View settings belong to this browser, never to the manuscript. */
export type Theme = "system" | "light" | "dark";
/** What can show in the margin beside the page (MarginRail.tsx). */
export type MarginKind = "comments" | "references" | "assistant";
export type ViewPreferences = { zoom: number; pageless: boolean; outline: boolean; theme: Theme; proofing: boolean; margin: Record<MarginKind, boolean> };

const key = "scidoc-view";
const defaults: ViewPreferences = { zoom: 100, pageless: false, outline: true, theme: "system", proofing: true,
  margin: { comments: true, references: true, assistant: true } };
const themes: Theme[] = ["system", "light", "dark"];
export const zoomLevels = [50, 75, 90, 100, 110, 125, 150, 175, 200];

function read(): ViewPreferences {
  try {
    const stored = JSON.parse(storage.getItem(key) ?? "{}") as Partial<ViewPreferences>;
    return {
      zoom: zoomLevels.includes(Number(stored.zoom)) ? Number(stored.zoom) : defaults.zoom,
      pageless: typeof stored.pageless === "boolean" ? stored.pageless : defaults.pageless,
      outline: typeof stored.outline === "boolean" ? stored.outline : defaults.outline,
      theme: themes.includes(stored.theme as Theme) ? stored.theme as Theme : defaults.theme,
      proofing: typeof stored.proofing === "boolean" ? stored.proofing : defaults.proofing,
      margin: {
        comments: stored.margin?.comments !== false,
        references: stored.margin?.references !== false,
        assistant: stored.margin?.assistant !== false,
      },
    };
  } catch {
    return defaults;
  }
}

/** Applies the theme to the page; "system" follows the operating system's light or dark setting. */
export function applyTheme(theme: Theme = read().theme) {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function useViewPreferences() {
  const [view, setView] = useState(read);
  const update = useCallback((change: Partial<ViewPreferences>) => {
    setView((current) => {
      const next = { ...current, ...change };
      storage.setItem(key, JSON.stringify(next));
      return next;
    });
  }, []);
  const zoomBy = useCallback((step: -1 | 1) => {
    setView((current) => {
      const index = zoomLevels.indexOf(current.zoom);
      const zoom = zoomLevels[Math.min(zoomLevels.length - 1, Math.max(0, index + step))] ?? defaults.zoom;
      const next = { ...current, zoom };
      storage.setItem(key, JSON.stringify(next));
      return next;
    });
  }, []);
  return { view, update, zoomBy };
}
