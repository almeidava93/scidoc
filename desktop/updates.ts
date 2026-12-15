import { readFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import updater from "electron-updater";
import { trusted } from "./storage.ts";

const releases = "https://github.com/almeidava93/scidoc/releases/latest";
let busy = false;
let downloaded = "";
let restart = false;

export function cancelRestart() { restart = false; }

// Called only after every window agreed to close and the backend drained its queue.
export function finishQuit() {
  if (!restart) return app.quit();
  restart = false;
  updater.autoUpdater.quitAndInstall();
}

export function registerUpdates(origin: string) {
  const enabled = app.isPackaged && JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8")).releaseBuild;
  const auto = updater.autoUpdater;
  auto.autoDownload = false;
  auto.autoInstallOnAppQuit = false;
  auto.allowPrerelease = false;
  auto.allowDowngrade = false;
  auto.on("error", error => console.error("Update failed", error.message));
  auto.on("download-progress", ({ percent }) => {
    for (const window of BrowserWindow.getAllWindows()) window.setProgressBar(percent / 100);
  });

  async function check(manual: boolean) {
    if (busy) return;
    busy = true;
    const version = `SciDoc ${app.getVersion()}`;
    try {
      if (!enabled || (process.platform === "linux" && !process.env.APPIMAGE)) {
        if (manual) {
          const result = await dialog.showMessageBox({
            message: version, detail: enabled ? "Install a newer Debian package with your package manager." : "Automatic updates are disabled in this test build.",
            buttons: ["Close", "View releases"], cancelId: 0,
          });
          if (result.response === 1) await shell.openExternal(releases);
        }
        return;
      }
      if (!downloaded) {
        const result = await auto.checkForUpdates();
        if (!result?.isUpdateAvailable) {
          if (manual) await dialog.showMessageBox({ message: version, detail: "No newer stable release is available." });
          return;
        }
        const next = result.updateInfo.version;
        const choice = await dialog.showMessageBox({
          message: `SciDoc ${next} is available`, detail: `You have ${version}. You can keep editing during the download.`,
          buttons: ["Download", "Later"], cancelId: 1,
        });
        if (choice.response !== 0) return;
        await auto.downloadUpdate(result.cancellationToken);
        downloaded = next;
      }
      const choice = await dialog.showMessageBox({
        message: `SciDoc ${downloaded} is ready`, detail: "Save your work before restarting. You can return to Help → Check for updates later.",
        buttons: ["Restart and install", "Later"], defaultId: 1, cancelId: 1,
      });
      if (choice.response === 0) {
        restart = true;
        app.quit();
      }
    } catch (error) {
      if (manual || downloaded) await dialog.showMessageBox({
        type: "warning", message: "The update could not be completed", detail: `${String(error)}\nTry again from Help → Check for updates.`,
      });
    } finally {
      busy = false;
      for (const window of BrowserWindow.getAllWindows()) window.setProgressBar(-1);
    }
  }
  ipcMain.handle("updates", event => {
    trusted(event, origin);
    return check(true);
  });
  if (enabled) setTimeout(() => void check(false), 30_000).unref();
}
