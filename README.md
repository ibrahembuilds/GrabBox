# GrabBox

Shared pages, an HTML studio and an encrypted key vault. No account, no ads, no tracking, no dependencies.

## Run it
You need [Node.js](https://nodejs.org) 24 or newer.

- **Windows:** double-click `start.bat`.
- **Any system:** `node server.js`, then open http://localhost:4321.

To open shared pages from a phone on the same Wi-Fi, use `start-wifi.bat` (or `node server.js --lan`) and type the address it prints. Use it only on a network you trust: the connection is not encrypted, and the vault works only on the computer running GrabBox.

The studio and vault save inside the browser, separately for each address, so always open GrabBox the same way.

## HTML Studio
1. Type a project name.
2. Write HTML, CSS and JavaScript. The preview updates as you type.
3. **Save** (Ctrl+S). Open it again from **Open saved**.
4. **Copy this tab**, **Copy full page** or **Download .html**.

The preview is sandboxed: your code cannot read saved projects, keys or pages.

## Key Vault
1. Make a passphrase of at least 8 characters. **If you forget it, nobody can recover your keys.**
2. **New app**, then **Add key** or **Add snippet**.
3. **Copy** any time, or **Copy all as .env**.

The vault locks after 15 minutes without activity. Use **Download backup** now and then: clearing browser data deletes the vault.

To use keys in the studio, unlock the vault, choose **Keys from …** in the studio, and write `window.APP.API_KEY` in your code. Keys are not saved into the project or the copied page. Only do this with code you trust, because that code can send them anywhere.

## Shared pages
Type a name on the first screen. Add text tabs and files (5 files, 100 MB each), then **Save**.

| Option | What it does |
|---|---|
| Delete after | The page and its files remove themselves. Default 48 hours. |
| Set password | Nothing is sent until the password is correct. |
| Edit lock | Others can read, copy and download, but not change. |

A page without a password can be opened by anyone who knows or guesses its name. Do not put keys in shared pages; use the vault. Page text and files are stored on the server without encryption.

## Security design
- Passwords are checked on the server and stored as scrypt hashes, with limits on repeated guesses.
- A stale save is refused instead of silently replacing someone else's text.
- Uploaded files are always downloaded, never shown as web pages.
- The vault uses AES-256-GCM with a PBKDF2-SHA256 key (600,000 rounds).
- The app makes no requests to other sites.

## Public hosting
See [deploy/DEPLOY.md](deploy/DEPLOY.md).

| Variable | Meaning |
|---|---|
| `OWNER_KEY` | If set, visitors can read and copy; every change needs this key |
| `ALLOWED_HOSTS` | Domain names the server answers to |
| `TRUST_PROXY=1` | Use only behind your own web server |
| `MAX_STORAGE_MB` | Limit for all uploaded files (default 2048) |
| `PORT`, `HOST`, `DATA_DIR` | Where it listens and stores data |

## Tests
```bash
node --test
```

Server: `server.js`. App: `public/`. Design notes: `DESIGN.md`.
