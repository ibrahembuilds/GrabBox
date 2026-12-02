// HTML studio: three editors, sandboxed preview, console, named projects.
(function () {
  "use strict";
  const CD = window.CD;
  const h = CD.h;
  const { buildDocument, buildPreview } = CD.studioCore;

  const STARTER = {
    name: "",
    base: null,
    html: '<h1>Hello</h1>\n<button id="go">Click me</button>',
    css: "body {\n  font-family: system-ui, sans-serif;\n  padding: 24px;\n}",
    js: 'document.querySelector("#go").addEventListener("click", () => {\n  console.log("It works");\n});',
  };
  const LANGS = [["html", "HTML"], ["css", "CSS"], ["js", "JavaScript"]];
  const readProjects = () => CD.store.read("cd.projects", {});
  const parts = (p) => JSON.stringify([p.html, p.css, p.js]);

  CD.views.studio = {
    mount(root) {
      let project = CD.store.read("cd.draft", null) || { ...STARTER };
      let lang = "html";
      let keyAppId = "";
      let frame = null;
      let runId = "";
      let pending = null;
      let timer = 0;
      let lines = 0;
      let gone = false;

      const has = (name) => Object.hasOwn(readProjects(), name);
      function unsaved() {
        const saved = project.base !== null && has(project.base) ? readProjects()[project.base] : null;
        if (saved) return parts(saved) !== parts(project);
        return parts(project) !== parts(STARTER) && Boolean(project.html || project.css || project.js);
      }

      const nameInput = h("input", { class: "name", "aria-label": "Project name", placeholder: "Project name, for example hellp", maxlength: 80 });
      const openSelect = h("select", { "aria-label": "Open a saved project" });
      const state = h("span", { class: "muted", role: "status" });
      const editor = h("textarea", { class: "editor code", spellcheck: "false", autocapitalize: "off", autocomplete: "off", wrap: "off" });
      const langTabs = h("div", { class: "tabs" });
      const stage = h("div", { class: "stage" });
      const consoleBox = h("div", { class: "console code", role: "log", "aria-label": "Console output" });
      const keySelect = h("select", { "aria-label": "Keys available to the preview" });
      const autorun = h("input", { type: "checkbox", checked: CD.store.read("cd.autorun", true) });

      function keepDraft() {
        project.name = nameInput.value;
        CD.store.write("cd.draft", project);
        state.textContent = project.base !== null && !unsaved() ? "Saved" : unsaved() ? "Not saved yet" : "";
      }

      function showProject() {
        nameInput.value = project.name;
        editor.value = project[lang];
        editor.setAttribute("aria-label", `${lang.toUpperCase()} code`);
        langTabs.replaceChildren(
          ...LANGS.map(([id, label]) =>
            h("button", { type: "button", class: `tab ${id === lang ? "on" : ""}`, "aria-pressed": String(id === lang), onclick: () => { lang = id; showProject(); editor.focus(); } }, label),
          ),
        );
        keepDraft();
      }

      function listProjects() {
        const names = Object.keys(readProjects()).sort((a, b) => a.localeCompare(b));
        openSelect.replaceChildren(
          h("option", { value: "" }, names.length ? `Open saved (${names.length})` : "No saved projects"),
          ...names.map((name) => h("option", { value: name }, name)),
        );
        openSelect.value = "";
      }

      function listKeys() {
        const apps = CD.vault.isUnlocked() ? CD.vault.apps() : [];
        if (!apps.some((a) => a.id === keyAppId)) keyAppId = "";
        keySelect.replaceChildren(
          h("option", { value: "" }, CD.vault.isUnlocked() ? "No keys" : "Keys: unlock the vault first"),
          ...apps.map((app) => h("option", { value: app.id }, `Keys from ${app.name}`)),
        );
        keySelect.value = keyAppId;
        keySelect.disabled = !apps.length;
      }

      function addLine(level, text) {
        if (lines === 0) consoleBox.replaceChildren();
        lines += 1;
        if (lines > 300) consoleBox.firstChild?.remove();
        consoleBox.append(h("div", { class: `line ${level}` }, text));
        consoleBox.scrollTop = consoleBox.scrollHeight;
      }

      function clearConsole() {
        lines = 0;
        consoleBox.replaceChildren(h("div", { class: "muted" }, "Console output appears here."));
      }

      function run() {
        clearTimeout(timer);
        clearConsole();
        runId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const app = keyAppId && CD.vault.isUnlocked() ? CD.vault.apps().find((a) => a.id === keyAppId) : null;
        pending = buildPreview(project, runId, app ? CD.vaultCore.keyMap(app) : null);
        // If the code freezes the tab, this stays set and the next visit will not auto-run it.
        CD.store.write("cd.running", true);
        frame = h("iframe", { class: "preview", title: "Preview", sandbox: "allow-scripts allow-forms allow-modals", src: "sandbox.html" });
        stage.replaceChildren(frame);
      }

      function onMessage(event) {
        if (!frame || event.source !== frame.contentWindow || !event.data) return;
        const { type } = event.data;
        if (type === "cd-ready" && pending !== null) {
          frame.contentWindow.postMessage({ type: "cd-run", html: pending }, "*");
          pending = null; // sent once only
        } else if (type === "cd-console" && event.data.run === runId) {
          addLine(["warn", "error"].includes(event.data.level) ? event.data.level : "log", String(event.data.text));
        } else if (type === "cd-loaded" && event.data.run === runId) {
          CD.store.remove("cd.running");
        }
      }

      async function confirmDiscard() {
        return !unsaved() || CD.confirm("Discard unsaved changes?", "The current code is not saved under a name.", "Discard", true);
      }

      function replaceProject(next) {
        project = next;
        keyAppId = ""; // keys are never carried over to different code
        lang = "html";
        listKeys();
        showProject();
        run();
      }

      async function save() {
        const name = nameInput.value.trim();
        if (!name) {
          CD.toast("Give the project a name first.", "error");
          nameInput.focus();
          return;
        }
        const projects = readProjects();
        if (Object.hasOwn(projects, name) && name !== project.base) {
          if (!(await CD.confirm("Replace project?", `A project called "${name}" already exists.`, "Replace", true))) return;
        }
        Object.defineProperty(projects, name, { value: { html: project.html, css: project.css, js: project.js, updated: Date.now() }, enumerable: true, writable: true, configurable: true });
        if (!CD.store.write("cd.projects", projects)) return;
        project.name = name;
        project.base = name;
        listProjects();
        keepDraft();
        CD.toast(`Saved "${name}"`);
      }

      async function open(name) {
        if (!name) return;
        if (!(await confirmDiscard())) return listProjects();
        const saved = readProjects()[name];
        listProjects();
        if (saved) replaceProject({ name, base: name, html: saved.html, css: saved.css, js: saved.js });
      }

      async function remove() {
        if (project.base === null || !has(project.base)) return CD.toast("This project has not been saved yet.", "error");
        const name = project.base;
        if (!(await CD.confirm("Delete project?", `"${name}" will be removed from this browser. The code stays in the editor until you open another.`, "Delete", true))) return;
        const projects = readProjects();
        delete projects[name];
        CD.store.write("cd.projects", projects);
        project.base = null;
        listProjects();
        keepDraft();
        CD.toast(`Deleted "${name}"`);
      }

      async function fresh() {
        if (await confirmDiscard()) replaceProject({ name: "", base: null, html: "", css: "", js: "" });
      }

      async function openFile() {
        const file = await CD.pickFile(".html,.htm,.txt,text/html");
        if (!file) return;
        if (file.size > 2_000_000) return CD.toast("That file is too large for the editor (2 MB limit).", "error");
        const html = await file.text();
        if (gone || !(await confirmDiscard())) return;
        replaceProject({ name: file.name.replace(/\.(html?|txt)$/i, ""), base: null, html, css: "", js: "" });
      }

      function exportAll() {
        const projects = readProjects();
        if (!Object.keys(projects).length) return CD.toast("There are no saved projects yet.", "error");
        CD.download("grabbox-projects.json", JSON.stringify({ format: "grabbox-projects", projects }, null, 2), "application/json");
      }

      async function importAll() {
        const file = await CD.pickFile(".json,application/json");
        if (!file) return;
        try {
          const data = JSON.parse(await file.text());
          if (!["grabbox-projects", "copydesk-projects"].includes(data?.format)) throw new Error("not a backup");
          const projects = readProjects();
          let added = 0;
          for (const [name, p] of Object.entries(data.projects || {})) {
            if (name === "__proto__") continue;
            const next = { html: String(p?.html ?? ""), css: String(p?.css ?? ""), js: String(p?.js ?? ""), updated: Date.now() };
            let target = name;
            for (let n = 2; Object.hasOwn(projects, target) && parts(projects[target]) !== parts(next); n += 1) target = `${name} (${n})`;
            if (!Object.hasOwn(projects, target)) {
              projects[target] = next;
              added += 1;
            }
          }
          CD.store.write("cd.projects", projects);
          listProjects();
          CD.toast(`Imported ${added} project${added === 1 ? "" : "s"}`);
        } catch {
          CD.toast("That is not a GrabBox projects backup.", "error");
        }
      }

      const fileTitle = () => nameInput.value.trim() || "page";
      const full = () => buildDocument(project, fileTitle());

      nameInput.addEventListener("input", keepDraft);
      openSelect.addEventListener("change", () => open(openSelect.value));
      editor.addEventListener("input", () => {
        project[lang] = editor.value;
        keepDraft();
        clearTimeout(timer);
        if (autorun.checked) timer = setTimeout(run, 800);
      });
      let escaped = false;
      editor.addEventListener("keydown", (event) => {
        // Tab indents; press Escape first to move to the next control instead.
        if (event.key === "Tab" && !event.shiftKey && !escaped) {
          event.preventDefault();
          document.execCommand("insertText", false, "  ");
        }
        escaped = event.key === "Escape";
      });
      autorun.addEventListener("change", () => CD.store.write("cd.autorun", autorun.checked));
      keySelect.addEventListener("change", async () => {
        const chosen = keySelect.value;
        keySelect.value = keyAppId;
        if (chosen) {
          const ok = await CD.confirm(
            "Let the preview use these keys?",
            "The code in the editor will be able to read them and send them anywhere. Only continue with code you trust. In your code, use window.APP.NAME_OF_KEY.",
            "Use keys",
          );
          if (!ok) return;
        }
        keyAppId = chosen;
        keySelect.value = chosen;
        run();
      });

      const onKey = (event) => {
        if (!(event.ctrlKey || event.metaKey) || document.querySelector("dialog[open]")) return;
        if (event.key.toLowerCase() === "s") {
          event.preventDefault();
          save();
        } else if (event.key === "Enter") {
          event.preventDefault();
          run();
        }
      };
      document.addEventListener("keydown", onKey);
      window.addEventListener("message", onMessage);

      const widths = [["", "Full"], ["tablet", "Tablet"], ["phone", "Phone"]];
      const widthSelect = h(
        "select",
        { "aria-label": "Preview width", onchange: (event) => { stage.className = `stage ${event.target.value}`; } },
        widths.map(([value, label]) => h("option", { value }, label)),
      );
      const button = (label, onclick, cls = "") => h("button", { type: "button", class: `btn ${cls}`, onclick }, label);

      root.append(
        h("h1", { class: "sr-only" }, "HTML Studio"),
        h("div", { class: "toolbar" }, nameInput, button("Save", save, "primary"), openSelect, button("New", fresh), button("Delete", remove), state),
        h(
          "div",
          { class: "split" },
          h(
            "section",
            { class: "pane", "aria-label": "Code" },
            langTabs,
            editor,
            h(
              "div",
              { class: "row" },
              button("Copy this tab", () => CD.copy(project[lang], LANGS.find(([id]) => id === lang)[1])),
              button("Copy full page", () => CD.copy(full(), "Full page")),
              button("Download .html", () => CD.download(`${CD.fileName(fileTitle())}.html`, full(), "text/html")),
              button("Open file", openFile),
            ),
          ),
          h(
            "section",
            { class: "pane", "aria-label": "Result" },
            h("div", { class: "row" }, button("Run", run, "primary"), h("label", { class: "inline" }, autorun, "Run as I type"), h("span", { class: "grow" }), widthSelect, keySelect),
            stage,
            h("div", { class: "row" }, h("strong", {}, "Console"), h("span", { class: "grow" }), button("Clear", clearConsole, "small")),
            consoleBox,
          ),
        ),
        h("div", { class: "row footer" }, button("Back up all projects", exportAll), button("Restore backup", importAll), h("span", { class: "muted" }, "Ctrl+S saves. Ctrl+Enter runs.")),
      );

      listProjects();
      listKeys();
      clearConsole();

      const incoming = CD.studioImport;
      CD.studioImport = null;
      const froze = CD.store.read("cd.running", false);
      showProject();
      if (incoming) {
        confirmDiscard().then((ok) => {
          if (gone) return;
          if (ok) replaceProject({ name: incoming.name, base: null, html: incoming.html, css: "", js: "" });
          else run();
        });
      } else if (froze) {
        addLine("warn", "The last run did not finish, so it was not started again. Check for an endless loop, then press Run.");
      } else run();

      return {
        destroy() {
          gone = true;
          clearTimeout(timer);
          CD.store.remove("cd.running");
          document.removeEventListener("keydown", onKey);
          window.removeEventListener("message", onMessage);
        },
      };
    },
  };
})();
