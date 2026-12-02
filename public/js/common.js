// Shared UI helpers. All text goes into the page with textContent, never innerHTML.
(function () {
  "use strict";
  const CD = (window.CD = window.CD || {});
  CD.views = {};

  /** h("button", {class: "btn", onclick}, "Save") */
  CD.h = function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
      else if (key === "class") el.className = value;
      else if (key === "value") continue;
      else if (key in el && typeof value === "boolean") el[key] = value;
      else el.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat(Infinity)) {
      if (child === undefined || child === null || child === false) continue;
      el.append(child instanceof Node ? child : String(child));
    }
    if (props && props.value !== undefined) el.value = props.value; // after <option> children exist
    return el;
  };
  const h = CD.h;

  CD.toast = function toast(message, kind = "ok") {
    const item = h("div", { class: `toast ${kind}` }, message);
    document.getElementById("toasts").append(item);
    setTimeout(() => item.remove(), kind === "error" ? 6000 : 2600);
  };

  /** Copy to the clipboard. Falls back for plain http on a local network. */
  CD.copy = async function copy(text, what = "Text") {
    try {
      if (!navigator.clipboard) throw new Error("no clipboard API");
      await navigator.clipboard.writeText(text);
    } catch {
      const area = h("textarea", { class: "offscreen", readonly: true, value: text });
      (document.querySelector("dialog[open]") || document.body).append(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      if (!ok) return CD.toast("Could not copy. Select the text and press Ctrl+C.", "error");
    }
    CD.toast(`${what} copied`);
  };

  function dialog(title, body, okText, danger, collect) {
    return new Promise((resolve) => {
      const error = h("p", { class: "error", role: "alert" });
      const form = h(
        "form",
        { method: "dialog" },
        h("h2", {}, title),
        body,
        error,
        h(
          "div",
          { class: "row end" },
          h("button", { type: "button", class: "btn", onclick: () => box.close() }, "Cancel"),
          h("button", { type: "submit", class: `btn ${danger ? "danger" : "primary"}` }, okText),
        ),
      );
      const box = h("dialog", {}, form);
      let result = null;
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        try {
          result = collect();
          box.close();
        } catch (problem) {
          error.textContent = problem.message;
        }
      });
      box.addEventListener("close", () => {
        box.remove();
        resolve(result);
      });
      document.body.append(box);
      box.showModal();
    });
  }

  CD.confirm = async (title, message, okText = "OK", danger = false) =>
    Boolean(await dialog(title, h("p", {}, message), okText, danger, () => true));

  /**
   * Ask for values. fields: [{name, label, type, value, options, required, hint}]
   * check(values) may throw to keep the dialog open with a message.
   */
  CD.ask = function ask(title, fields, { okText = "Save", note, check } = {}) {
    const inputs = {};
    const body = [note ? h("p", { class: "muted" }, note) : null];
    for (const field of fields) {
      const common = { name: field.name, required: field.required, autocomplete: "off", spellcheck: "false" };
      let input;
      if (field.type === "textarea") {
        input = h("textarea", { ...common, rows: 7, class: "code", value: field.value || "" });
      } else if (field.type === "select") {
        input = h(
          "select",
          { ...common, value: field.value },
          field.options.map(([value, label]) => h("option", { value }, label)),
        );
      } else {
        input = h("input", {
          ...common,
          type: field.type || "text",
          value: field.value || "",
          autocomplete: field.type === "password" ? "new-password" : "off",
        });
      }
      inputs[field.name] = input;
      body.push(
        h("label", { class: "field" }, h("span", {}, field.label), input, field.hint ? h("small", {}, field.hint) : null),
      );
    }
    return dialog(title, body, okText, false, () => {
      const values = Object.fromEntries(Object.entries(inputs).map(([name, input]) => [name, input.value]));
      if (check) check(values);
      return values;
    });
  };

  CD.download = function download(name, content, type = "text/plain") {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = h("a", { href: url, download: name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  CD.pickFile = function pickFile(accept) {
    return new Promise((resolve) => {
      const input = h("input", { type: "file", accept });
      input.addEventListener("change", () => resolve(input.files[0] || null));
      input.click();
    });
  };

  CD.fileName = (name) => name.trim().replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-") || "file";

  CD.store = {
    read(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch {
        return fallback;
      }
    },
    write(key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
      } catch {
        CD.toast("Could not save: browser storage is full or blocked.", "error");
        return false;
      }
    },
    remove(key) {
      localStorage.removeItem(key);
    },
  };

  CD.size = (bytes) =>
    bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
})();
