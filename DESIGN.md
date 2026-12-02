# GrabBox design

GrabBox is a no-account workspace with three parts. It uses its own name, code and look.

| Part | What it does | Where data lives |
|---|---|---|
| Pages | Type a name, get a page with text tabs and files. Expiry, password, edit lock. | `data/` folder on the computer running the server |
| HTML Studio | HTML, CSS and JS editors with a sandboxed live preview and console. | This browser (localStorage) |
| Key Vault | Apps by name, each holding keys and snippets. One-click copy. | This browser, encrypted with your passphrase |

## Rules
- No outside requests from the app itself: no ads, analytics, web fonts or CDNs.
- No dependencies and no build step. Node 24 or newer runs the server; Studio and Vault also work without it.
- Passwords are checked on the server and stored as scrypt hashes. A protected page sends nothing until unlocked.
- The preview runs in a sandboxed frame with its own origin. It cannot read the vault, saved projects or page data.
- The preview can use vault keys only after you turn it on. Keys are never written into the project or copied HTML.
- The vault uses AES-256-GCM with a PBKDF2-SHA256 key (600,000 rounds). A forgotten passphrase cannot be recovered.

## Look
Light and airy, purple accent (#6b2c91), dark colours when the system asks for them.
