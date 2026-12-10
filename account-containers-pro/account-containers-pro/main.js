"use strict";
// Account Containers (desktop) — main process. Shared by the standard and the Pro edition.
// Every account is a separate Electron session ("partition") stored on disk: its own cookies,
// localStorage, IndexedDB, cache and service workers. Nothing is shared between accounts, so one
// account logging out can never touch another, and nothing rewrites network traffic (no lag).
const { app, BrowserWindow, ipcMain, session, Menu, shell, clipboard, webContents, dialog } = require("electron");
const path = require("path");
const fs = require("fs");

const pkg = require("./package.json");
const EDITION = process.env.AC_EDITION || pkg.edition || "standard";
const PRO = EDITION === "pro";
const isMac = process.platform === "darwin";
if (!app.requestSingleInstanceLock()) app.quit();

const PART_PREFIX = "persist:acct-";
const partitionFor = (id) => PART_PREFIX + String(id).replace(/[^\w-]/g, "");
let win = null;

ipcMain.handle("app:info", () => ({ edition: EDITION, version: pkg.version, userData: app.getPath("userData") }));

/* ───────────── saved state (accounts + open tabs) ───────────── */

const stateFile = () => path.join(app.getPath("userData"), "containers-state.json");
let pendingState = null;
let saveTimer = null;

function writeStateNow() {
  if (pendingState === null) return;
  const file = stateFile();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, pendingState);
    if (fs.existsSync(file)) { try { fs.copyFileSync(file, file + ".bak"); } catch (e) { /* ignore */ } }
    fs.renameSync(tmp, file);          // atomic: never leaves a half-written file
    pendingState = null;
  } catch (e) { console.error("Could not save state", e); }
}

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return null; } }
function readState() {
  return readJson(stateFile()) || readJson(stateFile() + ".bak");
}

ipcMain.handle("state:load", () => readState());
ipcMain.on("state:save", (_e, json) => {
  if (typeof json !== "string" || json.length > 20e6) return;
  pendingState = json;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeStateNow, 500);
});

/* ───────────── sessions ───────────── */

