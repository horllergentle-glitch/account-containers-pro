"use strict";
// The app window: accounts panel, tab strip, address bar. Every tab is a <webview> that lives inside
// its account's own on-disk profile (partition), so accounts can never see or disturb each other.
// The same file serves the standard and the Pro edition; Pro-only parts are guarded by `PRO`.

const COLORS = {
  blue: "#37adff", turquoise: "#00c79a", green: "#51cd00", yellow: "#ffcb00",
  orange: "#ff9f00", red: "#ff613d", pink: "#ff4bda", purple: "#af51f5",
  teal: "#0d9488", lime: "#a3e635", amber: "#d97706", coral: "#fb7185",
  crimson: "#b91c1c", magenta: "#c026d3", violet: "#7c3aed", indigo: "#4f46e5",
  navy: "#1e40af", sky: "#0ea5e9", cyan: "#22d3ee", mint: "#6ee7b7",
  brown: "#92400e", slate: "#64748b", forest: "#166534", peach: "#fdba74"
};
const EMOJIS = ["💼", "🏠", "🛒", "📧", "🎓", "💰", "🎮", "📺", "🎧", "📚", "🧾", "🏦",
  "🛠", "📣", "🧪", "💻", "🌍", "⭐", "🔒", "📦", "🍔", "✈", "💬", "🧠"];
const GOOGLE = [
  ["Gmail", "https://mail.google.com/mail/"], ["Drive", "https://drive.google.com/drive/"],
  ["Calendar", "https://calendar.google.com/calendar/"], ["Docs", "https://docs.google.com/document/"],
  ["Sheets", "https://docs.google.com/spreadsheets/"], ["Meet", "https://meet.google.com/"]
];
const NORMAL = "normal";   // built-in "no account" profile: ordinary browsing, shared by its own tabs

const $ = (id) => document.getElementById(id);
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return u; } };
const initials = (n) => (String(n).trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("") || "•").toUpperCase();
function textOn(hex) {            // dark or light text, whichever reads better on this colour
  const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#111111" : "#ffffff";
}

let INFO = { edition: "standard", version: "" };
let PRO = false;
let st = { accounts: [], tabs: [], active: null, settings: {} };
const DEFAULTS = { sleepMinutes: 45, sidebarWidth: 290, sidebarCollapsed: false, theme: "dark", collapsedGroups: [] };
const views = new Map();        // tabId -> <webview> (a tab with no entry here is asleep or not opened yet)
const readyAccounts = new Set();
const creating = new Set();
const closed = [];              // recently closed tabs (newest last)
let saveTimer = null;

const acc = (id) => st.accounts.find((a) => a.id === id);
const tabById = (id) => st.tabs.find((t) => t.id === id);
const colorOf = (a) => (a && COLORS[a.color]) || COLORS.slate;

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    window.api.saveState(JSON.stringify({
      accounts: st.accounts,
      tabs: st.tabs.map(({ id, accountId, url, title, pinned }) => ({ id, accountId, url, title, pinned: !!pinned })),
      active: st.active,
      settings: st.settings
    }));
  }, 400);
}

