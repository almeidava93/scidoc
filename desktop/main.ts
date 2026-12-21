import { randomBytes } from "node:crypto";
import { cp, readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app, BrowserWindow, dialog, session, shell, systemPreferences, utilityProcess } from "electron";

import { registerUpdates, finishQuit, cancelRestart } from "./updates.ts";
import { registerFiles, requestOpen } from "./files.ts";
import { registerStorage } from "./storage.ts";

const secret = randomBytes(32).toString("hex");
let origin = "";
let child: Electron.UtilityProcess | undefined;
let stopping = false;
let primary: BrowserWindow | undefined;

function failed(error: unknown) {
  if (stopping) return;
  stopping = true;
  dialog.showErrorBox("SciDoc could not continue", `${String(error)}\nPlease reopen SciDoc to recover your work.`);
  child?.kill();
  app.exit(1);
}

function configureSession() {
  const client = session.defaultSession;
  // The one permission SciDoc's page may have is the microphone, for dictation in the AI chat. Cameras, screens and
  // everything else are refused, as are requests from any other page.
  const ours = (url: string | undefined) => {
    try {
      return Boolean(url) && new URL(url as string).origin === origin;
    } catch {
      return false;
    }
  };
  client.setPermissionRequestHandler((_web, permission, reply, details) => {
    const types = (details as Electron.MediaAccessPermissionRequest).mediaTypes ?? [];
    if (permission !== "media" || !ours(details.requestingUrl) || !types.length || types.some((type) => type !== "audio")) return reply(false);
    // macOS asks the user once, then remembers the answer in System Settings → Privacy & Security → Microphone.
    if (process.platform === "darwin") void systemPreferences.askForMediaAccess("microphone").then(reply, () => reply(false));
    else reply(true);
  });
  client.setPermissionCheckHandler((_web, permission, requestingOrigin, details) =>
    permission === "media" && ours(requestingOrigin) && (details as { mediaType?: string }).mediaType === "audio");
  client.webRequest.onBeforeSendHeaders((request, reply) => {
    const url = new URL(request.url);
    if (url.origin === origin || url.origin === origin.replace("http:", "ws:")) {
      request.requestHeaders["X-SciDoc-Session"] = secret;
      reply({ requestHeaders: request.requestHeaders });
    } else {
      reply({ cancel: !["blob:", "data:"].includes(url.protocol) });
    }
  });
}

function openWindow(live = false) {
  if (!origin || stopping) return;
  const window = new BrowserWindow({
    width: 1360, height: 900, minWidth: 720, minHeight: 480, show: false,
    autoHideMenuBar: true, title: "SciDoc",
    webPreferences: { preload: join(import.meta.dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  if (!live) {
    primary = window;
    window.once("closed", () => { primary = undefined; });
  }
  const editor = new URL(live ? "/?live=1" : "/", origin).href;
  window.webContents.on("will-navigate", (event, url) => {
    if (url !== editor) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url === `${origin}/?live=1`) openWindow(true);
    else if (/^https?:\/\//iu.test(url) && new URL(url).origin !== origin) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-prevent-unload", (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: "warning", message: "Some changes are still pending.",
      buttons: ["Keep editing", "Leave anyway"], defaultId: 0, cancelId: 0,
    });
    if (choice === 1) event.preventDefault();
    else cancelRestart();
  });
  window.once("ready-to-show", () => window.show());
  void window.loadURL(editor).catch(failed);
}

function focusEditor() {
  if (!primary) return openWindow();
  if (primary.isMinimized()) primary.restore();
  primary.show();
  primary.focus();
}

async function launch() {
  await app.whenReady();
  const data = app.getPath("userData");
  process.env.SCIDOC_WORKSPACE ??= join(data, "manuscripts", "workspace");
  process.env.SCIDOC_AI_CONFIG_DIR ??= data;
  process.env.SCIDOC_PROOFING_DIR = join(data, "proofreading");
  if (app.isPackaged) {
    process.env.SCIDOC_GIT_DIR = join(process.resourcesPath, "git");
    process.env.SCIDOC_TOOLS_DIR = join(process.resourcesPath, "tools");
    const seed = join(process.env.SCIDOC_TOOLS_DIR, "tectonic-cache");
    const cache = join(data, "tectonic-cache");
    const marker = join(cache, ".scidoc-warm");
    const version = await readFile(join(seed, ".scidoc-warm"), "utf8");
    if (await readFile(marker, "utf8").catch(() => "") !== version) {
      await mkdir(cache, { recursive: true });
      await cp(seed, cache, { recursive: true, filter: path => !path.endsWith(".scidoc-warm") });
      await writeFile(marker, version);
    }
    process.env.SCIDOC_TEX_CACHE = cache;
  } else process.env.SCIDOC_TOOLS_DIR ??= join(app.getAppPath(), ".tools");
  configureSession();
  child = utilityProcess.fork(join(import.meta.dirname, "backend.js"), [], { serviceName: "SciDoc workspace" });
  const timeout = setTimeout(() => failed("Workspace startup timed out."), 60_000);
  child.once("exit", (code) => {
    clearTimeout(timeout);
    child = undefined;
    if (stopping) finishQuit();
    else failed(`The workspace process exited (code ${code}).`);
  });
  child.once("message", async (message) => {
    clearTimeout(timeout);
    if (!message.origin) return failed(message.error);
    origin = message.origin;
    try {
      registerStorage(origin);
      registerUpdates(origin);
      await registerFiles(origin, secret);
    } catch (error) { return failed(error); }
    openWindow();
  });
  child.postMessage({ secret });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  requestOpen(process.argv.slice(1));
  app.on("second-instance", (_event, argv) => { requestOpen(argv.slice(1), primary); focusEditor(); });
  app.on("open-file", (event, path) => {
    event.preventDefault();
    requestOpen([path], primary);
    if (origin) focusEditor();
  });
  app.on("activate", focusEditor);
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
  app.on("will-quit", (event) => {
    if (!child) return;
    event.preventDefault();
    if (!stopping) {
      stopping = true;
      child.postMessage("stop");
      setTimeout(() => child?.kill(), 10_000).unref();
    }
  });
  launch().catch(failed);
}
