// Home screen and shared pages.
(function () {
  "use strict";
  const CD = window.CD;
  const h = CD.h;
  const NAME_RE = /^[a-z0-9][a-z0-9_-]{2,63}$/;
  const EXPIRY = [
    ["1h", "1 hour"], ["6h", "6 hours"], ["12h", "12 hours"], ["24h", "24 hours"], ["48h", "48 hours"],
    ["3d", "3 days"], ["7d", "7 days"], ["30d", "30 days"], ["never", "Never delete"],
  ];
  const offline = location.protocol === "file:";

  // Public servers ask for an owner key before any change. Kept for this tab only.
  const ownerKey = () => sessionStorage.getItem("cd.owner") || "";
  async function askOwnerKey(message) {
    const values = await CD.ask("Owner key", [{ name: "key", label: "Owner key", type: "password", required: true }], {
      okText: "Continue",
      note: message,
    });
    // Header values must be plain ASCII.
    if (!values || !/^[\x21-\x7e]+$/.test(values.key.trim())) return false;
    sessionStorage.setItem("cd.owner", values.key.trim());
    return true;
  }

  async function api(path, { method = "GET", body, token } = {}) {
    const headers = {};
    if (method !== "GET") headers["x-grabbox"] = "1";
    if (method !== "GET" && ownerKey()) headers["x-owner-key"] = ownerKey();
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers["x-token"] = token;
    let response;
    try {
      response = await fetch(`api/pages/${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Error("Cannot reach the GrabBox server. Is its window still open?");
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (data.error === "owner_required" && (await askOwnerKey(data.message))) {
        return api(path, { method, body, token });
      }
      const error = new Error(data.message || "The request failed.");
      Object.assign(error, { status: response.status, code: data.error, page: data.page });
      throw error;
    }
    return data;
  }

  const serverNeeded = () =>
    h(
      "p",
      { class: "notice" },
      "Shared pages need the local server. Close this tab and double-click start.bat. The HTML Studio and Key Vault work without it.",
    );

  CD.views.home = {
    mount(root) {
      const input = h("input", {
        id: "page-name",
        placeholder: "your-page-name",
        autocomplete: "off",
        spellcheck: "false",
        maxlength: 64,
      });
      const error = h("p", { class: "error", role: "alert" });
      const form = h(
        "form",
        {
          class: "namebar",
          onsubmit: (event) => {
            event.preventDefault();
            const name = input.value.trim().toLowerCase();
            if (!NAME_RE.test(name)) {
              error.textContent = "Use 3 to 64 letters, numbers, - or _, starting with a letter or number.";
              return;
            }
            location.hash = `#/p/${name}`;
          },
        },
        h("label", { for: "page-name" }, offline ? "page/" : `${location.host}/`),
        input,
        h("button", { class: "btn primary", type: "submit" }, "Open page"),
      );
      const recent = CD.store.read("cd.recent", []);
      root.append(
        h(
          "section",
          { class: "hero" },
          h("h1", {}, "Type a name. Get a page."),
          h("p", { class: "muted" }, "Share text and files between your devices. No account, no ads, no tracking."),
          offline ? serverNeeded() : [form, error],
          !offline && recent.length
            ? h("p", { class: "recent" }, "Recent: ", recent.map((name) => h("a", { href: `#/p/${name}` }, name)))
            : null,
        ),
        h(
          "section",
          { class: "cards" },
          h("a", { class: "card", href: "#/studio" }, h("h2", {}, "HTML Studio"), h("p", {}, "Write HTML, CSS and JavaScript, run it in a sandbox, save it by name and copy it any time.")),
          h("a", { class: "card", href: "#/vault" }, h("h2", {}, "Key Vault"), h("p", {}, "Make an app by name, add its keys and snippets, and copy them with one click. Encrypted on this computer.")),
        ),
      );
      if (!offline) input.focus();
    },
  };

  CD.views.page = {
    mount(root, rawName) {
      const name = String(rawName || "").toLowerCase();
      if (offline) {
        root.append(serverNeeded());
        return {};
      }
      if (!NAME_RE.test(name)) {
        root.append(h("p", { class: "notice" }, "That is not a valid page name. ", h("a", { href: "#/" }, "Go back")));
        return {};
      }

      let token = sessionStorage.getItem(`cd.token.${name}`) || "";
      let server = null; // last state received
      let tabs = [];
      let active = 0;
      let dirty = false;
      let busy = false;
      let uploading = "";
      let showFiles = false;
      let gone = false;

      const box = h("div", { class: "page" });
      root.append(box);

      const setToken = (value) => {
        if (!value) return;
        token = value;
        sessionStorage.setItem(`cd.token.${name}`, value);
      };
      const copyTabs = (list) => list.map((t) => ({ title: t.title, content: t.content }));
      const fail = (error) => CD.toast(error.message, "error");

      function remember() {
        const list = CD.store.read("cd.recent", []).filter((n) => n !== name);
        CD.store.write("cd.recent", [name, ...list].slice(0, 8));
      }

      function accept(data) {
        server = data;
        setToken(data.token);
        tabs = data.exists ? copyTabs(data.tabs) : [{ title: "Text 1", content: "" }];
        active = Math.min(active, tabs.length - 1);
        dirty = false;
        render();
      }

      async function load() {
        try {
          const data = await api(name, { token });
          if (gone) return;
          if (data.needsPassword) return renderPassword();
          if (data.exists) remember();
          accept(data);
        } catch (error) {
          box.replaceChildren(h("p", { class: "notice" }, error.message));
        }
      }

      function renderPassword() {
        server = null;
        const input = h("input", { type: "password", id: "page-password", autocomplete: "current-password" });
        const message = h("p", { class: "error", role: "alert" });
        box.replaceChildren(
          h(
            "form",
            {
              class: "gate",
              onsubmit: async (event) => {
                event.preventDefault();
                try {
                  const data = await api(`${name}/unlock`, { method: "POST", body: { password: input.value } });
                  setToken(data.token);
                  load();
                } catch (error) {
                  message.textContent = error.message;
                }
              },
            },
            h("h1", {}, `${name} is protected`),
            h("label", { class: "field", for: "page-password" }, "Page password", input),
            message,
            h("button", { class: "btn primary", type: "submit" }, "Open page"),
          ),
        );
        input.focus();
      }

      const writable = () => !server.exists || server.canEdit;

      async function save({ force = false, password } = {}) {
        if (busy || !writable()) return false;
        busy = true;
        status();
        const sent = JSON.stringify(tabs);
        try {
          const data = await api(name, {
            method: "PUT",
            token,
            body: { tabs, version: server.exists ? server.version : 0, expiry: server.expiry, password },
          });
          server = data;
          setToken(data.token);
          dirty = JSON.stringify(tabs) !== sent; // typing may have continued during the save
          remember();
          if (!force) CD.toast("Saved");
          busy = false;
          render();
          return true;
        } catch (error) {
          busy = false;
          if (error.code === "conflict" && error.page) {
            const overwrite = await CD.confirm(
              "Someone else saved first",
              "Choose Overwrite to replace their text with yours, or Cancel to keep editing. Copy your text before reloading.",
              "Overwrite",
              true,
            );
            if (overwrite) {
              server = error.page;
              return save();
            }
          } else {
            // A missing owner key is not a reason to reload; the person can simply press Save again.
            if ([401, 403, 404].includes(error.status) && error.code !== "owner_required") offerReload(error.message);
            fail(error);
          }
          status();
          return false;
        }
      }

      function offerReload(message) {
        const banner = box.querySelector(".banner");
        if (!banner) return;
        banner.hidden = false;
        banner.replaceChildren(
          h("span", {}, `${message} Your unsaved text is still in the box. Copy it before reloading.`),
          h("button", { class: "btn small", onclick: () => { dirty = false; load(); } }, "Reload page"),
        );
      }

      async function unlockEdit() {
        const values = await CD.ask("Unlock editing", [{ name: "password", label: "Edit-lock password", type: "password", required: true }], { okText: "Unlock" });
        if (!values) return;
        try {
          const data = await api(`${name}/unlock`, { method: "POST", token, body: { kind: "edit", password: values.password } });
          setToken(data.token);
          load();
        } catch (error) {
          fail(error);
        }
      }

      async function changeSettings(body, done) {
        try {
          if (!server.exists) {
            // A new page is created already protected, never public for a moment.
            if (!(await save({ force: true, password: body.password }))) return;
            if (body.password) return CD.toast(done);
          } else if (dirty && !(await save({ force: true }))) return;
          const data = await api(`${name}/settings`, { method: "POST", token, body });
          accept(data);
          CD.toast(done);
        } catch (error) {
          fail(error);
        }
      }

      async function setSecret(kind) {
        const isEdit = kind === "editPassword";
        const on = isEdit ? server.editLocked : server.hasPassword;
        const title = isEdit ? "Edit lock" : "Page password";
        if (on) {
          const ok = await CD.confirm(`Remove ${title.toLowerCase()}?`, isEdit ? "Anyone who can open the page will be able to edit it." : "Anyone with the page name will be able to open it.", "Remove", true);
          if (ok) changeSettings({ [kind]: null }, `${title} removed`);
          return;
        }
        const values = await CD.ask(
          isEdit ? "Lock editing" : "Set a password",
          [{ name: "password", label: "New password", type: "password", required: true, hint: "At least 4 characters." }],
          {
            note: isEdit ? "Visitors can still read, copy and download." : "Visitors must enter this before they see anything.",
            check: (v) => {
              if (v.password.length < 4) throw new Error("Use at least 4 characters.");
            },
          },
        );
        if (values) changeSettings({ [kind]: values.password }, `${title} set`);
      }

      async function removePage() {
        const ok = await CD.confirm("Delete this page?", `All text and files on "${name}" are removed for everyone. This cannot be undone.`, "Delete page", true);
        if (!ok) return;
        try {
          await api(name, { method: "DELETE", token });
          dirty = false;
          const list = CD.store.read("cd.recent", []).filter((n) => n !== name);
          CD.store.write("cd.recent", list);
          location.hash = "#/";
          CD.toast("Page deleted");
        } catch (error) {
          fail(error);
        }
      }

      async function uploadFile() {
        const file = await CD.pickFile();
        if (!file || uploading) return;
        if (!server.exists && !(await save({ force: true }))) return;
        try {
          await api(`${name}/owner`, { method: "POST", token }); // asks for the key now, not mid-upload
        } catch (error) {
          return fail(error);
        }
        // XMLHttpRequest because fetch cannot report upload progress.
        const request = new XMLHttpRequest();
        request.open("POST", `api/pages/${name}/files?filename=${encodeURIComponent(file.name)}`);
        request.setRequestHeader("x-grabbox", "1");
        if (token) request.setRequestHeader("x-token", token);
        if (ownerKey()) request.setRequestHeader("x-owner-key", ownerKey());
        request.upload.onprogress = (event) => {
          uploading = `Uploading ${file.name}: ${Math.round((event.loaded / event.total) * 100)}%`;
          const line = box.querySelector(".progress");
          if (line) line.textContent = uploading;
        };
        request.onloadend = () => {
          uploading = "";
          let data = {};
          try {
            data = JSON.parse(request.responseText);
          } catch {
            /* connection dropped */
          }
          if (request.status === 201) {
            applyFiles(data);
            CD.toast("File uploaded");
          } else {
            render();
            CD.toast(data.message || "Upload failed. The file may be too large.", "error");
          }
        };
        uploading = `Uploading ${file.name}…`;
        render();
        request.send(file);
      }

      // After our own file change the version is one higher. Anything more means a save we
      // have not seen, so keep the old number and let the conflict check catch it.
      function applyFiles(data) {
        if (!dirty) return accept(data);
        if (data.version === server.version + 1) server.version = data.version;
        server.files = data.files;
        render();
      }

      async function deleteFile(file) {
        if (!(await CD.confirm("Delete file?", `"${file.name}" is removed for everyone.`, "Delete", true))) return;
        try {
          applyFiles(await api(`${name}/files/${file.id}`, { method: "DELETE", token }));
        } catch (error) {
          fail(error);
        }
      }

      async function renameTab() {
        const values = await CD.ask("Rename tab", [{ name: "title", label: "Tab name", value: tabs[active].title, required: true }]);
        if (!values) return;
        tabs[active].title = values.title.slice(0, 40);
        dirty = true;
        render();
      }

      async function removeTab() {
        if (tabs[active].content && !(await CD.confirm("Remove tab?", `"${tabs[active].title}" and its text will be removed when you save.`, "Remove", true))) return;
        tabs.splice(active, 1);
        active = Math.max(0, active - 1);
        dirty = true;
        render();
      }

      async function sendToStudio() {
        CD.studioImport = { html: tabs[active].content, name: `${name}-${tabs[active].title}` };
        location.hash = "#/studio";
      }

      function expiryText() {
        if (!server.exists) return "Not saved yet";
        if (server.expiresAt === null) return "Kept until you delete it";
        return `Deletes itself on ${new Date(server.expiresAt).toLocaleString()}`;
      }

      function status() {
        const el = box.querySelector(".state");
        if (el) el.textContent = busy ? "Saving…" : dirty ? "Unsaved changes" : server?.exists ? "Saved" : "New page";
      }

      function render() {
        const edit = writable();
        const link = `${location.origin}/${name}`;
        const tabButtons = tabs.map((tab, i) =>
          h(
            "button",
            {
              type: "button",
              class: `tab ${!showFiles && i === active ? "on" : ""}`,
              onclick: () => {
                active = i;
                showFiles = false;
                render();
              },
            },
            tab.title,
          ),
        );
        const filesPane = () =>
          h(
            "div",
            { class: "files" },
            server.exists && server.files.length
              ? h(
                  "ul",
                  { class: "list" },
                  server.files.map((file) =>
                    h(
                      "li",
                      {},
                      h("span", { class: "grow" }, file.name, " ", h("small", { class: "muted" }, CD.size(file.size))),
                      h("a", { class: "btn small", href: `api/pages/${name}/files/${file.id}${token ? `?token=${encodeURIComponent(token)}` : ""}`, download: file.name }, "Download"),
                      edit ? h("button", { class: "btn small", onclick: () => deleteFile(file) }, "Delete") : null,
                    ),
                  ),
                )
              : h("p", { class: "muted" }, "No files yet."),
            uploading ? h("p", { class: "progress", role: "status" }, uploading) : null,
            edit
              ? h("button", { class: "btn", disabled: Boolean(uploading) || (server.files?.length || 0) >= 5, onclick: uploadFile }, "Upload a file")
              : null,
            h("p", { class: "muted" }, "Up to 5 files, 100 MB each."),
          );
        const textarea = h("textarea", {
          class: "editor code",
          "aria-label": `Text of ${tabs[active].title}`,
          placeholder: edit ? "Type or paste, then press Save (Ctrl+S)" : "",
          spellcheck: "false",
          readonly: !edit,
          value: tabs[active].content,
          oninput: (event) => {
            tabs[active].content = event.target.value;
            dirty = true;
            status();
          },
        });

        const old = box.querySelector(".editor");
        const caret = old && old === document.activeElement ? [old.selectionStart, old.selectionEnd, old.scrollTop] : null;
        // replaceChildren would print a skipped (null) block as the word "null", so filter first.
        const blocks = [
          h(
            "div",
            { class: "toolbar" },
            h("h1", {}, name),
            h("span", { class: "state muted", role: "status" }),
            h("span", { class: "grow" }),
            h("button", { class: "btn", onclick: () => CD.copy(link, "Page link") }, "Copy link"),
          ),
          h("div", { class: "banner notice", hidden: true }),
          server.exists && !edit
            ? h("div", { class: "notice row" }, h("span", { class: "grow" }, "Read-only: this page has an edit lock."), h("button", { class: "btn small", onclick: unlockEdit }, "Unlock editing"))
            : null,
          h(
            "div",
            { class: "tabs" },
            tabButtons,
            edit && tabs.length < 10
              ? h("button", { class: "tab", "aria-label": "Add text tab", onclick: () => { tabs.push({ title: `Text ${tabs.length + 1}`, content: "" }); active = tabs.length - 1; showFiles = false; dirty = true; render(); } }, "+")
              : null,
            h("span", { class: "grow" }),
            h("button", { class: `tab ${showFiles ? "on" : ""}`, onclick: () => { showFiles = true; render(); } }, `Files (${server.exists ? server.files.length : 0})`),
          ),
          showFiles
            ? filesPane()
            : h(
                "div",
                {},
                textarea,
                h(
                  "div",
                  { class: "row" },
                  h("button", { class: "btn", onclick: () => CD.copy(tabs[active].content, "Text") }, "Copy text"),
                  h("button", { class: "btn", onclick: sendToStudio }, "Run as HTML"),
                  edit ? h("button", { class: "btn", onclick: renameTab }, "Rename tab") : null,
                  edit && tabs.length > 1 ? h("button", { class: "btn", onclick: removeTab }, "Remove tab") : null,
                ),
              ),
          edit
            ? h(
                "div",
                { class: "row footer" },
                h("button", { class: "btn primary", onclick: () => save() }, "Save"),
                h(
                  "label",
                  { class: "inline" },
                  "Delete after",
                  h(
                    "select",
                    {
                      value: server.expiry || "48h",
                      onchange: (event) => {
                        if (server.exists) changeSettings({ expiry: event.target.value }, "Timer updated");
                        else server.expiry = event.target.value;
                      },
                    },
                    EXPIRY.map(([value, label]) => h("option", { value }, label)),
                  ),
                ),
                h("button", { class: "btn", onclick: () => setSecret("password") }, server.hasPassword ? "Remove password" : "Set password"),
                h("button", { class: "btn", onclick: () => setSecret("editPassword") }, server.editLocked ? "Remove edit lock" : "Edit lock"),
                server.exists ? h("button", { class: "btn danger", onclick: removePage }, "Delete page") : null,
              )
            : null,
          h("p", { class: "muted" }, expiryText()),
        ];
        box.replaceChildren(...blocks.filter(Boolean));
        status();
        if (caret && !showFiles) {
          textarea.focus();
          textarea.setSelectionRange(caret[0], caret[1]);
          textarea.scrollTop = caret[2];
        }
      }

      // Pick up other people's saves every few seconds.
      const timer = setInterval(async () => {
        if (!server?.exists || busy || uploading || document.hidden || document.querySelector("dialog[open]")) return;
        const seen = server.version;
        try {
          const data = await api(name, { token });
          if (gone || busy || !server || server.version !== seen) return;
          if (data.needsPassword) {
            if (!dirty) renderPassword();
            else offerReload("The page password changed.");
          } else if (!data.exists) {
            if (!dirty) accept(data);
            else offerReload("This page was deleted or has expired.");
          } else if (data.version !== seen) {
            if (!dirty) {
              accept(data);
              CD.toast("Updated with new changes");
            } else offerReload("Someone else saved changes.");
          }
        } catch {
          /* server temporarily unreachable; try again next tick */
        }
      }, 4000);

      const onKey = (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s" && server) {
          event.preventDefault();
          if (!document.querySelector("dialog[open]")) save();
        }
      };
      document.addEventListener("keydown", onKey);
      box.append(h("p", { class: "muted" }, "Loading…"));
      load();

      return {
        isDirty: () => dirty,
        destroy() {
          gone = true;
          clearInterval(timer);
          document.removeEventListener("keydown", onKey);
        },
      };
    },
  };
})();