function toUrl(text) {
  const t = (text || "").trim();
  if (!t) return "";
  if (/^https?:\/\//i.test(t)) return t;
  if (/^([\w-]+\.)+[a-z]{2,}(:\d+)?(\/.*)?$/i.test(t) || /^localhost(:\d+)?(\/.*)?$/i.test(t)) return "https://" + t;
  return "https://www.google.com/search?q=" + encodeURIComponent(t);
}
function toUrlStrict(text) {
  let t = (text || "").trim();
  if (!t) return null;
  if (!/^https?:\/\//i.test(t)) t = "https://" + t;
  try { return new URL(t).href; } catch (e) { return null; }
}

function toast(message, actionLabel, action) {
  const t = $("toast");
  t.textContent = "";
  t.append(el("span", "", message));
  if (actionLabel) {
    const b = el("button", "small", actionLabel);
    b.addEventListener("click", () => { t.classList.add("hidden"); action(); });
    t.append(b);
  }
  t.classList.remove("hidden");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add("hidden"), 7000);
}

/* ───────────── identity: the colour + icon that tells accounts apart ───────────── */

function makeIdent(a, big) {
  const e = el("span", "ident" + (big ? " big" : ""), (a && a.icon) || initials(a ? a.name : "?"));
  const c = colorOf(a);
  e.style.setProperty("--c", c);
  e.style.setProperty("--fg", textOn(c));
  return e;
}

function unreadOf(t) {
  if (!PRO) return 0;
  const m = /^\((\d{1,4})\)/.exec(t.title || "");
  return m ? Number(m[1]) : 0;
}

/* ───────────── accounts panel ───────────── */

function applyPanel() {
  const s = st.settings;
  document.documentElement.style.setProperty("--sidew", s.sidebarWidth + "px");
  document.body.classList.toggle("rail", !!s.sidebarCollapsed);
  $("btnCollapse").textContent = s.sidebarCollapsed ? "⟩" : "⟨";
  document.documentElement.dataset.theme = s.theme === "light" ? "light" : "dark";
}

function accountCard(a) {
  const card = el("div", "card");
  card.style.setProperty("--c", colorOf(a));
  const n = st.tabs.filter((t) => t.accountId === a.id).length;
  const unread = st.tabs.filter((t) => t.accountId === a.id).reduce((s, t) => s + unreadOf(t), 0);

  const head = el("div", "card-head");
  const idWrap = el("div", "card-id");
  const ident = makeIdent(a, true);
  ident.style.cursor = "pointer";
  ident.title = a.name + " — open a new tab";
  ident.addEventListener("click", () => newTab(a.id));
  const info = el("div");
  const nm = el("div", "name", a.name);
  if (unread) nm.append(el("span", "pill", String(unread)));
  info.append(nm, el("div", "note", a.note || ""), el("div", "stat", `${n} tab${n === 1 ? "" : "s"}`));
  idWrap.append(ident, info);
  const open = el("button", "primary small", "+ Tab");
  open.addEventListener("click", () => newTab(a.id));
  head.append(idWrap, open);

  const sites = el("div", "sites");
  for (const s of a.sites || []) {
    const b = el("button", "chip", s.label);
    b.title = s.url;
    b.addEventListener("click", () => newTab(a.id, s.url));
    sites.append(b);
  }

  const tools = el("div", "tools");
  const edit = el("button", "link", "Edit");
  edit.addEventListener("click", () => openAccountDialog(a));
  const out = el("button", "link", "Log out");
  out.title = "Sign out of every website for this account";
  out.addEventListener("click", () => logoutAccount(a));
  tools.append(edit, out);
  if (!a.builtin) {
    const rm = el("button", "link danger", "Remove");
    rm.addEventListener("click", () => removeAccount(a));
    tools.append(rm);
  }
  card.append(head, sites, tools);
  return card;
}

function renderAccounts() {
  const list = $("accounts");
  list.textContent = "";
  const q = $("search").value.trim().toLowerCase();
  const shown = st.accounts.filter((a) => !q || a.name.toLowerCase().includes(q) || (a.note || "").toLowerCase().includes(q));
  if (!PRO) {
    for (const a of shown) list.append(accountCard(a));
  } else {
    const groups = new Map();
    for (const a of shown) {
      const g = a.builtin ? "" : (a.group || "").trim();
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(a);
    }
    for (const [g, items] of [...groups].sort((x, y) => (x[0] === "" ? -1 : y[0] === "" ? 1 : x[0].localeCompare(y[0])))) {
      const collapsed = g && st.settings.collapsedGroups.includes(g);
      if (g) {
        const h = el("div", "group-h", (collapsed ? "▸ " : "▾ ") + g + " (" + items.length + ")");
        h.addEventListener("click", () => {
          const c = st.settings.collapsedGroups;
          const i = c.indexOf(g);
          if (i >= 0) c.splice(i, 1); else c.push(g);
          renderAccounts(); save();
        });
        list.append(h);
      }
      if (!collapsed) for (const a of items) list.append(accountCard(a));
    }
  }
  $("emptyAcc").classList.toggle("hidden", st.accounts.filter((a) => !a.builtin).length > 0);
}

function setCollapsed(on) {
  st.settings.sidebarCollapsed = !!on;
  applyPanel(); save();
  setTimeout(fitTabs, 0);
}
$("btnCollapse").addEventListener("click", () => setCollapsed(!st.settings.sidebarCollapsed));

(function splitter() {
  const sp = $("splitter");
  let dragging = false, moved = false;
  sp.addEventListener("mousedown", (e) => { dragging = true; moved = false; document.body.classList.add("dragging"); sp.classList.add("drag"); e.preventDefault(); });
  document.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    moved = true;
    const w = Math.max(200, Math.min(520, e.clientX));
    st.settings.sidebarCollapsed = false;
    st.settings.sidebarWidth = w;
    applyPanel(); fitTabs();
  });
  document.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false; document.body.classList.remove("dragging"); sp.classList.remove("drag");
    if (moved) save(); else if (st.settings.sidebarCollapsed) setCollapsed(false);
  });
  sp.addEventListener("dblclick", () => setCollapsed(!st.settings.sidebarCollapsed));
})();

/* ───────────── tabs ───────────── */

