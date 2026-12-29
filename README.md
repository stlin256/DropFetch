<p align="center">
  <img src="docs/assets/logo.svg" width="88" height="88" alt="DropFetch icon">
</p>

<h1 align="center">DropFetch</h1>

<p align="center">
  <strong>Drop files in. Let your agent fetch them.</strong><br>
  A private, passkey-protected file inbox for AI agents.
</p>

<p align="center">
  <a href="https://github.com/stlin256/DropFetch/actions/workflows/test.yml"><img src="https://github.com/stlin256/DropFetch/actions/workflows/test.yml/badge.svg?branch=main" alt="Tests"></a>
  <img src="https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24+">
  <img src="https://img.shields.io/badge/Passkey-WebAuthn-4D6BFE?style=flat-square" alt="Passkey / WebAuthn">
  <img src="https://img.shields.io/badge/Self--hosted-2EA44F?style=flat-square" alt="Self-hosted">
  <img src="https://img.shields.io/badge/License-MIT-yellow?style=flat-square" alt="MIT License">
</p>

<p align="center">
  <a href="#highlights">Highlights</a> ·
  <a href="#screens">Screens</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#security-model">Security</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

---

<p align="center">
  <img src="docs/screenshots/file-manager.png" width="100%" alt="DropFetch file manager showing nested folders, files, share actions and a recycle bin">
</p>

**DropFetch** is a self-hosted, single-owner file portal for the moments when a person needs to hand files to an AI agent. It gives the human side a normal file manager; it gives the agent side a flat directory and an `INDEX.json` that any local tool can read.

It is not an agent runtime. It is the handoff layer between a browser and a filesystem: passkey-protected access, resumable uploads, a small folder tree, recoverable deletes, and share links with real limits.

## Highlights

- **Passkey access.** Sign in through Pocket ID with a passkey and OIDC. There is no local password store, and only an explicit list of subjects can enter. Sessions are server-side and issued as secure host cookies.
- **Uploads that survive.** Files are sent in chunks, retried, and can be resumed after a refresh or network drop by selecting the same file. Incomplete uploads are cleaned up after 24 hours.
- **Folders without moving files.** Multi-level folders, rename and move actions live in SQLite. Physical files stay flat under `files/`, while `INDEX.json` carries `folderId` and `folderPath` for agents.
- **A real recycle bin.** Deleting a folder moves the whole subtree as one group. Restoring preserves the relative tree and renames conflicts automatically; permanent deletion and emptying are explicit.
- **Share links with guardrails.** Share a file or a folder with an optional extraction password (4–128 code points), expiry from 1 hour to 90 days, a per-share download limit, and a per-share speed limit. The plaintext link is shown once and can be revoked at any time.
- **A small, boring stack.** Node.js 24, built-in `node:sqlite`, vanilla JavaScript and CSS, and one runtime dependency (`openid-client`). No frontend build step, no external service besides your OIDC provider.
- **Built for an agent, not a cloud.** The agent receives read-only filesystem access. There is no agent SDK, no upload connector, and no third-party analytics.

## Screens

Demo data is used in all screenshots.

<p align="center">
  <img src="docs/screenshots/share-dialog.png" width="49%" alt="Creating a folder share with a password, expiry, rate limit and download cap">
  <img src="docs/screenshots/share-management.png" width="49%" alt="Share management listing a password-protected folder share">
</p>
<p align="center">
  <img src="docs/screenshots/trash.png" width="72%" alt="Recycle bin with a trashed image and its original path">
</p>
<p align="center">
  <img src="docs/screenshots/mobile.png" width="270" alt="DropFetch mobile layout">
</p>

## How it works

DropFetch keeps the two sides of the exchange deliberately separate:

1. **Browser side.** The web UI authenticates through Pocket ID, then talks only to DropFetch. Uploads are resumable, chunks never exceed 8 MiB by default, and downloads are always attachments.
2. **Agent side.** Your agent runs as its own Unix user and reads `files/` and `INDEX.json` with read-only access. It does not need an API client or a network connection to DropFetch.
3. **Metadata.** SQLite stores sessions, upload state, virtual folders, shares, download counters, and trash state. `INDEX.json` is rebuilt after file or folder changes so an agent can discover the current layout.

```text
/srv/dropfetch/
  files/       final files, flat on disk; readable by the agent
  .incoming/   partial uploads (service account only)
  .trash/      recycle bin (service account only)
  INDEX.json   machine-readable folder and file manifest
  README.txt   safety note for whoever reads the directory
```

The browser never chooses a filesystem path. Uploaded names are sanitized, final filenames are generated by the server, and nothing is rendered or executed by DropFetch. A folder is metadata; moving or renaming a folder does not move files on disk.

