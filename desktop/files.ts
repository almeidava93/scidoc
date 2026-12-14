import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { trusted } from "./storage.ts";

const projectFilter = [{ name: "SciDoc project", extensions: ["scidoc"] }];
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
type Link = { path: string; hash: string };

async function replace(path: string, data: Uint8Array) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, data, { flag: "wx", flush: true, mode: 0o600 });
    await rename(tmp, path);
  } finally { await rm(tmp, { force: true }); }
}

let pending: string | undefined;
export function requestOpen(args: string[], window?: BrowserWindow) {
  const path = args.find(arg => isAbsolute(arg) && extname(arg).toLowerCase() === ".scidoc");
  if (!path) return;
  pending = path;
  window?.webContents.send("open-request");
}

export async function registerFiles(origin: string, secret: string) {
  const file = join(app.getPath("userData"), "project-links.json");
  const links: Record<string, Link> = JSON.parse(await readFile(file, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return "{}";
  }));
  const link = async (id: string, path: string, data: Uint8Array) => {
    links[id] = { path, hash: digest(data) };
    await replace(file, Buffer.from(JSON.stringify(links)));
  };
  const headers = { "x-scidoc-session": secret };
  const current = async () => {
    const response = await fetch(`${origin}/api/manuscript`, { headers });
    const id = response.headers.get("X-SciDoc-Workspace-Id");
    await response.body?.cancel();
    if (!response.ok || !id) throw new Error("Could not identify the active manuscript.");
    return id;
  };
  ipcMain.handle("linked-name", async (event) => {
    trusted(event, origin);
    const saved = links[await current()];
    return saved ? basename(saved.path) : null;
  });
  ipcMain.handle("open-project", async (event, queued: boolean) => {
    trusted(event, origin);
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || (queued && !pending)) return false;
    if (BrowserWindow.getAllWindows().length > 1) throw new Error("Close the other editor windows before changing projects.");
    const path = queued ? pending : (await dialog.showOpenDialog(window, { filters: projectFilter, properties: ["openFile"] })).filePaths[0];
    if (!path) return false;
    if (queued) pending = undefined;
    if (extname(path).toLowerCase() !== ".scidoc" || (await stat(path)).size > 80 * 1024 * 1024) throw new Error("Select a .scidoc project up to 80 MiB.");
    const data = await readFile(path);
    const response = await fetch(`${origin}/api/project?open=1`, { method: "POST", headers, body: data });
    const result = await response.json() as { projectId: string; error?: string };
    if (!response.ok) throw new Error(result.error ?? "Could not open this project.");
    // Opening has committed to a new workspace. Always reload it, even if storing the link fails.
    await link(result.projectId, path, data).catch(() => dialog.showErrorBox("Project opened", "Use Save As to relink this file."));
    return true;
  });
  ipcMain.handle("write-file", async (event, kind: string, id: string, data: Uint8Array) => {
    trusted(event, origin);
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || !["save", "as", "pdf", "docx", "latex"].includes(kind) || !(data instanceof Uint8Array)) throw new Error("Invalid save request.");
    const project = kind === "save" || kind === "as";
    const extension = project ? "scidoc" : kind === "latex" ? "zip" : kind;
    const previous = kind === "save" ? links[id] : undefined;
    const path = previous?.path ?? (await dialog.showSaveDialog(window, {
      defaultPath: `manuscript.${extension}`, filters: project ? projectFilter : [{ name: kind.toUpperCase(), extensions: [extension] }],
    })).filePath;
    if (!path) return null;
    if (extname(path).toLowerCase() !== `.${extension}`) throw new Error(`Choose a .${extension} file.`);
    if (project && await current() !== id) throw new Error("The active project changed. Reopen it before saving.");
    if (previous && await readFile(path).then(digest, () => null) !== previous.hash) {
      throw new Error("The linked file moved or changed on disk. Use Save As to choose a destination.");
    }
    await replace(path, data);
    if (project) await link(id, path, data);
    return basename(path);
  });
}