// Tabs share the bar and shrink / widen like a normal browser, so nothing needs scrolling.
function fitTabs() {
  const bar = $("tabs");
  const pinned = st.tabs.filter((t) => t.pinned).length;
  const n = st.tabs.length - pinned;
  if (!n) { bar.dataset.d = "roomy"; return; }
  const per = (bar.clientWidth - pinned * 44) / n;
  bar.dataset.d = per < 58 ? "tiny" : per < 104 ? "dense" : "roomy";
}
new ResizeObserver(fitTabs).observe($("tabs"));

function renderTabs() {
  const bar = $("tabs");
  bar.textContent = "";
  for (const t of st.tabs) {
    const a = acc(t.accountId);
    const d = el("div", "tab" + (t.id === st.active ? " active" : "") + (t.pinned ? " pinned" : "") + (t.url && !views.has(t.id) ? " asleep" : ""));
    const c = colorOf(a);
    d.style.setProperty("--c", c);
    d.dataset.id = t.id;
    d.title = (a ? a.name + " — " : "") + (t.title || t.url || "New tab");
    d.append(makeIdent(a, false));
    if (t.favicon) {
      const img = el("img", "fav");
      img.src = t.favicon;
      img.addEventListener("error", () => img.remove());
      d.append(img);
    }
    d.append(el("span", "label", t.title || (t.url ? hostOf(t.url) : "New tab")));
    const u = unreadOf(t);
    if (u) d.append(el("span", "unread", String(u)));
    const x = el("button", "x", "×");
    x.addEventListener("click", (e) => { e.stopPropagation(); closeTab(t.id); });
    d.append(x);
    d.addEventListener("click", () => activate(t.id));
    d.addEventListener("auxclick", (e) => { if (e.button === 1 && !t.pinned) closeTab(t.id); });
    if (PRO) {
      d.draggable = true;
      d.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/plain", t.id); e.dataTransfer.effectAllowed = "move"; });
      d.addEventListener("dragover", (e) => { e.preventDefault(); d.classList.add("dragover"); });
      d.addEventListener("dragleave", () => d.classList.remove("dragover"));
      d.addEventListener("drop", (e) => { e.preventDefault(); d.classList.remove("dragover"); moveTab(e.dataTransfer.getData("text/plain"), t.id); });
      d.addEventListener("contextmenu", (e) => { e.preventDefault(); tabMenu(t, e.clientX, e.clientY); });
    }
    bar.append(d);
  }
  fitTabs();
}

function updateBadge() {
  const t = tabById(st.active);
  const a = t && acc(t.accountId);
  const b = $("badge");
  b.classList.toggle("hidden", !a);
  b.textContent = "";
  if (a) {
    b.style.setProperty("--c", colorOf(a));
    b.style.setProperty("--fg", textOn(colorOf(a)));
    b.append(makeIdent(a, false), el("span", "t", a.name));
  }
  const win = a && t ? a.name + " — " + (t.title || t.url || "New tab") : "Account Containers";
  document.title = win;
  updateStar();
}

function wire(wv, t) {
  wv.addEventListener("dom-ready", () => { try { t.wcId = wv.getWebContentsId(); } catch (e) { /* ignore */ } });
  wv.addEventListener("page-title-updated", (e) => { t.title = e.title; renderTabs(); if (t.id === st.active) updateBadge(); renderAccountsSoon(); save(); });
  const nav = (e) => {
    if (e.isMainFrame === false) return;
    t.url = e.url;
    if (t.id === st.active) { $("url").value = e.url; updateStar(); }
    save();
  };
  wv.addEventListener("did-navigate", nav);
  wv.addEventListener("did-navigate-in-page", nav);
  wv.addEventListener("page-favicon-updated", (e) => { t.favicon = e.favicons && e.favicons[0]; renderTabs(); });
  wv.addEventListener("render-process-gone", () => { try { wv.reload(); } catch (e) { /* ignore */ } });
  wv.addEventListener("found-in-page", (e) => {
    if (t.id !== st.active || !e.result) return;
    $("findCount").textContent = e.result.matches ? e.result.activeMatchOrdinal + "/" + e.result.matches : "no matches";
  });
}

let accSoon = null;
function renderAccountsSoon() { if (!PRO || accSoon) return; accSoon = setTimeout(() => { accSoon = null; renderAccounts(); }, 800); }

// Pages are created only when a tab is first looked at, so starting the app with many tabs stays fast.
async function ensureView(t) {
  if (views.has(t.id) || creating.has(t.id) || !t.url) return;
  creating.add(t.id);
  try {
    if (!readyAccounts.has(t.accountId)) {
      const a = acc(t.accountId);
      await window.api.setupSession(t.accountId, (a && a.proxy) || "");
      readyAccounts.add(t.accountId);
    }
    if (!tabById(t.id)) return; // closed while we waited
    const wv = document.createElement("webview");
    wv.setAttribute("partition", "persist:acct-" + t.accountId);
    wv.setAttribute("allowpopups", "");
    wv.className = "hide";
    wire(wv, t);
    $("stage").append(wv);
    wv.setAttribute("src", t.url);
    views.set(t.id, wv);
  } finally { creating.delete(t.id); }
}

