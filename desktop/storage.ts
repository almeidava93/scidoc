import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, ipcMain } from "electron";

const keys = new Set(["scidoc-view", "scidoc-dictionary", "scidoc-comment-author", "scidoc-unlinked-project", "scidoc-ai-review-request"]);

export function trusted(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, origin: string) {
  if (!origin || event.senderFrame !== event.sender.mainFrame || new URL(event.sender.getURL()).origin !== origin) {
    throw new Error("Invalid desktop request.");
  }
}

// The HTTP port changes on launch. Store only the editor's named settings outside Chromium.
export function registerStorage(origin: string) {
  const path = join(app.getPath("userData"), "editor-settings.json");
  const prefs: Record<string, string> = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  ipcMain.on("preference", (event, key: string, value?: string | null) => {
    let result: string | null = null;
    try {
      trusted(event, origin);
      if (!keys.has(key)) return;
      if (value === undefined) {
        result = prefs[key] ?? null;
        return;
      }
      if (value === null) delete prefs[key];
      else if (typeof value === "string" && value.length < 2_000_000) prefs[key] = value;
      else return;
      writeFileSync(`${path}.tmp`, JSON.stringify(prefs), { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
    } catch (error) {
      console.error("Could not access editor preferences", error);
    } finally {
      event.returnValue = result;
    }
  });
}
