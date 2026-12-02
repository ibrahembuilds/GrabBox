// Encryption and data helpers for the key vault. Works in the browser and in Node (for tests).
(function (root) {
  "use strict";

  const ITERATIONS = 600_000;
  const FORMATS = ["grabbox-vault", "copydesk-vault"]; // the second is the earlier name
  const isVaultFile = (blob) => FORMATS.includes(blob?.format);
  const crypto = root.crypto;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  function toBase64(bytes) {
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }
  const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

  async function deriveKey(passphrase, salt, iterations) {
    const material = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  }

  /** A session holds the derived key so the passphrase itself is not kept. */
  async function newSession(passphrase) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    return { salt, iterations: ITERATIONS, key: await deriveKey(passphrase, salt, ITERATIONS) };
  }

  async function seal(session, data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, session.key, encoder.encode(JSON.stringify(data)));
    return {
      format: FORMATS[0],
      version: 1,
      iterations: session.iterations,
      salt: toBase64(session.salt),
      iv: toBase64(iv),
      data: toBase64(new Uint8Array(cipher)),
    };
  }

  async function decrypt(key, blob) {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(blob.iv) }, key, fromBase64(blob.data));
    return JSON.parse(decoder.decode(plain));
  }

  async function open(passphrase, blob) {
    if (
      !isVaultFile(blob) ||
      blob.version !== 1 ||
      !Number.isInteger(blob.iterations) ||
      blob.iterations < 1000 ||
      blob.iterations > 5_000_000
    ) {
      throw new Error("This is not a GrabBox vault file.");
    }
    const salt = fromBase64(blob.salt);
    const key = await deriveKey(passphrase, salt, blob.iterations);
    let data;
    try {
      data = await decrypt(key, blob);
    } catch {
      throw new Error("Wrong passphrase.");
    }
    return { session: { salt, iterations: blob.iterations, key }, data: clean(data) };
  }

  const newId = () => toBase64(crypto.getRandomValues(new Uint8Array(9))).replace(/\+/g, "-").replace(/\//g, "_");

  /** Keep only the fields the app understands, so an imported file cannot add surprises. */
  function clean(data) {
    const apps = Array.isArray(data?.apps) ? data.apps : [];
    return {
      apps: apps.map((app) => ({
        id: String(app?.id || newId()),
        name: String(app?.name || "Untitled"),
        items: (Array.isArray(app?.items) ? app.items : []).map((item) => ({
          id: String(item?.id || newId()),
          type: item?.type === "snippet" ? "snippet" : "key",
          label: String(item?.label || "Untitled"),
          value: String(item?.value ?? ""),
          updatedAt: Number(item?.updatedAt) || 0,
        })),
      })),
    };
  }

  /** Add everything from `incoming` that is not already there. Nothing is overwritten. */
  function merge(current, incoming) {
    const result = clean(current);
    let added = 0;
    for (const app of clean(incoming).apps) {
      let target = result.apps.find((a) => a.name.toLowerCase() === app.name.toLowerCase());
      if (!target) {
        target = { id: newId(), name: app.name, items: [] };
        result.apps.push(target);
      }
      for (const item of app.items) {
        const same = target.items.some((i) => i.type === item.type && i.label === item.label && i.value === item.value);
        if (!same) {
          target.items.push({ ...item, id: newId() });
          added += 1;
        }
      }
    }
    return { data: result, added };
  }

  function envName(label) {
    const name = label.trim().replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase() || "KEY";
    return /^[0-9]/.test(name) ? `_${name}` : name;
  }

  /** The app's keys as NAME=value pairs. Duplicate names get a number. */
  function keyMap(app) {
    const map = {};
    for (const item of app.items.filter((i) => i.type === "key")) {
      const base = envName(item.label);
      let name = base;
      for (let n = 2; Object.hasOwn(map, name); n += 1) name = `${base}_${n}`;
      map[name] = item.value;
    }
    return map;
  }

  function toEnv(app) {
    return Object.entries(keyMap(app))
      .map(([name, value]) => {
        if (/^[A-Za-z0-9_.\/:+=@-]*$/.test(value)) return `${name}=${value}`;
        // Single quotes keep $ and backslashes literal; fall back to double quotes if needed.
        if (!/['\r\n]/.test(value)) return `${name}='${value}'`;
        return `${name}="${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r/g, "\\r").replace(/\n/g, "\\n")}"`;
      })
      .join("\n");
  }

  const api = { isVaultFile, newSession, seal, open, decrypt, clean, merge, envName, keyMap, toEnv, newId };
  if (typeof module === "object" && module.exports) module.exports = api;
  else (root.CD = root.CD || {}).vaultCore = api;
})(typeof self === "object" ? self : globalThis);