async function activate(id) {
  const t = tabById(id);
  if (!t) return;
  st.active = id;
  t.lastActive = Date.now();
  for (const [tid, wv] of views) wv.classList.toggle("hide", tid !== id);
  closeFind();
  if (!t.url) {
    showHome(t);
  } else {
    $("home").classList.add("hidden");
    await ensureView(t);
    const wv = views.get(id);
    if (wv) wv.classList.toggle("hide", st.active !== id);
  }
  $("url").value = t.url || "";
  updateBadge();
  renderTabs();
  renderAccounts();
  save();
}

function newTab(accountId, url = "", opts = {}) {
  const t = { id: uid(), accountId, url, title: opts.title || "", pinned: false, lastActive: Date.now() };
  let idx = st.tabs.length;
  if (opts.after) { const i = st.tabs.findIndex((x) => x.id === opts.after); if (i >= 0) idx = i + 1; }
  const firstFree = st.tabs.filter((x) => x.pinned).length;       // never slip in among pinned tabs
  st.tabs.splice(Math.max(idx, firstFree), 0, t);
  renderTabs(); renderAccounts(); save();
  if (opts.background) ensureView(t); else activate(t.id);
  return t;
}

function closeTab(id, opts = {}) {
  const i = st.tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const t = st.tabs[i];
  if (t.url && !opts.noUndo) { closed.push({ accountId: t.accountId, url: t.url, title: t.title, pinned: t.pinned }); if (closed.length > 15) closed.shift(); }
  const wv = views.get(id);
  if (wv) { wv.remove(); views.delete(id); }
  st.tabs.splice(i, 1);
  if (st.active === id) {
    st.active = null;
    const next = st.tabs[i] || st.tabs[i - 1];
    if (next) activate(next.id); else showEmpty();
  }
  renderTabs(); renderAccounts(); save();
}

function reopenTab() {
  const c = closed.pop();
  if (!c) { toast("No recently closed tabs"); return; }
  if (!acc(c.accountId)) { toast("That account no longer exists"); return; }
  const t = newTab(c.accountId, c.url, { title: c.title });
  if (c.pinned) pinTab(t.id, true);
}

function navigateTab(t, url) {
  t.url = url; t.title = "";
  const wv = views.get(t.id);
  if (wv) { try { wv.loadURL(url); } catch (e) { wv.setAttribute("src", url); } }
  if (t.id === st.active) activate(t.id); else { renderTabs(); save(); }
}

function showHome(t) {
  const a = acc(t.accountId);
  const home = $("home");
  home.textContent = "";
  home.classList.remove("hidden");
  home.style.setProperty("--c", colorOf(a));
  const h = el("h2");
  h.append(makeIdent(a, true), el("span", "", a ? a.name : "New tab"));
  home.append(h, el("p", "muted", a && a.note ? a.note : "Everything opened in this tab uses this account only."));
  const grid = el("div", "grid");
  for (const s of (a && a.sites) || []) {
    const b = el("button", "big", s.label);
    b.addEventListener("click", () => navigateTab(t, s.url));
    grid.append(b);
  }
  home.append(grid);
  const f = el("form", "home-form");
  const inp = el("input"); inp.placeholder = "Type a website or search…";
  const go = el("button", "primary", "Go"); go.type = "submit";
  f.append(inp, go);
  f.addEventListener("submit", (e) => { e.preventDefault(); const u = toUrl(inp.value); if (u) navigateTab(t, u); });
  home.append(f);
  setTimeout(() => inp.focus(), 0);
}

function showEmpty() {
  const home = $("home");
  home.textContent = "";
  home.classList.remove("hidden");
  home.style.setProperty("--c", "#888");
  home.append(el("h2", "", "No tabs open"), el("p", "muted", "Pick an account on the left and press “+ Tab”."));
  $("url").value = "";
  updateBadge();
}

/* ───────────── Pro: pin, reorder, tab menu ───────────── */

function pinTab(id, on) {
  const i = st.tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const [t] = st.tabs.splice(i, 1);
  t.pinned = !!on;
  const pinnedCount = st.tabs.filter((x) => x.pinned).length;
  st.tabs.splice(on ? pinnedCount : pinnedCount, 0, t);   // pinned block first; unpinned goes right after it
  renderTabs(); save();
}

