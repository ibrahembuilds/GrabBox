"use strict";
// GrabBox server: static app + shared pages API. No dependencies (Node 24+).
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const os = require("node:os");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { pipeline } = require("node:stream/promises");
const { Transform } = require("node:stream");
const { DatabaseSync } = require("node:sqlite");

const scrypt = promisify(crypto.scrypt);

const HOUR = 36e5;
const EXPIRY = {
  "1h": HOUR, "6h": 6 * HOUR, "12h": 12 * HOUR, "24h": 24 * HOUR, "48h": 48 * HOUR,
  "3d": 72 * HOUR, "7d": 168 * HOUR, "30d": 720 * HOUR, never: null,
};
const DEFAULT_LIMITS = {
  tabs: 10,
  tabChars: 200_000,
  totalChars: 1_000_000,
  jsonBytes: 7_000_000,
  files: 5,
  fileBytes: 100 * 1024 * 1024,
  passwordMin: 4,
  attempts: 10,
  attemptWindow: 10 * 60 * 1000,
  tokenLife: 12 * HOUR,
  pages: 2000,
  storageBytes: 2 * 1024 * 1024 * 1024, // all uploaded files together
};
const NAME_RE = /^[a-z0-9][a-z0-9_-]{2,63}$/;
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};
const APP_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; " +
  "connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; " +
  "form-action 'self'; frame-ancestors 'none'";
// The preview frame runs the user's own code, so it is permissive but isolated by `sandbox`.
const SANDBOX_CSP =
  "sandbox allow-scripts allow-forms allow-modals; " +
  "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'";

class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    Object.assign(this, { status, code, extra });
  }
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 32);
  return `${salt.toString("hex")}:${key.toString("hex")}`;
}

async function checkPassword(password, stored) {
  const [salt, key] = stored.split(":");
  const actual = await scrypt(password, Buffer.from(salt, "hex"), 32);
  return crypto.timingSafeEqual(actual, Buffer.from(key, "hex"));
}

