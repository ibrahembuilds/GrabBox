// Pure helpers for the HTML studio. Works in the browser and in Node (for tests).
(function (root) {
  "use strict";

  const isFullDocument = (html) => /<!doctype html|<html[\s>]/i.test(html);

  // Text placed inside <script> or <style> must not be able to close the tag early.
  const safeScript = (code) => code.replace(/<\/(script)/gi, "<\\/$1");
  const safeStyle = (code) => code.replace(/<\/(style)/gi, "<\\/$1");

  // Insert `extra` before the first (or last) match of `tag`, else at the given end of the text.
  function insert(doc, tag, extra, last) {
    const matches = [...doc.matchAll(tag)];
    const match = last ? matches[matches.length - 1] : matches[0];
    if (!match) return last ? doc + extra : extra + doc;
    return doc.slice(0, match.index) + extra + doc.slice(match.index);
  }

  /** Combine the three editors into one standalone HTML file. */
  function buildDocument({ html = "", css = "", js = "" }, title = "My page") {
    const style = css.trim() ? `<style>\n${safeStyle(css)}\n</style>\n` : "";
    const script = js.trim() ? `<script>\n${safeScript(js)}\n</script>\n` : "";
    if (isFullDocument(html)) {
      let doc = html;
      if (style) {
        doc = /<\/head>/i.test(doc)
          ? insert(doc, /<\/head>/gi, style, false)
          : insert(doc, /<body[\s>]/gi, style, false);
      }
      if (script) doc = insert(doc, /<\/body>/gi, script, true);
      return doc;
    }
    const name = String(title).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
    return (
      `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n` +
      `<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${name}</title>\n` +
      `${style}</head>\n<body>\n${html}\n${script}</body>\n</html>\n`
    );
  }

  // Runs inside the preview before the user's code: forwards console output and errors,
  // gives snippets a throw-away localStorage, and exposes vault keys only when asked.
  function bridge(runId, keys) {
    const source = function (run, appKeys) {
      const show = (value) => {
        if (typeof value === "string") return value;
        if (value instanceof Error) return value.name + ": " + value.message;
        try {
          const text = JSON.stringify(value);
          return text === undefined ? String(value) : text;
        } catch (error) {
          return String(value);
        }
      };
      const send = (level, args) => {
        try {
          parent.postMessage({ type: "cd-console", run, level, text: args.map(show).join(" ").slice(0, 4000) }, "*");
        } catch (error) {
          /* the studio is gone */
        }
      };
      ["log", "info", "warn", "error", "debug"].forEach((level) => {
        const original = console[level].bind(console);
        console[level] = (...args) => {
          send(level, args);
          original(...args);
        };
      });
      addEventListener("error", (event) => send("error", [event.message || "A file failed to load"]));
      addEventListener("unhandledrejection", (event) => send("error", ["Unhandled promise rejection:", event.reason]));
      ["localStorage", "sessionStorage"].forEach((name) => {
        try {
          void window[name].length;
        } catch (error) {
          const map = new Map();
          const store = {
            getItem: (key) => (map.has(String(key)) ? map.get(String(key)) : null),
            setItem: (key, value) => void map.set(String(key), String(value)),
            removeItem: (key) => void map.delete(String(key)),
            clear: () => map.clear(),
            key: (index) => [...map.keys()][index] ?? null,
            get length() {
              return map.size;
            },
          };
          Object.defineProperty(window, name, { value: store });
        }
      });
      if (appKeys) window.APP = Object.freeze(appKeys);
      addEventListener("load", () => setTimeout(() => parent.postMessage({ type: "cd-loaded", run }, "*"), 0));
    };
    const json = (value) => JSON.stringify(value).replace(/</g, "\\u003c");
    return `<script>(${source})(${json(runId)}, ${json(keys || null)});</script>`;
  }

  /** The document that is actually run in the preview frame. */
  function buildPreview(project, runId, keys) {
    const doc = buildDocument(project, "Preview");
    // (?:\s...) so that <header> is not mistaken for <head>
    const head =
      doc.match(/<head(?:\s[^>]*)?>/i) || doc.match(/<html(?:\s[^>]*)?>/i) || doc.match(/<!doctype[^>]*>/i);
    const at = head ? head.index + head[0].length : 0;
    return doc.slice(0, at) + bridge(runId, keys) + doc.slice(at);
  }

  const api = { buildDocument, buildPreview, isFullDocument };
  if (typeof module === "object" && module.exports) module.exports = api;
  else (root.CD = root.CD || {}).studioCore = api;
})(typeof self === "object" ? self : globalThis);