function moveTab(fromId, toId) {
  if (!fromId || fromId === toId) return;
  const a = tabById(fromId), b = tabById(toId);
  if (!a || !b || !!a.pinned !== !!b.pinned) return;       // pinned tabs stay with pinned tabs
  st.tabs.splice(st.tabs.indexOf(a), 1);
  st.tabs.splice(st.tabs.indexOf(b), 0, a);
  renderTabs(); save();
}

function hideCtx() { $("ctx").classList.add("hidden"); }
document.addEventListener("click", hideCtx);
window.addEventListener("blur", hideCtx);

function tabMenu(t, x, y) {
  const m = $("ctx");
  m.textContent = "";
  const item = (label, fn) => { const b = el("button", "", label); b.addEventListener("click", () => { hideCtx(); fn(); }); m.append(b); };
  item("Reload", () => { activate(t.id); pageAction("reload"); });
  item("Duplicate", () => newTab(t.accountId, t.url, { after: t.id, title: t.title }));
  item(t.pinned ? "Unpin tab" : "Pin tab", () => pinTab(t.id, !t.pinned));
  if (views.has(t.id) && t.id !== st.active) item("Put this tab to sleep", () => sleepTab(t.id));
  m.append(el("hr"));
  m.append(el("div", "sub", "Open this page in another account"));
  for (const a of st.accounts.filter((a) => a.id !== t.accountId)) {
    const b = el("button", "");
    b.append(makeIdent(a, false), document.createTextNode(" " + a.name));
    b.addEventListener("click", () => { hideCtx(); newTab(a.id, t.url, { after: t.id }); });
    m.append(b);
  }
  m.append(el("hr"));
  if (!t.pinned) item("Close tab", () => closeTab(t.id));
  item("Close other tabs", () => { for (const o of st.tabs.filter((o) => o.id !== t.id && !o.pinned)) closeTab(o.id); activate(t.id); });
  item("Close tabs to the right", () => { const i = st.tabs.indexOf(t); for (const o of st.tabs.slice(i + 1).filter((o) => !o.pinned)) closeTab(o.id); });
  m.classList.remove("hidden");
  m.style.left = Math.min(x, window.innerWidth - 230) + "px";
  m.style.top = Math.min(y, window.innerHeight - m.offsetHeight - 10) + "px";
}

function sleepTab(id) {
  const wv = views.get(id), t = tabById(id);
  if (!wv || !t || id === st.active) return;
  wv.remove(); views.delete(id); t.wcId = null;
  renderTabs();
}

/* ───────────── accounts: create / edit / log out / remove ───────────── */

let editing = null, color = "blue", icon = "";

function buildSwatches() {
  const wrap = $("swatches");
  wrap.textContent = "";
  for (const [name, hex] of Object.entries(COLORS)) {
    const b = el("button", "swatch" + (name === color ? " selected" : ""));
    b.type = "button"; b.style.background = hex; b.title = name;
    b.addEventListener("click", () => { color = name; buildSwatches(); });
    wrap.append(b);
  }
}
function buildEmojis() {
  const wrap = $("emojis");
  wrap.textContent = "";
  for (const e of EMOJIS) {
    const b = el("button", e === icon ? "selected" : "", e);
    b.type = "button";
    b.addEventListener("click", () => { icon = icon === e ? "" : e; buildEmojis(); });
    wrap.append(b);
  }
}

function openAccountDialog(a) {
  editing = a || null;
  $("dlgTitle").textContent = a ? "Edit account" : "New account";
  $("fName").value = a ? a.name : "";
  $("fNote").value = a ? a.note || "" : "";
  $("fGroup").value = a ? a.group || "" : "";
  $("fProxy").value = a ? a.proxy || "" : "";
  $("fSites").value = a ? (a.sites || []).map((s) => s.label + " | " + s.url).join("\n") : "";
  $("fGoogle").checked = false;
  $("fGoogleRow").classList.toggle("hidden", !!a);
  color = a ? a.color : "blue";
  icon = a ? a.icon || "" : "";
  buildSwatches(); buildEmojis();
  $("dlgAccount").showModal();
  $("fName").focus();
}

function parseSites(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const l = line.trim();
    if (!l) continue;
    let label = "", u = l;
    const i = l.indexOf("|");
    if (i > 0) { label = l.slice(0, i).trim(); u = l.slice(i + 1).trim(); }
    const url = toUrlStrict(u);
    if (url) out.push({ label: label || hostOf(url), url });
  }
  return out;
}

