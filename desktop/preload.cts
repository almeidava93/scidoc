const { contextBridge, ipcRenderer } = require("electron") as typeof import("electron");

contextBridge.exposeInMainWorld("sciDoc", {
  preferences: {
    getItem: (key: string) => ipcRenderer.sendSync("preference", key),
    setItem: (key: string, value: string) => ipcRenderer.sendSync("preference", key, value),
    removeItem: (key: string) => ipcRenderer.sendSync("preference", key, null),
  },
});
