"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { createServer } = require("../server");

async function start(options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "grabbox-test-"));
  const app = createServer({ dataDir, ...options });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  async function call(method, url, { body, token, headers = {}, raw } = {}) {
    const all = { ...headers };
    if (method !== "GET" && !("x-grabbox" in all)) all["x-grabbox"] = "1";
    if (body !== undefined) all["content-type"] = "application/json";
    if (token) all["x-token"] = token;
    const response = await fetch(base + url, {
      method,
      headers: all,
      body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: response.status, headers: response.headers, json, text };
  }

  return {
    app,
    base,
    dataDir,
    call,
    async stop() {
      await app.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

const tabs = (content) => [{ title: "Text 1", content }];

test("a new page can be saved and read back", async (t) => {
  const s = await start();
  t.after(s.stop);
  assert.deepEqual((await s.call("GET", "/api/pages/hellp")).json, { exists: false });
  const saved = await s.call("PUT", "/api/pages/hellp", { body: { tabs: tabs("hi"), version: 0 } });
  assert.equal(saved.status, 201);
  const read = await s.call("GET", "/api/pages/hellp");
  assert.equal(read.json.tabs[0].content, "hi");
  assert.equal(read.json.expiry, "48h");
});

test("a protected page sends nothing until the password is verified", async (t) => {
  const s = await start();
  t.after(s.stop);
  const made = await s.call("PUT", "/api/pages/secret", { body: { tabs: tabs("TOPSECRET"), version: 0, password: "pass1234" } });
  assert.equal(made.status, 201);
  const locked = await s.call("GET", "/api/pages/secret");
  assert.deepEqual(locked.json, { exists: true, needsPassword: true });
  assert.ok(!locked.text.includes("TOPSECRET"));
  assert.equal((await s.call("POST", "/api/pages/secret/unlock", { body: { password: "nope" } })).status, 401);
  assert.equal((await s.call("PUT", "/api/pages/secret", { body: { tabs: tabs("x"), version: 1 } })).status, 401);
  assert.equal((await s.call("DELETE", "/api/pages/secret")).status, 401);
  const { token } = (await s.call("POST", "/api/pages/secret/unlock", { body: { password: "pass1234" } })).json;
  assert.equal((await s.call("GET", "/api/pages/secret", { token })).json.tabs[0].content, "TOPSECRET");
  const files = fs.readdirSync(s.dataDir).filter((f) => f.startsWith("grabbox.db"));
  for (const f of files) assert.ok(!fs.readFileSync(path.join(s.dataDir, f)).includes("pass1234"), "password stored as text");
});

test("edit lock is enforced by the server", async (t) => {
  const s = await start();
  t.after(s.stop);
  await s.call("PUT", "/api/pages/notes", { body: { tabs: tabs("v1"), version: 0 } });
  const locked = await s.call("POST", "/api/pages/notes/settings", { body: { editPassword: "owner1" } });
  const owner = locked.json.token;
  const visitor = await s.call("GET", "/api/pages/notes");
  assert.equal(visitor.json.canEdit, false);
  const version = visitor.json.version;
  assert.equal((await s.call("PUT", "/api/pages/notes", { body: { tabs: tabs("hack"), version } })).status, 403);
  assert.equal((await s.call("POST", "/api/pages/notes/settings", { body: { editPassword: null } })).status, 403);
  assert.equal((await s.call("POST", "/api/pages/notes/settings", { body: { expiry: "1h" } })).status, 403);
  assert.equal((await s.call("DELETE", "/api/pages/notes")).status, 403);
  assert.equal((await s.call("POST", "/api/pages/notes/files?filename=a.txt", { raw: "x" })).status, 403);
  assert.equal((await s.call("PUT", "/api/pages/notes", { token: owner, body: { tabs: tabs("v2"), version } })).status, 200);
  const unlocked = await s.call("POST", "/api/pages/notes/unlock", { body: { kind: "edit", password: "owner1" } });
  assert.equal((await s.call("GET", "/api/pages/notes", { token: unlocked.json.token })).json.canEdit, true);
});

test("changing the password signs out old access", async (t) => {
  const s = await start();
  t.after(s.stop);
  const first = (await s.call("PUT", "/api/pages/room", { body: { tabs: tabs("a"), version: 0, password: "first1" } })).json.token;
  const second = (await s.call("POST", "/api/pages/room/settings", { token: first, body: { password: "second2" } })).json.token;
  assert.equal((await s.call("GET", "/api/pages/room", { token: first })).json.needsPassword, true);
  assert.equal((await s.call("GET", "/api/pages/room", { token: second })).json.tabs[0].content, "a");
});

test("a stale save is refused instead of overwriting", async (t) => {
  const s = await start();
  t.after(s.stop);
  await s.call("PUT", "/api/pages/team", { body: { tabs: tabs("base"), version: 0 } });
  assert.equal((await s.call("PUT", "/api/pages/team", { body: { tabs: tabs("alice"), version: 1 } })).status, 200);
  const bob = await s.call("PUT", "/api/pages/team", { body: { tabs: tabs("bob"), version: 1 } });
  assert.equal(bob.status, 409);
  assert.equal(bob.json.page.tabs[0].content, "alice");
  assert.equal((await s.call("PUT", "/api/pages/team", { body: { tabs: tabs("new"), version: 0 } })).status, 409);
});

test("pages and their files are removed when they expire", async (t) => {
  let clock = 1_000_000;
  const s = await start({ now: () => clock });
  t.after(s.stop);
  await s.call("PUT", "/api/pages/temp", { body: { tabs: tabs("bye"), version: 0, expiry: "1h" } });
  await s.call("POST", "/api/pages/temp/files?filename=a.txt", { raw: "data" });
  assert.equal(fs.readdirSync(path.join(s.dataDir, "files")).length, 1);
  clock += 3_600_001;
  s.app.sweep();
  assert.equal(fs.readdirSync(path.join(s.dataDir, "files")).length, 0);
  assert.deepEqual((await s.call("GET", "/api/pages/temp")).json, { exists: false });
});

test("files: upload, protected download, limits and delete", async (t) => {
  const s = await start({ limits: { files: 2, fileBytes: 10 } });
  t.after(s.stop);
  const { token } = (await s.call("PUT", "/api/pages/drop", { body: { tabs: tabs(""), version: 0, password: "pass1234" } })).json;
  assert.equal((await s.call("POST", "/api/pages/drop/files?filename=a.txt", { raw: "x" })).status, 401);
  const up = await s.call("POST", `/api/pages/drop/files?filename=${encodeURIComponent("../ré sumé.html")}`, { token, raw: "<b>hi</b>" });
  assert.equal(up.status, 201);
  const file = up.json.files[0];
  assert.ok(!file.name.includes("/"));
  assert.equal((await s.call("GET", `/api/pages/drop/files/${file.id}`)).status, 401);
  const down = await s.call("GET", `/api/pages/drop/files/${file.id}?token=${token}`);
  assert.equal(down.text, "<b>hi</b>");
  assert.equal(down.headers.get("content-type"), "application/octet-stream");
  assert.match(down.headers.get("content-disposition"), /^attachment;/);
  assert.equal((await s.call("POST", "/api/pages/drop/files?filename=big", { token, raw: "x".repeat(11) })).status, 413);
  await s.call("POST", "/api/pages/drop/files?filename=b", { token, raw: "b" });
  assert.equal((await s.call("POST", "/api/pages/drop/files?filename=c", { token, raw: "c" })).status, 409);
  const after = await s.call("DELETE", `/api/pages/drop/files/${file.id}`, { token });
  assert.equal(after.json.files.length, 1);
});

test("wrong passwords are rate limited", async (t) => {
  const s = await start({ limits: { attempts: 3 } });
  t.after(s.stop);
  await s.call("PUT", "/api/pages/vault1", { body: { tabs: tabs("a"), version: 0, password: "right1" } });
  const guesses = await Promise.all(
    [1, 2, 3, 4, 5].map((n) => s.call("POST", "/api/pages/vault1/unlock", { body: { password: `wrong${n}` } })),
  );
  assert.equal(guesses.filter((g) => g.status === 429).length, 2);
});

test("with an owner key, visitors can read but cannot change anything", async (t) => {
  const s = await start({ ownerKey: "owner-key-123456" });
  t.after(s.stop);
  const owner = { "x-owner-key": "owner-key-123456" };
  const body = { tabs: tabs("a"), version: 0 };
  assert.equal((await s.call("PUT", "/api/pages/mine", { body })).json.error, "owner_required");
  assert.equal((await s.call("PUT", "/api/pages/mine", { body, headers: { "x-owner-key": "guess" } })).status, 403);
  assert.equal((await s.call("PUT", "/api/pages/mine", { body, headers: owner })).status, 201);
  assert.equal((await s.call("POST", "/api/pages/mine/files?filename=a", { raw: "x" })).status, 403);
  assert.equal((await s.call("POST", "/api/pages/mine/files?filename=a", { raw: "x", headers: owner })).status, 201);
  for (const [method, url, extra] of [
    ["PUT", "/api/pages/mine", { body: { tabs: tabs("defaced"), version: 2 } }],
    ["POST", "/api/pages/mine/settings", { body: { password: "takeover" } }],
    ["DELETE", "/api/pages/mine", {}],
  ]) {
    assert.equal((await s.call(method, url, extra)).json.error, "owner_required", `${method} ${url}`);
  }
  assert.equal((await s.call("GET", "/api/pages/mine")).json.tabs[0].content, "a");
  await s.call("POST", "/api/pages/mine/settings", { body: { password: "view-pass" }, headers: owner });
  const unlocked = await s.call("POST", "/api/pages/mine/unlock", { body: { password: "view-pass" } });
  assert.equal(unlocked.status, 200, "visitors can still unlock a protected page");
});

test("storage and page quotas are enforced", async (t) => {
  const s = await start({ limits: { storageBytes: 5, pages: 1 } });
  t.after(s.stop);
  await s.call("PUT", "/api/pages/one", { body: { tabs: tabs("a"), version: 0 } });
  assert.equal((await s.call("PUT", "/api/pages/two", { body: { tabs: tabs("a"), version: 0 } })).status, 507);
  assert.equal((await s.call("POST", "/api/pages/one/files?filename=a", { raw: "123" })).status, 201);
  assert.equal((await s.call("POST", "/api/pages/one/files?filename=b", { raw: "456" })).status, 507);
});

test("behind a trusted proxy, one visitor's wrong guesses do not lock out others", async (t) => {
  const s = await start({ limits: { attempts: 2 }, trustProxy: true });
  t.after(s.stop);
  await s.call("PUT", "/api/pages/shared", { body: { tabs: tabs("a"), version: 0, password: "right1" } });
  const guess = (ip, password) =>
    s.call("POST", "/api/pages/shared/unlock", { body: { password }, headers: { "x-forwarded-for": ip } });
  await guess("10.0.0.1", "bad1");
  await guess("10.0.0.1", "bad2");
  assert.equal((await guess("10.0.0.1", "right1")).status, 429);
  assert.equal((await guess("10.0.0.2", "right1")).status, 200);
});

test("cross-site writes, odd hosts and path tricks are refused", async (t) => {
  const s = await start();
  t.after(s.stop);
  const noHeader = await s.call("PUT", "/api/pages/abc", { headers: { "x-grabbox": "0" }, body: { tabs: tabs("a"), version: 0 } });
  assert.equal(noHeader.status, 403);
  const status = await new Promise((resolve) => {
    http.get(`${s.base}/api/pages/abc`, { headers: { host: "evil.example" } }, (res) => resolve(res.resume().statusCode));
  });
  assert.equal(status, 403);
  assert.equal((await s.call("GET", "/api/pages/..%2Fx")).status, 400);
  assert.notEqual((await s.call("GET", "/..%2Fserver.js")).status, 200);
  assert.equal((await s.call("GET", "/data/grabbox.db")).status, 404);
});

test("data saved under the earlier name is still used", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "grabbox-test-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dataDir, "copydesk.db"), "");
  await createServer({ dataDir }).close();
  assert.ok(fs.statSync(path.join(dataDir, "copydesk.db")).size > 0);
  assert.ok(!fs.existsSync(path.join(dataDir, "grabbox.db")));
});

test("app and preview get the right security headers; /name opens the page", async (t) => {
  const s = await start();
  t.after(s.stop);
  assert.match((await s.call("GET", "/")).headers.get("content-security-policy"), /script-src 'self';/);
  assert.match((await s.call("GET", "/sandbox.html")).headers.get("content-security-policy"), /^sandbox allow-scripts/);
  const redirect = await s.call("GET", "/hellp");
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), "/#/p/hellp");
});