function createServer(options = {}) {
  const dataDir = options.dataDir || path.join(__dirname, "data");
  const publicDir = options.publicDir || path.join(__dirname, "public");
  const allowedHosts = (options.allowedHosts || []).map((h) => h.toLowerCase());
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const now = options.now || Date.now;
  // Public hosting: with an owner key, visitors can read and copy but only its holder can change things.
  const digest = (value) => crypto.createHash("sha256").update(String(value)).digest();
  const ownerDigest = options.ownerKey ? digest(options.ownerKey) : null;
  // Behind a reverse proxy every request comes from the proxy; it appends the real address.
  const clientAddress = (req) =>
    (options.trustProxy && String(req.headers["x-forwarded-for"] || "").split(",").pop().trim()) ||
    req.socket.remoteAddress;
  const filesDir = path.join(dataDir, "files");
  fs.mkdirSync(filesDir, { recursive: true });

  // Data saved under the earlier name (copydesk.db) keeps being used.
  const oldDb = path.join(dataDir, "copydesk.db");
  const db = new DatabaseSync(fs.existsSync(oldDb) ? oldDb : path.join(dataDir, "grabbox.db"));
  db.exec("PRAGMA busy_timeout = 5000"); // wait if a sync or backup tool briefly holds the file
  db.exec(`
    CREATE TABLE IF NOT EXISTS pages (
      name TEXT PRIMARY KEY, uid TEXT NOT NULL, version INTEGER NOT NULL, tabs TEXT NOT NULL,
      updated_at INTEGER NOT NULL, expires_at INTEGER, expiry TEXT NOT NULL,
      password_hash TEXT, edit_hash TEXT
    );
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY, page TEXT NOT NULL, name TEXT NOT NULL,
      size INTEGER NOT NULL, uploaded_at INTEGER NOT NULL
    );
  `);
  const q = {
    page: db.prepare("SELECT * FROM pages WHERE name = ?"),
    expired: db.prepare("SELECT name FROM pages WHERE expires_at IS NOT NULL AND expires_at <= ?"),
    insert: db.prepare(
      "INSERT INTO pages (name, uid, version, tabs, updated_at, expires_at, expiry, password_hash, edit_hash) VALUES (?,?,1,?,?,?,?,?,NULL)",
    ),
    saveTabs: db.prepare("UPDATE pages SET tabs = ?, version = version + 1, updated_at = ? WHERE name = ?"),
    saveSettings: db.prepare(
      "UPDATE pages SET password_hash = ?, edit_hash = ?, expiry = ?, expires_at = ?, version = version + 1, updated_at = ? WHERE name = ?",
    ),
    touch: db.prepare("UPDATE pages SET version = version + 1, updated_at = ? WHERE name = ?"),
    drop: db.prepare("DELETE FROM pages WHERE name = ?"),
    files: db.prepare("SELECT id, name, size, uploaded_at AS uploadedAt FROM files WHERE page = ? ORDER BY uploaded_at, id"),
    file: db.prepare("SELECT * FROM files WHERE id = ? AND page = ?"),
    addFile: db.prepare("INSERT INTO files (id, page, name, size, uploaded_at) VALUES (?,?,?,?,?)"),
    dropFile: db.prepare("DELETE FROM files WHERE id = ?"),
    pageCount: db.prepare("SELECT COUNT(*) AS n FROM pages"),
    stored: db.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM files"),
  };

  const tokens = new Map(); // token -> { uid, view, edit, expires }
  const attempts = new Map(); // ip|page -> { count, resetAt }

  function removeFile(id) {
    fs.rmSync(path.join(filesDir, id), { force: true });
    q.dropFile.run(id);
  }

  function removePage(name) {
    for (const file of q.files.all(name)) removeFile(file.id);
    q.drop.run(name);
  }

  function livePage(name) {
    const row = q.page.get(name);
    if (row && row.expires_at !== null && row.expires_at <= now()) {
      removePage(name);
      return undefined;
    }
    return row;
  }

  function sweep() {
    for (const { name } of q.expired.all(now())) removePage(name);
    for (const [key, value] of tokens) if (value.expires <= now()) tokens.delete(key);
    for (const [key, value] of attempts) if (value.resetAt <= now()) attempts.delete(key);
  }

  // Counts a password guess and returns a function that clears the count after success.
  function countAttempt(key) {
    let record = attempts.get(key);
    if (!record || record.resetAt <= now()) record = { count: 0, resetAt: now() + limits.attemptWindow };
    if (record.count >= limits.attempts) {
      throw new HttpError(429, "too_many", "Too many wrong passwords. Wait a few minutes.");
    }
    record.count += 1; // counted before any slow check so parallel guesses cannot slip past
    attempts.set(key, record);
    return () => attempts.delete(key);
  }

  function requireOwner(req) {
    if (!ownerDigest) return;
    const given = req.headers["x-owner-key"];
    const refused = () =>
      new HttpError(403, "owner_required", given ? "Wrong owner key." : "Only the owner can do this. Enter the owner key.");
    if (!given) throw refused();
    const clear = countAttempt(`${clientAddress(req)}|owner key`);
    if (!crypto.timingSafeEqual(digest(given), ownerDigest)) throw refused();
    clear();
  }

  function readToken(value) {
    const token = value ? tokens.get(value) : undefined;
    return token && token.expires > now() ? token : undefined;
  }

  const canView = (row, token) =>
    !row.password_hash || Boolean(token && token.uid === row.uid && token.view === row.password_hash);
  const canEdit = (row, token) =>
    canView(row, token) && (!row.edit_hash || Boolean(token && token.uid === row.uid && token.edit === row.edit_hash));

  function issueToken(row, view, edit) {
    const value = crypto.randomBytes(24).toString("base64url");
    tokens.set(value, { uid: row.uid, view, edit, expires: now() + limits.tokenLife });
    return value;
  }

  function requirePage(name) {
    const row = livePage(name);
    if (!row) throw new HttpError(404, "not_found", "This page does not exist or has expired.");
    return row;
  }
  function requireView(row, token) {
    if (!canView(row, token)) throw new HttpError(401, "password_required", "Enter the page password.");
  }
  function requireEdit(row, token) {
    requireView(row, token);
    if (!canEdit(row, token)) throw new HttpError(403, "edit_locked", "This page is read-only. Unlock editing first.");
  }

  function pageView(row, token) {
    return {
      exists: true,
      name: row.name,
      version: row.version,
      tabs: JSON.parse(row.tabs),
      files: q.files.all(row.name),
      expiry: row.expiry,
      expiresAt: row.expires_at,
      updatedAt: row.updated_at,
      hasPassword: Boolean(row.password_hash),
      editLocked: Boolean(row.edit_hash),
      canEdit: canEdit(row, token),
    };
  }

  function cleanTabs(tabs) {
    if (!Array.isArray(tabs) || tabs.length < 1 || tabs.length > limits.tabs) {
      throw new HttpError(400, "bad_tabs", `A page needs 1 to ${limits.tabs} text tabs.`);
    }
    let total = 0;
    return tabs.map((tab, i) => {
      const title = typeof tab?.title === "string" ? tab.title.trim().slice(0, 40) : "";
      const content = tab?.content;
      if (typeof content !== "string") throw new HttpError(400, "bad_tabs", "Tab content must be text.");
      total += content.length;
      if (content.length > limits.tabChars || total > limits.totalChars) {
        throw new HttpError(413, "text_too_large", `Text is too long (limit ${limits.tabChars} characters per tab).`);
      }
      return { title: title || `Text ${i + 1}`, content };
    });
  }

  function cleanExpiry(key) {
    if (!Object.hasOwn(EXPIRY, key)) throw new HttpError(400, "bad_expiry", "Unknown expiry time.");
    return { expiry: key, expiresAt: EXPIRY[key] === null ? null : now() + EXPIRY[key] };
  }

  function cleanPassword(value) {
    if (typeof value !== "string" || value.length < limits.passwordMin || value.length > 200) {
      throw new HttpError(400, "bad_password", `Passwords need ${limits.passwordMin} to 200 characters.`);
    }
    return value;
  }

  function send(res, status, body) {
    const data = JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(data),
      "Cache-Control": "no-store",
    });
    res.end(data);
  }

  async function readJson(req) {
    if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) {
      throw new HttpError(415, "bad_type", "Send JSON.");
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limits.jsonBytes) throw new HttpError(413, "too_large", "Request is too large.");
      chunks.push(chunk);
    }
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (value && typeof value === "object") return value;
    } catch {
      /* fall through */
    }
    throw new HttpError(400, "bad_json", "Invalid JSON.");
  }

  async function unlock(req, res, name, token) {
    const body = await readJson(req);
    const kind = body.kind === "edit" ? "edit" : "view";
    const row = requirePage(name);
    if (kind === "edit") requireView(row, token);
    const stored = kind === "edit" ? row.edit_hash : row.password_hash;
    if (!stored) throw new HttpError(400, "no_password", "This page has no such password.");

    const clear = countAttempt(`${clientAddress(req)}|${name}`);
    if (!(await checkPassword(String(body.password || ""), stored))) {
      throw new HttpError(401, "wrong_password", "Wrong password.");
    }
    clear();

    const fresh = requirePage(name);
    const same = token && token.uid === fresh.uid ? token : {};
    const value =
      kind === "edit" ? issueToken(fresh, same.view, stored) : issueToken(fresh, stored, same.edit);
    send(res, 200, { token: value });
  }

  async function savePage(req, res, name, token) {
    const body = await readJson(req);
    const tabs = JSON.stringify(cleanTabs(body.tabs));
    const creating = body.version === 0;
    const password = creating && body.password ? cleanPassword(body.password) : null;
    const passwordHash = password ? await hashPassword(password) : null;

    // No awaits below this line: the version check and the write happen together.
    const row = livePage(name);
    if (!row) {
      if (!creating) throw new HttpError(404, "not_found", "This page does not exist or has expired.");
      if (q.pageCount.get().n >= limits.pages) throw new HttpError(507, "full", "This server holds too many pages.");
      const { expiry, expiresAt } = cleanExpiry(body.expiry || "48h");
      const uid = crypto.randomUUID();
      q.insert.run(name, uid, tabs, now(), expiresAt, expiry, passwordHash);
      const created = q.page.get(name);
      const value = passwordHash ? issueToken(created, passwordHash) : undefined;
      return send(res, 201, { ...pageView(created, readToken(value)), token: value });
    }
    requireEdit(row, token);
    if (body.version !== row.version) {
      throw new HttpError(409, "conflict", "Someone else saved this page first.", { page: pageView(row, token) });
    }
    q.saveTabs.run(tabs, now(), name);
    send(res, 200, pageView(q.page.get(name), token));
  }

  async function saveSettings(req, res, name, token) {
    const body = await readJson(req);
    requireEdit(requirePage(name), token);
    // undefined = keep, null = remove, string = set
    const hashOrKeep = async (value) =>
      value === undefined ? undefined : value === null ? null : hashPassword(cleanPassword(value));
    const passwordHash = await hashOrKeep(body.password);
    const editHash = await hashOrKeep(body.editPassword);

    const row = requirePage(name);
    requireEdit(row, token);
    const nextPassword = passwordHash === undefined ? row.password_hash : passwordHash;
    const nextEdit = editHash === undefined ? row.edit_hash : editHash;
    const time =
      body.expiry === undefined ? { expiry: row.expiry, expiresAt: row.expires_at } : cleanExpiry(body.expiry);
    q.saveSettings.run(nextPassword, nextEdit, time.expiry, time.expiresAt, now(), name);

    // Keep the person who changed the settings signed in, including after they add an edit lock.
    const value = issueToken(row, nextPassword, nextEdit);
    send(res, 200, { ...pageView(q.page.get(name), readToken(value)), token: value });
  }

  async function upload(req, res, name, token, url) {
    const noRoom = () => new HttpError(507, "full", "The server's file storage is full.");
    const check = () => {
      const row = requirePage(name);
      requireEdit(row, token);
      if (q.files.all(name).length >= limits.files) {
        throw new HttpError(409, "too_many_files", `A page holds up to ${limits.files} files.`);
      }
      return row;
    };
    const row = check();
    if (q.stored.get().n + (Number(req.headers["content-length"]) || 0) > limits.storageBytes) throw noRoom();
    const cleaned = (url.searchParams.get("filename") || "").replace(/[\u0000-\u001f\u007f/\\]/g, "_").trim();
    const fileName = Array.from(cleaned).slice(0, 180).join(""); // never cuts a character in half
    if (!fileName) throw new HttpError(400, "bad_filename", "The file needs a name.");
    const tooLarge = () =>
      new HttpError(413, "file_too_large", `Files can be up to ${Math.round(limits.fileBytes / 1048576)} MB.`);
    if (Number(req.headers["content-length"]) > limits.fileBytes) throw tooLarge();

    const id = crypto.randomUUID();
    const target = path.join(filesDir, id);
    let size = 0;
    const counter = new Transform({
      transform(chunk, _enc, done) {
        size += chunk.length;
        done(size > limits.fileBytes ? tooLarge() : null, chunk);
      },
    });
    try {
      await pipeline(req, counter, fs.createWriteStream(target));
      if (check().uid !== row.uid) throw new HttpError(409, "conflict", "The page changed during the upload.");
      if (q.stored.get().n + size > limits.storageBytes) throw noRoom();
    } catch (error) {
      fs.rmSync(target, { force: true });
      throw error;
    }
    q.addFile.run(id, name, fileName, size, now());
    q.touch.run(now(), name);
    send(res, 201, pageView(q.page.get(name), token));
  }

  async function download(res, name, id, token) {
    const row = requirePage(name);
    requireView(row, token);
    const file = q.file.get(id, name);
    if (!file) throw new HttpError(404, "not_found", "File not found.");
    const ascii = file.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
    res.writeHead(200, {
      "Content-Type": "application/octet-stream", // never rendered by the browser
      "Content-Length": file.size,
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16))}`,
      "Cache-Control": "no-store",
    });
    await pipeline(fs.createReadStream(path.join(filesDir, id)), res);
  }

  async function api(req, res, url) {
    const parts = url.pathname.split("/").slice(2); // after /api
    if (parts[0] === "info" && parts.length === 1 && req.method === "GET") {
      return send(res, 200, { app: "grabbox", limits: { files: limits.files, fileBytes: limits.fileBytes, tabs: limits.tabs } });
    }
    if (parts[0] !== "pages") throw new HttpError(404, "not_found", "Unknown address.");
    const name = parts[1] || "";
    if (!NAME_RE.test(name)) {
      throw new HttpError(400, "bad_name", "Page names use 3 to 64 letters, numbers, - or _.");
    }
    // A custom header cannot be sent cross-site without permission, which this server never grants.
    if (req.method !== "GET" && req.headers["x-grabbox"] !== "1") {
      throw new HttpError(403, "forbidden", "Request refused.");
    }
    if (req.method !== "GET" && parts[2] !== "unlock") requireOwner(req);
    const isDownload = parts[2] === "files" && parts[3] && req.method === "GET";
    const token = readToken(req.headers["x-token"] || (isDownload ? url.searchParams.get("token") : null));
    const route = `${req.method} ${parts[2] || ""}${parts[3] ? "/:id" : ""}`;
    if (parts.length > 4) throw new HttpError(404, "not_found", "Unknown address.");

    switch (route) {
      case "GET ": {
        const row = livePage(name);
        if (!row) return send(res, 200, { exists: false });
        if (!canView(row, token)) return send(res, 200, { exists: true, needsPassword: true });
        return send(res, 200, pageView(row, token));
      }
      case "PUT ":
        return savePage(req, res, name, token);
      case "DELETE ": {
        requireEdit(requirePage(name), token);
        removePage(name);
        return send(res, 200, { exists: false });
      }
      case "POST owner": // lets the app check the key before a large upload
        return send(res, 200, { ok: true });
      case "POST unlock":
        return unlock(req, res, name, token);
      case "POST settings":
        return saveSettings(req, res, name, token);
      case "POST files":
        return upload(req, res, name, token, url);
      case "GET files/:id":
        return download(res, name, parts[3], token);
      case "DELETE files/:id": {
        requireEdit(requirePage(name), token);
        if (!q.file.get(parts[3], name)) throw new HttpError(404, "not_found", "File not found.");
        removeFile(parts[3]);
        q.touch.run(now(), name);
        return send(res, 200, pageView(q.page.get(name), token));
      }
      default:
        throw new HttpError(404, "not_found", "Unknown address.");
    }
  }

  function staticFile(req, res, url) {
    if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "method", "Not allowed.");
    const wanted = url.pathname === "/" ? "/index.html" : url.pathname;
    const file = /^\/(?:js\/)?[a-z0-9-]+\.(?:html|css|js|svg)$/.test(wanted) ? path.join(publicDir, wanted) : null;
    if (!file || !fs.existsSync(file)) {
      const name = url.pathname.slice(1).toLowerCase();
      if (NAME_RE.test(name)) {
        res.writeHead(302, { Location: `/#/p/${name}` });
        return res.end();
      }
      throw new HttpError(404, "not_found", "Not found.");
    }
    const data = fs.readFileSync(file);
    res.writeHead(200, {
      "Content-Type": TYPES[path.extname(file)],
      "Content-Length": data.length,
      "Content-Security-Policy": wanted === "/sandbox.html" ? SANDBOX_CSP : APP_CSP,
      "Cache-Control": "no-cache",
    });
    res.end(req.method === "HEAD" ? undefined : data);
  }

  function hostAllowed(host) {
    if (!host) return false;
    const name = host.replace(/:\d+$/, "").toLowerCase();
    // IP addresses and localhost cannot be used for DNS rebinding; other names must be listed.
    return name === "localhost" || net.isIP(name.replace(/^\[|\]$/g, "")) > 0 || allowedHosts.includes(name);
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    try {
      if (!hostAllowed(req.headers.host)) throw new HttpError(403, "bad_host", "Unknown host name.");
      const url = new URL(req.url, "http://localhost");
      if (url.pathname.startsWith("/api/")) await api(req, res, url);
      else staticFile(req, res, url);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      const known = error instanceof HttpError;
      if (!known) console.error(error);
      if (!req.complete) res.setHeader("Connection", "close");
      send(res, known ? error.status : 500, {
        error: known ? error.code : "server_error",
        message: known ? error.message : "Something went wrong on the server.",
        ...(known ? error.extra : {}),
      });
      req.resume();
    }
  });
  server.requestTimeout = 30 * 60 * 1000; // large uploads on slow Wi-Fi

  sweep();
  const timer = setInterval(sweep, 60_000);
  timer.unref();

  return {
    server,
    sweep,
    close() {
      clearInterval(timer);
      return new Promise((resolve) => {
        server.close(() => {
          db.close();
          resolve();
        });
        server.closeAllConnections();
      });
    },
  };
}

