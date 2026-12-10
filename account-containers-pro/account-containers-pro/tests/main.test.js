// Runs main.js against a stand-in for Electron (no Electron needed).  Run: node tests/main.test.js
// Run with AC_EDITION=pro to check the Pro-only parts.
const assert = require("node:assert/strict");
const Module = require("node:module");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");

const PRO = (process.env.AC_EDITION || require("../package.json").edition) === "pro";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ac-test-"));
const appData = path.join(tmp, "appdata");
const userData = path.join(appData, PRO ? "Account Containers Pro" : "Account Containers");
fs.mkdirSync(userData, { recursive: true });
const handlers = {}, listeners = {}, sessions = {};
const calls = { proxy: [], startup: null, shown: null, opened: null };
const fakeSession = (part) => (sessions[part] ||= Object.assign(new EventEmitter(), {
  part, set: [], uaSet: null,
  cookies: Object.assign(new EventEmitter(), { set(d) { fakeSession(part).set.push(d); return Promise.resolve(); }, flushStore: async () => {} }),
  setUserAgent(u) { this.uaSet = u; }, setProxy: async (c) => { calls.proxy.push([part, c]); },
  clearStorageData: async () => { fakeSession(part).wiped = true; }, clearCache: async () => {}, flushStorageData() {}
}));
const electron = {
  app: {
    requestSingleInstanceLock: () => true, quit() {}, whenReady: () => new Promise(() => {}), on() {},
    getPath: (n) => (n === "appData" ? appData : userData),
    getLoginItemSettings: () => ({ openAtLogin: false }), setLoginItemSettings: (o) => { calls.startup = o; }
  },
  BrowserWindow: class { static getAllWindows() { return []; } },
  ipcMain: { handle: (n, f) => (handlers[n] = f), on: (n, f) => (listeners[n] = f) },
  session: { fromPartition: fakeSession },
  Menu: {}, clipboard: {}, webContents: {},
  shell: { openPath: (p) => { calls.opened = p; }, showItemInFolder: (p) => { calls.shown = p; } },
  dialog: {}
};
const origLoad = Module._load;
Module._load = function (req, ...r) { return req === "electron" ? electron : origLoad.call(this, req, ...r); };
const m = require("../main.js");
Module._load = origLoad;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  assert.equal(m.partitionFor("abc-123"), "persist:acct-abc-123");
  assert.notEqual(m.partitionFor("a"), m.partitionFor("b"));
  assert.equal(m.partitionFor("../x"), "persist:acct-x");
  assert.equal(m.partitionFor("normal"), "persist:acct-normal");     // the built-in "Normal browsing" profile

  assert.doesNotMatch(m.chromeUserAgent(), /Electron/);
  assert.match(m.chromeUserAgent(), /Chrome\/\d+\.0\.0\.0/);

  const info = await handlers["app:info"]();
  assert.equal(info.edition, PRO ? "pro" : "standard");

  const part = await handlers["session:setup"]({}, "acc1");
  assert.equal(part, "persist:acct-acc1");
  const ses = sessions[part];
  assert.ok(ses.uaSet);
  await handlers["session:setup"]({}, "acc1");
  assert.equal(ses.cookies.listenerCount("changed"), 1);

  ses.cookies.emit("changed", {}, { name: "sid", value: "v", domain: ".example.com", hostOnly: false, path: "/", secure: true, httpOnly: true, session: true, sameSite: "lax" }, "explicit", false);
  await wait(10);
  const d = ses.set[0];
  assert.equal(d.url, "https://example.com/"); assert.equal(d.domain, ".example.com");
  assert.ok(d.expirationDate > Date.now() / 1000 + 86400 * 300);
  ses.cookies.emit("changed", {}, { name: "h", value: "1", domain: "app.example.com", hostOnly: true, path: "/a", secure: false, session: true }, "explicit", false);
  await wait(10);
  assert.equal(ses.set[1].url, "http://app.example.com/a"); assert.equal("domain" in ses.set[1], false);
  ses.cookies.emit("changed", {}, { name: "p", value: "1", domain: "example.com", path: "/", session: false }, "explicit", false);
  ses.cookies.emit("changed", {}, { name: "s", value: "1", domain: "example.com", path: "/", session: true }, "explicit", true);
  await wait(10);
  assert.equal(ses.set.length, 2);

  listeners["state:save"]({}, JSON.stringify({ accounts: [{ id: "x" }], v: 1 }));
  await wait(700);
  listeners["state:save"]({}, JSON.stringify({ accounts: [{ id: "x" }], v: 2 }));
  await wait(700);
  assert.equal((await handlers["state:load"]()).v, 2);
  fs.writeFileSync(path.join(userData, "containers-state.json"), "{broken");
  assert.equal((await handlers["state:load"]()).v, 1);

  await handlers["account:wipe"]({}, "acc1");
  assert.equal(ses.wiped, true);
  assert.equal(!!sessions["persist:acct-acc2"], false);

  // proxies are validated; nothing odd reaches the network layer
  assert.equal(m.cleanProxy("socks5://1.2.3.4:1080"), "socks5://1.2.3.4:1080");
  assert.equal(m.cleanProxy("proxy.example.com:8080"), "proxy.example.com:8080");
  assert.equal(m.cleanProxy("http://x:80; evil"), "");
  assert.equal(m.cleanProxy("file:///etc/passwd"), "");

  if (PRO) {
    await handlers["session:setup"]({}, "acc3", "http://10.0.0.1:3128");
    assert.deepEqual(calls.proxy.at(-1), ["persist:acct-acc3", { proxyRules: "http://10.0.0.1:3128" }]);
    await handlers["session:proxy"]({}, "acc3", "");
    assert.deepEqual(calls.proxy.at(-1), ["persist:acct-acc3", { mode: "system" }]);
    assert.equal(sessions["persist:acct-acc3"].listenerCount("will-download"), 1);

    assert.equal(await handlers["startup:set"]({}, true), true);
    assert.deepEqual(calls.startup, { openAtLogin: true });
    await handlers["data:open-folder"]();
    assert.equal(calls.opened, userData);
    await handlers["file:show"]({}, "C:\\x\\f.pdf");
    assert.equal(calls.shown, "C:\\x\\f.pdf");

    // import the account list of the standard app
    const std = path.join(appData, "Account Containers");
    fs.mkdirSync(std, { recursive: true });
    fs.writeFileSync(path.join(std, "containers-state.json"), JSON.stringify({ accounts: [{ id: "q", name: "Old one" }] }));
    assert.equal((await handlers["data:import-standard"]()).accounts[0].name, "Old one");
  } else {
    // the standard edition ignores every Pro-only request
    assert.equal(await handlers["session:proxy"]({}, "acc3", "http://10.0.0.1:3128"), false);
    assert.equal(calls.proxy.length, 0);
    assert.equal(await handlers["startup:set"]({}, true), true);
    assert.equal(calls.startup, null);
    assert.equal(await handlers["data:import-standard"](), null);
    await handlers["data:open-folder"]();
    assert.equal(calls.opened, null);
  }

  console.log("desktop main tests passed (" + (PRO ? "pro" : "standard") + ")");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