## Quick start

Requirements:

- Node.js 24 or newer.
- Pocket ID (or another OIDC provider) reachable over HTTPS. The tested login flow uses a Pocket ID passkey, PKCE, and the OIDC authorization-code flow.
- A TLS reverse proxy in front of DropFetch. [`deploy/Caddyfile.snippet`](deploy/Caddyfile.snippet) contains a minimal Caddy example.
- A host user and directory for the inbox. For a quick local trial, any writable directory works; production should use the dedicated system user from the service example.

### 1. Install

```sh
git clone https://github.com/stlin256/DropFetch.git
cd DropFetch
npm ci --ignore-scripts
```

### 2. Configure

```sh
cp deploy/dropfetch.env.example .env
$EDITOR .env
```

For a local trial, point `DATA_DIR` and `INBOX_DIR` at writable directories. The service example uses `/var/lib/dropfetch` and `/srv/dropfetch`.

At minimum, set:

```dotenv
PUBLIC_URL=https://inbox.example.com
OIDC_ISSUER=https://auth.example.com
OIDC_CLIENT_ID=...
OIDC_CLIENT_SECRET=...
ALLOWED_SUBJECTS=...
```

`PUBLIC_URL` must match the HTTPS origin users type into their browser. It is also the base for the OIDC callback. `ALLOWED_SUBJECTS` is a comma-separated list of OIDC subject identifiers; everyone on that list shares the same single-owner inbox.

Create an OIDC client in Pocket ID with:

- Redirect URI: `https://inbox.example.com/auth/callback`
- Authorization code flow with PKCE enabled
- The callback host matching `PUBLIC_URL`

### 3. Put it behind HTTPS

The app listens on `127.0.0.1:4193` by default. Reverse-proxy that address at `$PUBLIC_URL`. With Caddy, the example is:

```caddyfile
inbox.example.com {
    reverse_proxy 127.0.0.1:4193
}
```

### 4. Start

```sh
npm start
```

The `start` script loads `.env` if it exists. Open `$PUBLIC_URL`, sign in with a passkey, and upload a file. `INDEX.json` and the files are now available under the `INBOX_DIR` you configured.

### Run as a service

The repository includes a hardened systemd unit at [`deploy/dropfetch.service`](deploy/dropfetch.service). It expects the application at `/opt/dropfetch`, the service user `dropfetch`, and the environment file `/etc/dropfetch/dropfetch.env`.

```sh
sudo useradd --system --user-group --home-dir /var/lib/dropfetch --shell /usr/sbin/nologin dropfetch
sudo install -d -m 0755 /opt/dropfetch
sudo cp -a --no-preserve=ownership src public package.json package-lock.json README.md /opt/dropfetch/
sudo chown -R root:root /opt/dropfetch
sudo npm ci --omit=dev --ignore-scripts --prefix /opt/dropfetch
sudo install -d -o dropfetch -g dropfetch -m 0750 /srv/dropfetch
sudo install -d -m 0755 /etc/dropfetch
sudo install -m 0600 deploy/dropfetch.env.example /etc/dropfetch/dropfetch.env
sudo $EDITOR /etc/dropfetch/dropfetch.env
sudo install -m 0644 deploy/dropfetch.service /etc/systemd/system/dropfetch.service
sudo systemctl daemon-reload
sudo systemctl enable --now dropfetch.service
```

Adjust `ExecStart` if Node is not installed at `/usr/bin/node`. The unit creates `/var/lib/dropfetch` as a private state directory and allows writes to `/srv/dropfetch`; data directories should match `DATA_DIR` and `INBOX_DIR` in the environment file.

### Give the agent read-only access

The simplest setup is a dedicated agent user in the `dropfetch` group:

```sh
sudo usermod -aG dropfetch <agent-user>
```

Files and `INDEX.json` are created group-readable (`0640`), while `files/` allows group traversal. `.incoming/` and `.trash/` remain service-only. The agent user must start a new login session for the new group to take effect. If your agent cannot be added to the service group, use an equivalent read-only ACL on `/srv/dropfetch`, `files/`, `INDEX.json`, and `README.txt`; do not grant access to `.incoming/` or `.trash/`.

