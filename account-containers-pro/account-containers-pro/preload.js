"use strict";
const { contextBridge, ipcRenderer } = require("electron");

// The only doors between the app window and the system. The websites themselves never get any of this.
contextBridge.exposeInMainWorld("api", {
  info: () => ipcRenderer.invoke("app:info"),
  loadState: () => ipcRenderer.invoke("state:load"),
  saveState: (json) => ipcRenderer.send("state:save", json),
  setupSession: (accountId, proxy) => ipcRenderer.invoke("session:setup", accountId, proxy),
  setProxy: (accountId, proxy) => ipcRenderer.invoke("session:proxy", accountId, proxy),
  wipeAccount: (accountId) => ipcRenderer.invoke("account:wipe", accountId),
  nav: (wcId, action) => ipcRenderer.invoke("nav", { id: wcId, action }),
  find: (wcId, text, forward, next) => ipcRenderer.invoke("find", { id: wcId, text, forward, next }),
  stopFind: (wcId) => ipcRenderer.invoke("find:stop", wcId),
  exportData: (json) => ipcRenderer.invoke("data:export", json),
  importData: () => ipcRenderer.invoke("data:import"),
  importFromStandard: () => ipcRenderer.invoke("data:import-standard"),
  openDataFolder: () => ipcRenderer.invoke("data:open-folder"),
  showFile: (p) => ipcRenderer.invoke("file:show", p),
  getStartup: () => ipcRenderer.invoke("startup:get"),
  setStartup: (on) => ipcRenderer.invoke("startup:set", on),
  onCommand: (cb) => ipcRenderer.on("cmd", (_e, name) => cb(name)),
  onOpenTab: (cb) => ipcRenderer.on("open-tab", (_e, d) => cb(d)),
  onDownload: (cb) => ipcRenderer.on("download-done", (_e, d) => cb(d)),
  platform: process.platform
});
