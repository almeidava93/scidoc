import { useCallback, useState } from "react";

/** View settings belong to this browser, never to the manuscript. */
export type ViewPreferences = { zoom: number; pageless: boolean; outline: boolean };

const key = "scidoc-view";
const defaults: ViewPreferences = { zoom: 100, pageless: false, outline: true };
export const zoomLevels = [50, 75, 90, 100, 110, 125, 150, 175, 200];

function read(): ViewPreferences {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "{}") as Partial<ViewPreferences>;
    return {
      zoom: zoomLevels.includes(Number(stored.zoom)) ? Number(stored.zoom) : defaults.zoom,
      pageless: typeof stored.pageless === "boolean" ? stored.pageless : defaults.pageless,
      outline: typeof stored.outline === "boolean" ? stored.outline : defaults.outline,
    };
  } catch {
    return defaults;
  }
}

export function useViewPreferences() {
  const [view, setView] = useState(read);
  const update = useCallback((change: Partial<ViewPreferences>) => {
    setView((current) => {
      const next = { ...current, ...change };
      localStorage.setItem(key, JSON.stringify(next));
      return next;
    });
  }, []);
  const zoomBy = useCallback((step: -1 | 1) => {
    setView((current) => {
      const index = zoomLevels.indexOf(current.zoom);
      const zoom = zoomLevels[Math.min(zoomLevels.length - 1, Math.max(0, index + step))] ?? defaults.zoom;
      const next = { ...current, zoom };
      localStorage.setItem(key, JSON.stringify(next));
      return next;
    });
  }, []);
  return { view, update, zoomBy };
}
