// Key vault: named apps holding keys and snippets, encrypted at rest in this browser.
(function () {
  "use strict";
  const CD = window.CD;
  const h = CD.h;
  const core = CD.vaultCore;
  const KEY = "cd.vault";
  const IDLE_LIMIT = 15 * 60 * 1000;
  const MIN_PASSPHRASE = 8;

  let session = null; // derived key, kept in memory only
  let data = null;
  let selected = "";
  let lastActive = Date.now();
  let redraw = null;
  let writing = Promise.resolve();
  const shown = new Set();

  const stored = () => CD.store.read(KEY, null);
  // True even if the stored text is damaged, so a new vault never silently replaces it.
  const hasVault = () => localStorage.getItem(KEY) !== null;

  function lock() {
    if (!session) return;
    session = null;
    data = null;
    shown.clear();
    document.querySelectorAll("dialog[open]").forEach((box) => box.close());
    redraw?.();
  }

  CD.vault = {
    isUnlocked: () => Boolean(session),
    apps: () => (data ? data.apps : []),
    lock,
  };

  ["pointerdown", "keydown"].forEach((type) => document.addEventListener(type, () => (lastActive = Date.now()), true));
  setInterval(() => {
    if (session && Date.now() - lastActive > IDLE_LIMIT) {
      lock();
      CD.toast("Vault locked after 15 minutes without activity.");
    }
  }, 15_000);

  // Another tab changed the vault: reload it so neither tab overwrites the other.
  window.addEventListener("storage", async (event) => {
    if (event.key !== KEY || !session) return;
    try {
      data = core.clean(await core.decrypt(session.key, stored()));
      redraw?.();
    } catch {
      lock(); // erased, or the passphrase changed
    }
  });

  /** Encrypt and store. Writes are queued so an older one never lands after a newer one. */
  function persist() {
    const current = session;
    const snapshot = core.clean(data);
    writing = writing.then(async () => {
      const blob = await core.seal(current, snapshot);
      if (!CD.store.write(KEY, blob)) throw new Error("Not saved");
    });
    const result = writing;
    writing = writing.catch(() => {});
    return result;
  }

  async function change(edit, message) {
    if (!session) return;
    const before = core.clean(data);
    edit(data);
    try {
      await persist();
      if (message) CD.toast(message);
    } catch {
      data = before;
      CD.toast("Could not save the change.", "error");
    }
    redraw?.();
  }

  const passphraseCheck = (values) => {
    if (values.next.length < MIN_PASSPHRASE) throw new Error(`Use at least ${MIN_PASSPHRASE} characters.`);
    if (values.next !== values.again) throw new Error("The two passphrases do not match.");
  };
  const passphraseFields = [
    { name: "next", label: "New passphrase", type: "password", required: true, hint: `At least ${MIN_PASSPHRASE} characters.` },
    { name: "again", label: "Repeat it", type: "password", required: true },
  ];

  async function restore() {
    const file = await CD.pickFile(".json,application/json");
    if (!file) return;
    let blob;
    try {
      blob = JSON.parse(await file.text());
      if (!core.isVaultFile(blob)) throw new Error("wrong format");
    } catch {
      return CD.toast("That is not a GrabBox vault backup.", "error");
    }
    const values = await CD.ask("Restore backup", [{ name: "passphrase", label: "Passphrase of the backup", type: "password", required: true }], { okText: "Restore" });
    if (!values) return;
    try {
      const opened = await core.open(values.passphrase, blob);
      if (!hasVault()) {
        session = opened.session;
        data = opened.data;
        await persist();
        CD.toast("Vault restored");
        return redraw?.();
      }
      if (!session) return CD.toast("Unlock the vault first, then restore.", "error");
      const merged = core.merge(data, opened.data);
      await change(() => (data = merged.data), `Added ${merged.added} item${merged.added === 1 ? "" : "s"} from the backup`);
    } catch (error) {
      CD.toast(error.message, "error");
    }
  }

  function backup() {
    const blob = stored();
    if (!blob) return;
    CD.download(`grabbox-vault-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(blob), "application/json");
    CD.toast("Backup downloaded. It stays encrypted.");
  }

  async function changePassphrase() {
    const values = await CD.ask("Change passphrase", [{ name: "current", label: "Current passphrase", type: "password", required: true }, ...passphraseFields], { check: passphraseCheck });
    if (!values) return;
    try {
      await core.open(values.current, stored());
    } catch {
      return CD.toast("The current passphrase is wrong.", "error");
    }
    session = await core.newSession(values.next);
    await change(() => {}, "Passphrase changed. Old backups still use the old one.");
  }

  function setupScreen(root) {
    const first = h("input", { type: "password", autocomplete: "new-password", required: true });
    const again = h("input", { type: "password", autocomplete: "new-password", required: true });
    const error = h("p", { class: "error", role: "alert" });
    const submit = h("button", { class: "btn primary", type: "submit" }, "Create vault");
    root.append(
      h(
        "form",
        {
          class: "gate",
          onsubmit: async (event) => {
            event.preventDefault();
            try {
              passphraseCheck({ next: first.value, again: again.value });
              submit.disabled = true;
              session = await core.newSession(first.value);
              data = { apps: [] };
              await persist();
              redraw?.();
            } catch (problem) {
              session = null;
              data = null;
              submit.disabled = false;
              error.textContent = problem.message;
            }
          },
        },
        h("h1", {}, "Create your key vault"),
        h("p", { class: "muted" }, "Keys are encrypted with this passphrase and stay in this browser. Nobody can recover it for you, so write it down somewhere safe."),
        h("label", { class: "field" }, h("span", {}, "Passphrase (at least 8 characters)"), first),
        h("label", { class: "field" }, h("span", {}, "Repeat it"), again),
        error,
        submit,
        h("button", { type: "button", class: "btn", onclick: restore }, "Restore from a backup"),
      ),
    );
  }

  function lockedScreen(root) {
    const input = h("input", { type: "password", autocomplete: "current-password", required: true });
    const error = h("p", { class: "error", role: "alert" });
    const submit = h("button", { class: "btn primary", type: "submit" }, "Unlock");
    async function erase() {
      const values = await CD.ask("Erase the vault", [{ name: "word", label: "Type ERASE to confirm", required: true }], {
        okText: "Erase",
        note: "Every app, key and snippet in this browser will be deleted. This cannot be undone.",
        check: (v) => {
          if (v.word !== "ERASE") throw new Error("Type ERASE in capital letters.");
        },
      });
      if (!values) return;
      CD.store.remove(KEY);
      redraw?.();
    }
    root.append(
      h(
        "form",
        {
          class: "gate",
          onsubmit: async (event) => {
            event.preventDefault();
            submit.disabled = true;
            error.textContent = "";
            try {
              const opened = await core.open(input.value, stored());
              session = opened.session;
              data = opened.data;
              lastActive = Date.now();
              redraw?.();
            } catch (problem) {
              submit.disabled = false;
              error.textContent = problem.message;
              input.select();
            }
          },
        },
        h("h1", {}, "Key vault is locked"),
        h("label", { class: "field" }, h("span", {}, "Passphrase"), input),
        error,
        submit,
        h("button", { type: "button", class: "btn link", onclick: erase }, "Forgot it? Erase the vault"),
      ),
    );
    input.focus();
  }

  const nameTaken = (name, exceptId) => data.apps.some((a) => a.id !== exceptId && a.name.toLowerCase() === name.toLowerCase());

  async function appDialog(app) {
    const values = await CD.ask(app ? "Rename app" : "New app", [{ name: "name", label: "App name", value: app?.name, required: true, hint: "For example: hellp" }], {
      okText: app ? "Rename" : "Create",
      check: (v) => {
        if (!v.name.trim()) throw new Error("Enter a name.");
        if (nameTaken(v.name.trim(), app?.id)) throw new Error("You already have an app with this name.");
      },
    });
    if (!values) return;
    const name = values.name.trim();
    const id = app?.id || core.newId();
    selected = id;
    await change((d) => {
      const found = d.apps.find((a) => a.id === id);
      if (found) found.name = name;
      else d.apps.push({ id, name, items: [] });
    });
  }

  async function itemDialog(appId, type, item) {
    const isKey = type === "key";
    const values = await CD.ask(
      `${item ? "Edit" : "Add"} ${isKey ? "key" : "snippet"}`,
      [
        { name: "label", label: "Name", value: item?.label, required: true, hint: isKey ? "For example: API_KEY" : "For example: header code" },
        // Keys use a visible box too: multi-line secrets such as private keys must keep their line breaks.
        { name: "value", label: isKey ? "Key value" : "Snippet", type: "textarea", value: item?.value, required: true },
      ],
      {
        check: (v) => {
          if (!v.label.trim()) throw new Error("Enter a name.");
        },
      },
    );
    if (!values) return;
    const next = {
      id: item?.id || core.newId(),
      type,
      label: values.label.trim(),
      // Trim stray spaces from pasted one-line keys; leave multi-line secrets exactly as pasted.
      value: isKey && !values.value.trim().includes("\n") ? values.value.trim() : values.value,
      updatedAt: Date.now(),
    };
    await change((d) => {
      const app = d.apps.find((a) => a.id === appId);
      if (!app) return;
      const at = app.items.findIndex((i) => i.id === next.id);
      if (at < 0) app.items.push(next);
      else app.items[at] = next;
    }, "Saved");
  }

  function itemRow(app, item) {
    const isKey = item.type === "key";
    const visible = !isKey || shown.has(item.id);
    return h(
      "li",
      { class: "item" },
      h(
        "div",
        { class: "row" },
        h("strong", { class: "grow" }, item.label),
        h("span", { class: "badge" }, isKey ? "key" : "snippet"),
      ),
      h("pre", { class: "value code" }, visible ? item.value : "••••••••••••"),
      h(
        "div",
        { class: "row" },
        h("button", { class: "btn primary small", onclick: () => CD.copy(item.value, item.label) }, "Copy"),
        isKey
          ? h("button", { class: "btn small", onclick: () => { if (visible) shown.delete(item.id); else shown.add(item.id); redraw?.(); } }, visible ? "Hide" : "Show")
          : null,
        h("button", { class: "btn small", onclick: () => itemDialog(app.id, item.type, item) }, "Edit"),
        h(
          "button",
          {
            class: "btn small",
            onclick: async () => {
              if (!(await CD.confirm("Delete item?", `"${item.label}" will be removed from ${app.name}.`, "Delete", true))) return;
              change((d) => {
                const found = d.apps.find((a) => a.id === app.id);
                if (found) found.items = found.items.filter((i) => i.id !== item.id);
              }, "Deleted");
            },
          },
          "Delete",
        ),
      ),
    );
  }

  function openScreen(root) {
    if (!data.apps.some((a) => a.id === selected)) selected = data.apps[0]?.id || "";
    const app = data.apps.find((a) => a.id === selected);

    const appList = h("ul", { class: "applist" });
    const search = h("input", { type: "search", "aria-label": "Search apps and items", placeholder: "Search" });
    function drawApps() {
      const term = search.value.trim().toLowerCase();
      const matches = data.apps.filter(
        (a) => !term || a.name.toLowerCase().includes(term) || a.items.some((i) => i.label.toLowerCase().includes(term)),
      );
      appList.replaceChildren(
        ...matches.map((a) =>
          h(
            "li",
            {},
            h(
              "button",
              { class: `appname ${a.id === selected ? "on" : ""}`, "aria-current": a.id === selected ? "true" : undefined, onclick: () => { selected = a.id; shown.clear(); redraw?.(); } },
              h("span", { class: "grow" }, a.name),
              h("span", { class: "badge" }, String(a.items.length)),
            ),
          ),
        ),
      );
    }
    search.addEventListener("input", drawApps);
    drawApps();

    async function deleteApp() {
      if (!(await CD.confirm("Delete app?", `"${app.name}" and its ${app.items.length} item(s) will be removed.`, "Delete app", true))) return;
      change((d) => (d.apps = d.apps.filter((a) => a.id !== app.id)), "App deleted");
    }

    const keys = app ? app.items.filter((i) => i.type === "key") : [];
    root.append(
      h(
        "div",
        { class: "toolbar" },
        h("h1", {}, "Key vault"),
        h("span", { class: "grow" }),
        h("button", { class: "btn", onclick: backup }, "Download backup"),
        h("button", { class: "btn", onclick: restore }, "Restore backup"),
        h("button", { class: "btn", onclick: changePassphrase }, "Change passphrase"),
        h("button", { class: "btn", onclick: lock }, "Lock now"),
      ),
      h(
        "div",
        { class: "vault" },
        h("aside", {}, h("button", { class: "btn primary", onclick: () => appDialog() }, "New app"), data.apps.length > 5 ? search : null, appList),
        app
          ? h(
              "section",
              {},
              h(
                "div",
                { class: "toolbar" },
                h("h2", {}, app.name),
                h("span", { class: "grow" }),
                h("button", { class: "btn small", onclick: () => appDialog(app) }, "Rename"),
                h("button", { class: "btn small", onclick: deleteApp }, "Delete app"),
              ),
              h(
                "div",
                { class: "row" },
                h("button", { class: "btn primary", onclick: () => itemDialog(app.id, "key") }, "Add key"),
                h("button", { class: "btn", onclick: () => itemDialog(app.id, "snippet") }, "Add snippet"),
                keys.length ? h("button", { class: "btn", onclick: () => CD.copy(core.toEnv(app), "All keys (.env)") }, "Copy all as .env") : null,
                keys.length ? h("button", { class: "btn", onclick: () => CD.copy(JSON.stringify(core.keyMap(app), null, 2), "All keys (JSON)") }, "Copy all as JSON") : null,
              ),
              app.items.length
                ? h("ul", { class: "list" }, app.items.map((item) => itemRow(app, item)))
                : h("p", { class: "muted" }, "Nothing here yet. Add a key or a snippet, then copy it any time."),
            )
          : h("section", {}, h("p", { class: "muted" }, "Make your first app, then add its keys.")),
      ),
    );
  }

  CD.views.vault = {
    mount(root) {
      if (!window.crypto?.subtle) {
        root.append(
          h("p", { class: "notice" }, "The vault needs a secure address. Open GrabBox on this computer at http://localhost:4321, or serve it over https."),
        );
        return {};
      }
      redraw = () => {
        root.replaceChildren();
        if (session) openScreen(root);
        else if (hasVault()) lockedScreen(root);
        else setupScreen(root);
      };
      redraw();
      return {
        destroy() {
          redraw = null;
          shown.clear();
        },
      };
    },
  };
})();
