// Hash router, so the studio and vault also work when index.html is opened as a file.
(function () {
  "use strict";
  const CD = window.CD;
  const main = document.getElementById("main");
  let current = null;
  let currentHash = "";

  function route(hash) {
    const [, section = "", param = ""] = hash.match(/^#\/([^/]*)\/?(.*)$/) || [];
    if (section === "p") return { name: "page", param, nav: "home", title: param };
    if (section === "studio") return { name: "studio", nav: "studio", title: "HTML Studio" };
    if (section === "vault") return { name: "vault", nav: "vault", title: "Key Vault" };
    return { name: "home", nav: "home", title: "" };
  }

  let asking = false;
  async function show() {
    const hash = location.hash || "#/";
    if (hash === currentHash || asking) return;
    if (current?.isDirty?.()) {
      asking = true;
      const leave = await CD.confirm("Leave without saving?", "Your latest text has not been saved to this page.", "Leave", true);
      asking = false;
      if (!leave) {
        CD.studioImport = null;
        history.replaceState(null, "", currentHash);
        return;
      }
    }
    current?.destroy?.();
    currentHash = location.hash || "#/";
    const next = route(currentHash);
    const root = document.createElement("div");
    root.className = `view view-${next.name}`;
    main.replaceChildren(root);
    current = CD.views[next.name].mount(root, next.param) || {};
    document.title = next.title ? `${next.title} · GrabBox` : "GrabBox";
    document.querySelectorAll("[data-nav]").forEach((link) => {
      if (link.dataset.nav === next.nav) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
  }

  window.addEventListener("hashchange", show);
  window.addEventListener("beforeunload", (event) => {
    if (current?.isDirty?.()) event.preventDefault();
  });
  show();
})();