$("formAccount").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("fName").value.trim();
  const note = $("fNote").value.trim();
  if (!name) return;
  let sites = parseSites($("fSites").value);
  const group = PRO ? $("fGroup").value.trim() : "";
  const proxy = PRO ? $("fProxy").value.trim() : "";
  if (editing) {
    const proxyChanged = PRO && (editing.proxy || "") !== proxy;
    Object.assign(editing, { name, note, color, icon, sites });
    if (PRO) { editing.group = group; editing.proxy = proxy; }
    if (proxyChanged) window.api.setProxy(editing.id, proxy);
  } else {
    if ($("fGoogle").checked) {
      const q = note.includes("@") ? "?authuser=" + encodeURIComponent(note) : "";
      sites = GOOGLE.map(([label, url]) => ({ label, url: url + q })).concat(sites);
    }
    st.accounts.push({ id: uid(), name, note, color, icon, sites, ...(PRO ? { group, proxy } : {}) });
  }
  $("dlgAccount").close();
  renderAccounts(); renderTabs(); updateBadge(); save();
});
$("cancelAccount").addEventListener("click", () => $("dlgAccount").close());
$("btnNew").addEventListener("click", () => openAccountDialog(null));

async function logoutAccount(a) {
  if (!confirm(`Sign out “${a.name}” from every website?\n\nThis is the only way the app signs an account out.`)) return;
  await window.api.wipeAccount(a.id);
  for (const t of st.tabs) {
    if (t.accountId !== a.id) continue;
    const wv = views.get(t.id);
    if (wv) { try { wv.reload(); } catch (e) { /* ignore */ } }
  }
}

async function removeAccount(a) {
  if (a.builtin) return;
  if (!confirm(`Remove “${a.name}”?\n\nIts tabs close and everything saved for it (logins, site data) is deleted from this computer.`)) return;
  for (const t of st.tabs.filter((x) => x.accountId === a.id)) closeTab(t.id, { noUndo: true });
  await window.api.wipeAccount(a.id);
  st.accounts = st.accounts.filter((x) => x.id !== a.id);
  renderAccounts(); save();
}

/* ───────────── toolbar, find, shortcuts-for-an-account star ───────────── */

$("toolbar").addEventListener("submit", (e) => {
  e.preventDefault();
  const t = tabById(st.active);
  const u = toUrl($("url").value);
  if (t && u) navigateTab(t, u);
});

function pageAction(action) {
  const t = tabById(st.active);
  if (!t || !t.url) return;
  if (!views.has(t.id)) { activate(t.id); return; }   // sleeping tab: wake it
  if (t.wcId) window.api.nav(t.wcId, action);
}
$("back").addEventListener("click", () => pageAction("back"));
$("fwd").addEventListener("click", () => pageAction("forward"));
$("reload").addEventListener("click", () => pageAction("reload"));
$("btnPlus").addEventListener("click", () => {
  const cur = tabById(st.active);
  const aid = cur ? cur.accountId : (st.accounts[0] && st.accounts[0].id);
  if (aid) newTab(aid, "", { after: st.active });
});
$("search").addEventListener("input", renderAccounts);

function updateStar() {
  const b = $("btnStar");
  if (!PRO) return;
  const t = tabById(st.active);
  const a = t && acc(t.accountId);
  b.classList.toggle("hidden", !(a && t.url));
  if (a && t.url) b.textContent = (a.sites || []).some((s) => s.url === t.url) ? "★" : "☆";
}
$("btnStar").addEventListener("click", () => {
  const t = tabById(st.active), a = t && acc(t.accountId);
  if (!a || !t.url) return;
  a.sites = a.sites || [];
  const i = a.sites.findIndex((s) => s.url === t.url);
  if (i >= 0) { a.sites.splice(i, 1); toast("Shortcut removed"); }
  else { a.sites.push({ label: (t.title || hostOf(t.url)).slice(0, 24), url: t.url }); toast("Saved as a shortcut for " + a.name); }
  updateStar(); renderAccounts(); save();
});

function openFind() {
  if (!PRO) return;
  const t = tabById(st.active);
  if (!t || !t.url) return;
  $("findbar").classList.remove("hidden");
  $("findInput").focus(); $("findInput").select();
}
function closeFind() {
  const bar = $("findbar");
  if (bar.classList.contains("hidden")) return;
  bar.classList.add("hidden");
  $("findCount").textContent = "";
  const t = tabById(st.active);
  if (t && t.wcId) window.api.stopFind(t.wcId);
}
function doFind(forward, next) {
  const t = tabById(st.active);
  const text = $("findInput").value;
  if (!t || !t.wcId || !views.has(t.id)) return;
  if (!text) { window.api.stopFind(t.wcId); $("findCount").textContent = ""; return; }
  window.api.find(t.wcId, text, forward, next);
}
$("findInput").addEventListener("input", () => doFind(true, false));
$("findInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); doFind(!e.shiftKey, true); }
  else if (e.key === "Escape") closeFind();
});
$("findNext").addEventListener("click", () => doFind(true, true));
$("findPrev").addEventListener("click", () => doFind(false, true));
$("findClose").addEventListener("click", closeFind);

