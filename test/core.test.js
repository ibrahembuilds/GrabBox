"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const vault = require("../public/js/vault-core");
const studio = require("../public/js/studio-core");

test("vault data is unreadable without the passphrase", async () => {
  const session = await vault.newSession("correct horse");
  const blob = await vault.seal(session, { apps: [{ id: "1", name: "hellp", items: [{ id: "2", type: "key", label: "API_KEY", value: "sk-SECRET" }] }] });
  assert.ok(!JSON.stringify(blob).includes("sk-SECRET"));
  assert.ok(!JSON.stringify(blob).includes("hellp"));
  await assert.rejects(vault.open("wrong horse", blob), /Wrong passphrase/);
  const opened = await vault.open("correct horse", blob);
  assert.equal(opened.data.apps[0].items[0].value, "sk-SECRET");
  const again = await vault.seal(opened.session, opened.data);
  assert.notEqual(again.iv, blob.iv, "each save must use a fresh IV");
  await assert.rejects(vault.open("x", { format: "other" }), /not a GrabBox/);
});

test("a vault saved under the earlier name still opens", async () => {
  const session = await vault.newSession("correct horse");
  const blob = await vault.seal(session, { apps: [{ id: "1", name: "kept", items: [] }] });
  assert.equal(blob.format, "grabbox-vault");
  const opened = await vault.open("correct horse", { ...blob, format: "copydesk-vault" });
  assert.equal(opened.data.apps[0].name, "kept");
});

test(".env copy quotes values safely and keeps names unique", () => {
  const app = {
    items: [
      { type: "key", label: "api key", value: "abc123" },
      { type: "key", label: "API-KEY", value: "has space $HOME" },
      { type: "key", label: "1pem", value: "line1\nit's" },
      { type: "snippet", label: "note", value: "ignored" },
    ],
  };
  assert.equal(vault.toEnv(app), "API_KEY=abc123\nAPI_KEY_2='has space $HOME'\n_1PEM=\"line1\\nit's\"");
});

test("restoring a backup adds without overwriting", () => {
  const mine = { apps: [{ id: "a", name: "Hellp", items: [{ id: "1", type: "key", label: "K", value: "mine" }] }] };
  const theirs = { apps: [{ id: "b", name: "hellp", items: [{ id: "2", type: "key", label: "K", value: "mine" }, { id: "3", type: "key", label: "K", value: "other" }] }] };
  const result = vault.merge(mine, theirs);
  assert.equal(result.added, 1);
  assert.equal(result.data.apps.length, 1);
  assert.deepEqual(result.data.apps[0].items.map((i) => i.value), ["mine", "other"]);
});

test("combined page keeps user code inside its tags", () => {
  const out = studio.buildDocument({ html: "<p>x</p>", css: "a{}", js: 'const s = "</script>";' }, "<t>");
  assert.match(out, /^<!doctype html>/);
  assert.ok(out.includes('const s = "<\\/script>";'));
  assert.ok(out.includes("<title>&lt;t&gt;</title>"));
  assert.equal(out.match(/<\/script>/g).length, 1);
});

test("a full HTML document is kept and extended, not wrapped", () => {
  const html = "<!doctype html><html><head></head><body><header>h</header></body></html>";
  const out = studio.buildDocument({ html, css: "b{}", js: "1" });
  assert.equal(out.match(/<!doctype/gi).length, 1);
  assert.ok(out.indexOf("<style>") < out.indexOf("</head>"));
  assert.ok(out.indexOf("<script>") < out.indexOf("</body>"));
});

test("preview bridge is valid script and cannot be broken out of by key values", () => {
  const out = studio.buildPreview({ html: "<header>h</header>" }, "r1", { K: "</script><script>alert(1)</script>" });
  const bridge = out.slice(out.indexOf("<script>") + 8, out.indexOf("</script>"));
  assert.doesNotThrow(() => new vm.Script(bridge));
  assert.ok(bridge.includes("\\u003c/script>"));
  assert.ok(out.indexOf("<script>") < out.indexOf("<header>"));
  assert.ok(!studio.buildDocument({ html: "<p></p>" }).includes("cd-console"), "bridge must never be in copied HTML");
});