## Configuration

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `PUBLIC_URL` | yes | — | Exact HTTPS origin of the public UI and OIDC callback |
| `OIDC_ISSUER` | yes | — | Issuer URL of the OIDC provider (tested with Pocket ID) |
| `OIDC_CLIENT_ID` | yes | — | OIDC client ID |
| `OIDC_CLIENT_SECRET` | yes | — | OIDC client secret |
| `ALLOWED_SUBJECTS` | yes | — | Comma-separated allowed OIDC subjects |
| `LISTEN_HOST` | no | `127.0.0.1` | Loopback or private IPv4 address to listen on |
| `LISTEN_PORT` | no | `4193` | Application port |
| `TRUSTED_PROXY_IP` | conditional | — | Reverse proxy's private IPv4; required when `LISTEN_HOST` is not loopback |
| `DATA_DIR` | yes | — | Directory for `inbox.sqlite` |
| `INBOX_DIR` | yes | — | Directory for `files/`, `.incoming/`, `.trash/`, and `INDEX.json` |
| `MAX_FILE_MIB` | no | `4096` | Maximum size of one file |
| `MAX_TOTAL_GIB` | no | `30` | Total live plus trashed storage budget |
| `CHUNK_MIB` | no | `8` | Upload chunk size |
| `MAX_FILE_COUNT` | no | `5000` | Live plus trashed file count limit |
| `SESSION_MAX_DAYS` | no | `30` | Session lifetime |
| `SESSION_IDLE_DAYS` | no | `14` | Session idle timeout |
| `PARTIAL_TTL_HOURS` | no | `24` | Time before abandoned partial uploads are removed |

Further limits are visible in [`src/config.mjs`](src/config.mjs). Do not commit `.env` or the production environment file.

## Security model

- **Authentication** is delegated entirely to the OIDC provider. DropFetch verifies ID tokens and the subject allowlist, keeps sessions server-side, and uses the `__Host-` cookie prefix with `Secure`, `HttpOnly`, and `SameSite=Lax`.
- **Requests** must match the configured `PUBLIC_URL` host. State-changing API requests require the configured `Origin`. Security headers include a strict CSP, `X-Frame-Options: DENY`, `nosniff`, and `Cache-Control: no-store`.
- **Share links** use random tokens stored only as hashes. Password-protected shares use scrypt hashes, a CSRF-protected unlock form, a short-lived grant cookie, a failed-attempt limiter, and a per-share request throttle. Download count and rate limits apply to the share as a whole.
- **Folder shares are live.** A file moved into a shared folder after the share was created becomes reachable through that link. Target folders and the shared folder subtree are re-checked on every request.
- **Files are untrusted data.** DropFetch never executes, parses, or renders uploaded content. Downloads are `application/octet-stream` attachments. There is no virus scanning or CDR.
- **Single-owner boundary.** All allowed subjects share the same inbox; there is no per-subject tenant isolation. Run one instance per trust boundary.
- **At rest.** Files are protected by host filesystem permissions, not application-level encryption. Use disk encryption and backups if your threat model requires them.
- **Not a network perimeter.** Run it behind HTTPS, restrict who can reach the origin, and keep the OIDC secret and environment file out of version control.

For responsible disclosure, see [SECURITY.md](SECURITY.md).

## Operations

- **Sessions:** list, revoke one, or revoke all with `src/admin.mjs`:

  ```sh
  node --env-file=/etc/dropfetch/dropfetch.env /opt/dropfetch/src/admin.mjs list
  node --env-file=/etc/dropfetch/dropfetch.env /opt/dropfetch/src/admin.mjs revoke <session-id>
  node --env-file=/etc/dropfetch/dropfetch.env /opt/dropfetch/src/admin.mjs revoke-all
  ```

- **Backups:** include `INBOX_DIR/files/`, `INBOX_DIR/INDEX.json`, and `DATA_DIR/inbox.sqlite` in your backup plan. For a consistent SQLite copy, stop the service or use `sqlite3 ... ".backup ..."`. The generated `INDEX.json` can be rebuilt from the database.
- **Cleanup:** the recycle bin and expired share records are not automatically purged. Empty the trash or revoke shares when they are no longer needed. Trash still counts toward the storage and file-count limits.

## Development

```sh
npm ci --ignore-scripts
npm test
```

The suite uses Node's built-in test runner and covers authentication boundaries, host and origin checks, CSRF, quota and size limits, resumable uploads, virtual folders, recycle bin grouping, share scope and revocation, optional passwords, download caps, and rate/password throttling.

```text
src/       Node server, auth, storage, and business logic
public/    Browser UI (vanilla JavaScript/CSS)
test/      Node test suite
deploy/    systemd unit, environment example, and Caddy snippet
docs/      Logo and README screenshots
```

The interface is currently in Simplified Chinese. The server API and documentation are not tied to any particular agent runtime.

## License

MIT. See [LICENSE](LICENSE).

Built with [Node.js](https://nodejs.org) and [openid-client](https://github.com/panva/openid-client). Passkey login is provided by [Pocket ID](https://github.com/stonith404/pocket-id).