/* ───────────── Pro: command palette (Ctrl+K) ───────────── */

let palSel = 0, palItems = [];
function paletteItems() {
  const items = [];
  for (const a of st.accounts) {
    items.push({ ic: a, text: "New tab — " + a.name, sub: a.note || "", run: () => newTab(a.id) });
    for (const s of a.sites || []) items.push({ ic: a, text: s.label + " — " + a.name, sub: hostOf(s.url), run: () => newTab(a.id, s.url) });
  }
  for (const t of st.tabs) {
    const a = acc(t.accountId);
    items.push({ ic: a, text: "Switch to: " + (t.title || hostOf(t.url) || "New tab"), sub: a ? a.name : "", run: () => activate(t.id) });
  }
  items.push(
    { text: "New account…", sub: "command", run: () => openAccountDialog(null) },
    { text: "Settings", sub: "command", run: openSettings },
    { text: "Shrink / widen accounts panel", sub: "command", run: () => setCollapsed(!st.settings.sidebarCollapsed) },
    { text: "Reopen closed tab", sub: "command", run: reopenTab },
    { text: "Switch theme (dark / light)", sub: "command", run: () => { st.settings.theme = st.settings.theme === "light" ? "dark" : "light"; applyPanel(); save(); } }
  );
  return items;
}
function renderPalette() {
  const q = $("palInput").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  palItems = paletteItems().filter((i) => q.every((w) => (i.text + " " + i.sub).toLowerCase().includes(w))).slice(0, 40);
  palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
  const list = $("palList");
  list.textContent = "";
  palItems.forEach((i, n) => {
    const row = el("div", "pal-item" + (n === palSel ? " sel" : ""));
    if (i.ic) row.append(makeIdent(i.ic, false));
    row.append(el("span", "", i.text), el("span", "sub", i.sub));
    row.addEventListener("click", () => runPalette(n));
    list.append(row);
  });
}
function runPalette(n) { const i = palItems[n]; closePalette(); if (i) i.run(); }
function openPalette() {
  if (!PRO) return;
  $("palette").classList.remove("hidden");
  $("palInput").value = ""; palSel = 0; renderPalette();
  $("palInput").focus();
}
function closePalette() { $("palette").classList.add("hidden"); }
$("palInput").addEventListener("input", () => { palSel = 0; renderPalette(); });
$("palInput").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") { palSel = Math.min(palSel + 1, palItems.length - 1); renderPalette(); e.preventDefault(); }
  else if (e.key === "ArrowUp") { palSel = Math.max(palSel - 1, 0); renderPalette(); e.preventDefault(); }
  else if (e.key === "Enter") { e.preventDefault(); runPalette(palSel); }
  else if (e.key === "Escape") closePalette();
});
$("palette").addEventListener("mousedown", (e) => { if (e.target === $("palette")) closePalette(); });

/* ───────────── settings ───────────── */

async function openSettings() {
  $("sSleep").value = String(st.settings.sleepMinutes);
  if (PRO) {
    $("sTheme").value = st.settings.theme === "light" ? "light" : "dark";
    $("sStartup").checked = !!(await window.api.getStartup());
  }
  $("dlgSettings").showModal();
}
$("btnSettings").addEventListener("click", openSettings);
$("sSleep").addEventListener("change", () => { st.settings.sleepMinutes = Number($("sSleep").value); save(); });
$("sTheme").addEventListener("change", () => { st.settings.theme = $("sTheme").value; applyPanel(); save(); });
$("sStartup").addEventListener("change", () => window.api.setStartup($("sStartup").checked));
$("closeSettings").addEventListener("click", () => $("dlgSettings").close());
$("btnFolder").addEventListener("click", () => window.api.openDataFolder());

function mergeAccounts(list) {
  let n = 0;
  for (const a of Array.isArray(list) ? list : []) {
    if (!a || !a.name || a.builtin || a.id === NORMAL) continue;
    const id = acc(a.id) || !a.id ? uid() : String(a.id);
    st.accounts.push({
      id, name: String(a.name).slice(0, 40), note: String(a.note || ""), color: COLORS[a.color] ? a.color : "blue",
      icon: String(a.icon || "").slice(0, 4), group: String(a.group || ""), proxy: "",
      sites: (Array.isArray(a.sites) ? a.sites : []).filter((s) => s && toUrlStrict(s.url)).map((s) => ({ label: String(s.label || hostOf(s.url)), url: toUrlStrict(s.url) }))
    });
    n++;
  }
  renderAccounts(); save();
  return n;
}
$("btnExport").addEventListener("click", async () => {
  const r = await window.api.exportData(JSON.stringify({ app: "account-containers", version: 1, exportedAt: new Date().toISOString(), accounts: st.accounts.filter((a) => !a.builtin).map(({ proxy, ...rest }) => rest) }, null, 2));
  if (r && r.ok) toast("Saved to " + r.path);
});
$("btnImport").addEventListener("click", async () => {
  const d = await window.api.importData();
  if (d) toast("Imported " + mergeAccounts(d.accounts || d) + " account(s)");
});
$("btnImportStd").addEventListener("click", async () => {
  const d = await window.api.importFromStandard();
  toast(d ? "Imported " + mergeAccounts(d.accounts) + " account(s). Sign in once in each." : "Couldn't find the standard app's data on this PC.");
});