function chromeUserAgent() {
  const major = String(process.versions.chrome || "130").split(".")[0];
  const platform = process.platform === "win32" ? "Windows NT 10.0; Win64; x64"
    : process.platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : "X11; Linux x86_64";
  // Looks like normal Chrome (no "Electron" / app name), which Google and others expect.
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

// Chromium forgets "session cookies" (no expiry date) when the app closes — that is exactly what
// logs people out after a restart. We rewrite each one with a far-future expiry so it is kept on disk.
function keepSessionCookie(ses, cookie) {
  if (!cookie.session) return Promise.resolve();
  const host = String(cookie.domain || "").replace(/^\./, "");
  if (!host) return Promise.resolve();
  const details = {
    url: (cookie.secure ? "https://" : "http://") + host + (cookie.path || "/"),
    name: cookie.name,
    value: cookie.value,
    path: cookie.path || "/",
    secure: !!cookie.secure,
    httpOnly: !!cookie.httpOnly,
    sameSite: cookie.sameSite || "unspecified",
    expirationDate: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 365
  };
  if (!cookie.hostOnly) details.domain = cookie.domain;
  return Promise.resolve(ses.cookies.set(details)).catch(() => {});
}

// "http://host:port", "socks5://host:port" or "host:port"; anything else is ignored.
function cleanProxy(p) {
  const t = String(p || "").trim();
  if (!t) return "";
  return /^((https?|socks[45]?):\/\/)?[\w.-]+:\d{2,5}$/i.test(t) ? t : "";
}
async function applyProxy(ses, proxy) {
  const rule = cleanProxy(proxy);
  try { await ses.setProxy(rule ? { proxyRules: rule } : { mode: "system" }); } catch (e) { console.error("proxy", e); }
}

const configured = new Map(); // partition -> session
function setupSession(accountId, proxy) {
  const part = partitionFor(accountId);
  if (configured.has(part)) return part;
  const ses = session.fromPartition(part);
  configured.set(part, ses);
  ses.setUserAgent(chromeUserAgent());
  ses.cookies.on("changed", (_e, cookie, _cause, removed) => {
    if (!removed && cookie.session) keepSessionCookie(ses, cookie);
  });
  if (PRO) {
    if (cleanProxy(proxy)) applyProxy(ses, proxy);
    ses.on("will-download", (_e, item) => {
      item.once("done", (_ev, state) => {
        if (state === "completed" && win) win.webContents.send("download-done", { name: item.getFilename(), path: item.getSavePath() });
      });
    });
  }
  return part;
}
ipcMain.handle("session:setup", (_e, accountId, proxy) => setupSession(accountId, proxy));

ipcMain.handle("session:proxy", async (_e, accountId, proxy) => {
  if (!PRO) return false;
  setupSession(accountId, proxy);
  await applyProxy(configured.get(partitionFor(accountId)), proxy);
  return true;
});

// The ONLY thing in the app that signs an account out by itself: the person pressing "Log out" / "Remove".
ipcMain.handle("account:wipe", async (_e, accountId) => {
  const ses = session.fromPartition(partitionFor(accountId));
  await ses.clearStorageData();
  await ses.clearCache();
  try { await ses.clearAuthCache(); } catch (e) { /* ignore */ }
  return true;
});

async function flushAll() {
  for (const ses of configured.values()) {
    try { await ses.cookies.flushStore(); } catch (e) { /* ignore */ }
    try { ses.flushStorageData(); } catch (e) { /* ignore */ }
  }
}

/* ───────────── page controls (back, forward, reload, zoom, devtools, find) ───────────── */

const pageOf = (e, id) => {
  const wc = webContents.fromId(id);
  // Only act on pages that belong to the window asking.
  return wc && !wc.isDestroyed() && wc.hostWebContents === e.sender ? wc : null;
};

ipcMain.handle("nav", (e, { id, action }) => {
  const wc = pageOf(e, id);
  if (!wc) return;
  const h = wc.navigationHistory;
  switch (action) {
    case "back": if (h.canGoBack()) h.goBack(); break;
    case "forward": if (h.canGoForward()) h.goForward(); break;
    case "reload": wc.reload(); break;
    case "devtools": wc.openDevTools({ mode: "detach" }); break;
    case "zoom-in": wc.setZoomLevel(Math.min(wc.getZoomLevel() + 0.5, 5)); break;
    case "zoom-out": wc.setZoomLevel(Math.max(wc.getZoomLevel() - 0.5, -3)); break;
    case "zoom-reset": wc.setZoomLevel(0); break;
  }
});

ipcMain.handle("find", (e, { id, text, forward, next }) => {
  if (!PRO) return;
  const wc = pageOf(e, id);
  if (wc && text) wc.findInPage(String(text), { forward: forward !== false, findNext: !!next });
});
ipcMain.handle("find:stop", (e, id) => {
  const wc = pageOf(e, id);
  if (wc) wc.stopFindInPage("clearSelection");
});

/* ───────────── Pro: backup, import, startup, folders ───────────── */

ipcMain.handle("data:export", async (_e, json) => {
  if (!PRO || typeof json !== "string") return { ok: false };
  const r = await dialog.showSaveDialog(win, { defaultPath: "account-containers-accounts.json", filters: [{ name: "JSON", extensions: ["json"] }] });
  if (r.canceled || !r.filePath) return { ok: false };
  fs.writeFileSync(r.filePath, json);
  return { ok: true, path: r.filePath };
});
ipcMain.handle("data:import", async () => {
  if (!PRO) return null;
  const r = await dialog.showOpenDialog(win, { properties: ["openFile"], filters: [{ name: "JSON", extensions: ["json"] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  return readJson(r.filePaths[0]);
});
// Pull the account list (not the logins) out of the standard "Account Containers" app on this PC.
ipcMain.handle("data:import-standard", () => {
  if (!PRO) return null;
  return readJson(path.join(app.getPath("appData"), "Account Containers", "containers-state.json"));
});
ipcMain.handle("data:open-folder", () => { if (PRO) shell.openPath(app.getPath("userData")); });
ipcMain.handle("file:show", (_e, p) => { if (PRO && typeof p === "string") shell.showItemInFolder(p); });
ipcMain.handle("startup:get", () => (PRO ? !!app.getLoginItemSettings().openAtLogin : false));
ipcMain.handle("startup:set", (_e, on) => { if (PRO) app.setLoginItemSettings({ openAtLogin: !!on }); return !!on; });

/* ───────────── web pages (webview) hardening + popups + right-click ───────────── */

app.on("web-contents-created", (_e, contents) => {
  contents.on("will-attach-webview", (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    if (!String(params.partition || "").startsWith(PART_PREFIX)) event.preventDefault();
  });

  if (contents.getType() !== "webview") return;
  const host = () => contents.hostWebContents;

  contents.setWindowOpenHandler(({ url, disposition }) => {
    const tabLike = disposition === "foreground-tab" || disposition === "background-tab";
    if (url && !/^https?:/i.test(url) && url !== "about:blank") {
      if (/^(mailto|tel):/i.test(url)) shell.openExternal(url);
      return { action: "deny" };
    }
    if (tabLike && url && url !== "about:blank") {
      // Links that open "in a new tab" become a new tab in the SAME account.
      if (host()) host().send("open-tab", { from: contents.id, url, background: disposition === "background-tab" });
      return { action: "deny" };
    }
    // Real pop-ups (sign-in windows etc.) open as small windows that share this account's session.
    return {
      action: "allow",
      overrideBrowserWindowOptions: { width: 520, height: 720, autoHideMenuBar: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } }
    };
  });

  contents.on("context-menu", (_ev, p) => {
    const items = [];
    if (p.linkURL) {
      items.push(
        { label: "Open link in new tab", click: () => host() && host().send("open-tab", { from: contents.id, url: p.linkURL, background: false }) },
        { label: "Copy link address", click: () => clipboard.writeText(p.linkURL) },
        { type: "separator" }
      );
    }
    if (p.isEditable) {
      items.push({ role: "undo" }, { role: "redo" }, { type: "separator" },
        { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" });
    } else if (p.selectionText) {
      items.push({ role: "copy" });
    }
    const h = contents.navigationHistory;
    items.push(
      { type: "separator" },
      { label: "Back", enabled: h.canGoBack(), click: () => h.goBack() },
      { label: "Forward", enabled: h.canGoForward(), click: () => h.goForward() },
      { label: "Reload", click: () => contents.reload() },
      { type: "separator" },
      { label: "Inspect element", click: () => contents.inspectElement(p.x, p.y) }
    );
    Menu.buildFromTemplate(items).popup();
  });
});

/* ───────────── window + menu ───────────── */

const TITLE = PRO ? "Account Containers Pro" : "Account Containers";

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 900, minHeight: 560,
    backgroundColor: "#16181d", title: TITLE,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true
    }
  });
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
  win.on("closed", () => { win = null; });
}

function buildMenu() {
  const send = (name) => () => win && win.webContents.send("cmd", name);
  const tabMenu = [
    { label: "New tab", accelerator: "CmdOrCtrl+T", click: send("new-tab") },
    { label: "Close tab", accelerator: "CmdOrCtrl+W", click: send("close-tab") },
    { label: "Reopen closed tab", accelerator: "CmdOrCtrl+Shift+T", click: send("reopen") },
    { label: "Reload page", accelerator: "CmdOrCtrl+R", click: send("reload") },
    { label: "Back", accelerator: "Alt+Left", click: send("back") },
    { label: "Forward", accelerator: "Alt+Right", click: send("forward") },
    { type: "separator" },
    { label: "Next tab", accelerator: "Ctrl+Tab", click: send("next") },
    { label: "Previous tab", accelerator: "Ctrl+Shift+Tab", click: send("prev") },
    { label: "Address bar", accelerator: "CmdOrCtrl+L", click: send("focus-url") }
  ];
  for (let i = 1; i <= 9; i++) tabMenu.push({ label: "Go to tab " + i, accelerator: "CmdOrCtrl+" + i, visible: false, click: send("goto-" + i) });
  if (PRO) tabMenu.push(
    { type: "separator" },
    { label: "Find in page", accelerator: "CmdOrCtrl+F", click: send("find") },
    { label: "Command palette", accelerator: "CmdOrCtrl+K", click: send("palette") }
  );
  const template = [
    ...(isMac ? [{ role: "appMenu" }] : []),
    { label: "Tab", submenu: tabMenu },
    { role: "editMenu" },
    { label: "View", submenu: [
      { label: "Toggle accounts panel", accelerator: "CmdOrCtrl+B", click: send("toggle-sidebar") },
      { type: "separator" },
      { label: "Zoom in", accelerator: "CmdOrCtrl+Plus", click: send("zoom-in") },
      { label: "Zoom in (alt)", accelerator: "CmdOrCtrl+=", visible: false, click: send("zoom-in") },
      { label: "Zoom out", accelerator: "CmdOrCtrl+-", click: send("zoom-out") },
      { label: "Actual size", accelerator: "CmdOrCtrl+0", click: send("zoom-reset") },
      { type: "separator" },
      { role: "togglefullscreen" },
      { label: "Page developer tools", accelerator: "F12", click: send("devtools") }
    ] },
    { role: "windowMenu" }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(() => {
  buildMenu();
  createWindow();
  // Keep logins safely on disk even if the PC loses power or Windows shuts down abruptly.
  setInterval(() => { flushAll(); writeStateNow(); }, 15000);
  app.on("activate", () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});

let quitting = false;
app.on("before-quit", async (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  writeStateNow();
  await flushAll();
  app.quit();
});
app.on("window-all-closed", () => app.quit());

module.exports = { keepSessionCookie, partitionFor, chromeUserAgent, cleanProxy };
