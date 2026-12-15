const { contextBridge, ipcRenderer } = require("electron") as typeof import("electron");

contextBridge.exposeInMainWorld("sciDoc", {
  checkUpdates: () => ipcRenderer.invoke("updates"),
  linkedName: () => ipcRenderer.invoke("linked-name"),
  openProject: (queued: boolean) => ipcRenderer.invoke("open-project", queued),
  writeFile: (kind: string, id: string, data: Uint8Array) => ipcRenderer.invoke("write-file", kind, id, data),
  onOpen: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on("open-request", listener);
    return () => { ipcRenderer.removeListener("open-request", listener); };
  },
  preferences: {
    getItem: (key: string) => ipcRenderer.sendSync("preference", key),
    setItem: (key: string, value: string) => ipcRenderer.sendSync("preference", key, value),
    removeItem: (key: string) => ipcRenderer.sendSync("preference", key, null),
  },
});