/* ───────────── keyboard commands from the menu ───────────── */

function step(delta) {
  if (!st.tabs.length) return;
  const i = st.tabs.findIndex((t) => t.id === st.active);
  activate(st.tabs[(i + delta + st.tabs.length) % st.tabs.length].id);
}

window.api.onCommand((name) => {
  const cur = tabById(st.active);
  const m = /^goto-(\d)$/.exec(name);
  if (m) { const n = Number(m[1]); const t = n === 9 ? st.tabs[st.tabs.length - 1] : st.tabs[n - 1]; if (t) activate(t.id); return; }
  switch (name) {
    case "new-tab": $("btnPlus").click(); break;
    case "close-tab": if (cur && !cur.pinned) closeTab(cur.id); break;
    case "reopen": reopenTab(); break;
    case "next": step(1); break;
    case "prev": step(-1); break;
    case "focus-url": $("url").focus(); $("url").select(); break;
    case "reload": pageAction("reload"); break;
    case "back": pageAction("back"); break;
    case "forward": pageAction("forward"); break;
    case "devtools": pageAction("devtools"); break;
    case "toggle-sidebar": setCollapsed(!st.settings.sidebarCollapsed); break;
    case "find": openFind(); break;
    case "palette": openPalette(); break;
    case "zoom-in": case "zoom-out": case "zoom-reset": pageAction(name); break;
  }
});

// A link that wants a new tab opens one in the same account as the page it came from.
window.api.onOpenTab((d) => {
  const src = st.tabs.find((t) => t.wcId === d.from);
  if (src) newTab(src.accountId, d.url, { after: src.id, background: !!d.background });
});
window.api.onDownload((d) => toast("Downloaded " + d.name, "Show in folder", () => window.api.showFile(d.path)));

// Background tabs go to sleep after a while (never the one you're on, never one playing sound, never pinned).
setInterval(() => {
  const minutes = Number(st.settings.sleepMinutes) || 0;
  if (!minutes) return;
  const now = Date.now();
  for (const [id, wv] of [...views]) {
    if (id === st.active) continue;
    const t = tabById(id);
    if (!t || t.pinned || now - (t.lastActive || 0) < minutes * 60000) continue;
    let audible = false;
    try { audible = wv.isCurrentlyAudible(); } catch (e) { /* ignore */ }
    if (!audible) sleepTab(id);
  }
}, 60000);

/* ───────────── start ───────────── */

function ensureNormal() {
  let n = acc(NORMAL);
  if (!n) {
    n = { id: NORMAL, name: "Normal browsing", note: "Like a regular browser tab", color: "slate", icon: "🌐",
      sites: [{ label: "Google", url: "https://www.google.com/" }] };
    st.accounts.unshift(n);
  }
  n.builtin = true;
}

(async function init() {
  try { INFO = (await window.api.info()) || INFO; } catch (e) { /* older shells */ }
  PRO = INFO.edition === "pro";
  document.querySelectorAll(".pro").forEach((e) => e.classList.toggle("hidden", !PRO));
  $("edition").textContent = (PRO ? "Pro v" : "v") + (INFO.version || "");
  if (PRO) $("sideTitle").textContent = "My accounts · Pro";

  const saved = await window.api.loadState();
  const accounts = saved && Array.isArray(saved.accounts) ? saved.accounts : [];
  st = {
    accounts,
    tabs: [],
    active: saved && saved.active || null,
    settings: { ...DEFAULTS, ...((saved && saved.settings) || {}) }
  };
  if (!Array.isArray(st.settings.collapsedGroups)) st.settings.collapsedGroups = [];
  ensureNormal();
  st.tabs = (saved && Array.isArray(saved.tabs) ? saved.tabs : []).filter((t) => t && acc(t.accountId));
  st.tabs.forEach((t) => { t.lastActive = Date.now(); t.pinned = !!t.pinned; });
  applyPanel();
  renderAccounts(); renderTabs();
  if (st.active && tabById(st.active)) activate(st.active);
  else if (st.tabs[0]) activate(st.tabs[0].id);
  else showEmpty();
  if (st.accounts.filter((a) => !a.builtin).length === 0) openAccountDialog(null);
})();