module.exports = { createServer, NAME_RE };

if (require.main === module) {
  const port = Number(process.env.PORT) || 4321;
  const host = process.env.HOST || (process.argv.includes("--lan") ? "0.0.0.0" : "127.0.0.1");
  const storageMb = Number(process.env.MAX_STORAGE_MB);
  const { server } = createServer({
    dataDir: process.env.DATA_DIR,
    allowedHosts: (process.env.ALLOWED_HOSTS || "").split(",").map((s) => s.trim()).filter(Boolean),
    ownerKey: process.env.OWNER_KEY,
    trustProxy: process.env.TRUST_PROXY === "1",
    limits: storageMb > 0 ? { storageBytes: storageMb * 1024 * 1024 } : {},
  });
  server.on("error", (error) => {
    console.error(
      error.code === "EADDRINUSE"
        ? `Port ${port} is already in use. GrabBox may already be running: http://localhost:${port}`
        : error.message,
    );
    process.exit(1);
  });
  server.listen(port, host, () => {
    console.log(`GrabBox is running: http://localhost:${port}`);
    if (host === "0.0.0.0") {
      for (const list of Object.values(os.networkInterfaces())) {
        for (const item of list || []) {
          if (item.family === "IPv4" && !item.internal) console.log(`Other devices on your Wi-Fi: http://${item.address}:${port}`);
        }
      }
    }
    console.log("Keep this window open. Press Ctrl+C to stop.");
    if (process.argv.includes("--open") && process.platform === "win32") {
      require("node:child_process").spawn("cmd", ["/c", "start", "", `http://localhost:${port}`], { stdio: "ignore" });
    }
  });
}
