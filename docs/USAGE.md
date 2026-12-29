# Setup, usage and operations

English | [简体中文](USAGE.zh-CN.md)

This guide covers installing, configuring, running, and maintaining DropFetch. For the product overview, see the [README](../README.md). For the container-specific guide, see [DOCKER.md](DOCKER.md). For security issues and responsible disclosure, see [SECURITY.md](../SECURITY.md).

## Contents

- [Requirements](#requirements)
- [Install](#install)
- [Configure](#configure)
- [Put it behind HTTPS](#put-it-behind-https)
- [Start](#start)
- [Run as a service](#run-as-a-service)
- [Run with Docker (Linux)](#run-with-docker-linux)
- [Give the agent read-only access](#give-the-agent-read-only-access)
- [Configuration reference](#configuration-reference)
- [Agent manifest](#agent-manifest)
- [Security model](#security-model)
- [Operations](#operations)
- [Development](#development)
- [License](#license)

## Requirements

- Node.js 24 or newer for a native install.
- An OIDC provider reachable over HTTPS. The tested login flow uses a Pocket ID passkey, PKCE, and the OIDC authorization-code flow; other confidential OIDC providers are untested.
- A TLS reverse proxy in front of DropFetch. [`deploy/Caddyfile.snippet`](../deploy/Caddyfile.snippet) contains a minimal Caddy example.
- A host user and directory for the inbox. For a quick local trial, any writable directory works; production should use the dedicated system user from the service example.
- For the container path, a Linux host with Docker Engine and Docker Compose v2. Node.js is not required on the host, and the TLS reverse proxy must run on that same host. See [Run with Docker (Linux)](#run-with-docker-linux).

## Install

```sh
git clone https://github.com/stlin256/DropFetch.git
cd DropFetch
npm ci --ignore-scripts
```

## Configure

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

`OIDC_ISSUER` may be an HTTPS URL with a path, such as `https://auth.example.com/realms/main` for a provider that issues realm-scoped URLs. Credentials, a query string, or a fragment are rejected. The value must exactly match the provider's issuer identifier, including a trailing slash when the provider publishes one. `PUBLIC_URL` must remain an exact HTTPS origin. The tested login flow is Pocket ID with a passkey; use other confidential OIDC providers only when their authorization-code flow and client settings are compatible.

Create an OIDC client in Pocket ID (the tested provider) with:

- Redirect URI: `https://inbox.example.com/auth/callback`
- Authorization code flow with PKCE enabled
- The callback host matching `PUBLIC_URL`

## Put it behind HTTPS

The app listens on `127.0.0.1:4193` by default. Reverse-proxy that address at `$PUBLIC_URL`. With Caddy, the example is:

```caddyfile
inbox.example.com {
    reverse_proxy 127.0.0.1:4193
}
```

## Start

```sh
npm start
```

The `start` script loads `.env` if it exists. Open `$PUBLIC_URL`, sign in with a passkey, and upload a file. `INDEX.json` and the files are now available under the `INBOX_DIR` you configured.

## Run as a service

The repository includes a hardened systemd unit at [`deploy/dropfetch.service`](../deploy/dropfetch.service). It expects the application at `/opt/dropfetch`, the service user `dropfetch`, and the environment file `/etc/dropfetch/dropfetch.env`.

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

## Run with Docker (Linux)

A container recipe is included for Linux hosts. It builds the image locally (no prebuilt image is published), runs with host networking, and relies on a Caddy or Nginx process on the same host to proxy to `127.0.0.1:4193`. The host needs Docker Engine, Docker Compose v2, and that TLS reverse proxy, but not Node.js.

Use either Docker or the systemd unit, not both: both bind `127.0.0.1:4193`. The full setup, host UID/GID mapping, backup, upgrade, and limitations are in [DOCKER.md](DOCKER.md).

## Give the agent read-only access

The simplest setup is a dedicated agent user in the `dropfetch` group:

```sh
sudo usermod -aG dropfetch <agent-user>
```

Files and `INDEX.json` are created group-readable (`0640`), while `files/` allows group traversal. `.incoming/` and `.trash/` remain service-only. The agent user must start a new login session for the new group to take effect. If your agent cannot be added to the service group, use an equivalent read-only ACL on `/srv/dropfetch`, `files/`, `INDEX.json`, and `README.txt`; do not grant access to `.incoming/` or `.trash/`.

## Configuration reference

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `PUBLIC_URL` | yes | — | Exact HTTPS origin of the public UI and OIDC callback |
| `OIDC_ISSUER` | yes | — | Issuer URL of the OIDC provider; may include a path, but no credentials, query, or fragment (tested with Pocket ID) |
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

Further limits are visible in [`src/config.mjs`](../src/config.mjs). Do not commit `.env` or the production environment file.

## Agent manifest

`INDEX.json` is the agent-facing view of the inbox. It is rebuilt after file and folder changes, and two top-level fields help clients detect what they are reading:

- `schemaVersion` — the manifest structure version. It is currently `1`.
- `revision` — an integer that increases every time the manifest is rebuilt.

Every entry in `files[]` keeps the absolute `path` and `sha256`, and also includes `relPath`, the file's path relative to `INBOX_DIR` (for example `files/<generated-name>`). Agents still read `files/` and `INDEX.json` through read-only filesystem access; the manifest does not add a remote or write API.

## Security model

- **Authentication** is delegated entirely to the OIDC provider. DropFetch verifies ID tokens and the subject allowlist, keeps sessions server-side, and uses the `__Host-` cookie prefix with `Secure`, `HttpOnly`, and `SameSite=Lax`.
- **Requests** must match the configured `PUBLIC_URL` host. State-changing API requests require the configured `Origin`. Security headers include a strict CSP, `X-Frame-Options: DENY`, `nosniff`, and `Cache-Control: no-store`.
- **Share links** use random tokens stored only as hashes. Password-protected shares use scrypt hashes, a CSRF-protected unlock form, a short-lived grant cookie, a per-share request throttle, and a failed-attempt limiter that reserves each attempt before the asynchronous verification. A lock expiry admits one probe, and a success clears the count. Download count and rate limits apply to the share as a whole; the download cap is a usage guardrail, not an access control.
- **Folder shares are live.** A file moved into a shared folder after the share was created becomes reachable through that link. Target folders and the shared folder subtree are re-checked on every request.
- **Files are untrusted data.** DropFetch never executes, parses, or renders uploaded content. Downloads are `application/octet-stream` attachments. There is no virus scanning or CDR.
- **Single-owner boundary.** All allowed subjects share the same inbox; there is no per-subject tenant isolation. Run one instance per trust boundary.
- **At rest.** Files are protected by host filesystem permissions, not application-level encryption. Use disk encryption and backups if your threat model requires them.
- **Not a network perimeter.** Run it behind HTTPS, restrict who can reach the origin, and keep the OIDC secret and environment file out of version control.

For responsible disclosure, see [SECURITY.md](../SECURITY.md).

## Operations

- **Startup reconciliation:** On startup, DropFetch compares SQLite with the directory tree. It removes orphaned partial files from `.incoming/`, drops pending upload records whose part files are gone, and moves completed files that were left in the wrong live/trash location back to the location recorded in SQLite. When it removes, moves, or finds a missing file, it logs a `startup_reconciled` JSON event with counts; missing completed files are counted there and are not recreated. This is a targeted check, not a general repair tool.
- **Download ranges:** Owned-file and share downloads support HTTP Range and send `Accept-Ranges: bytes`. A share GET without a valid resume grant is counted under the normal rules and receives a short-lived signed resume cookie for that file; later byte-range requests that present the grant do not consume another credit. A new full download, or a range request without the grant, counts again.
- **SQLite durability:** DropFetch runs SQLite in WAL journal mode with `synchronous=FULL`.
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

The suite uses Node's built-in test runner (currently 33 tests) and covers authentication boundaries, host and origin checks, CSRF, quota and size limits, resumable uploads and resume identity, virtual folders, recycle bin grouping, share scope and revocation, optional passwords, download caps, byte ranges, share-attempt concurrency, startup reconciliation, OIDC issuer paths, manifest versioning, and rate/password throttling.

```text
src/          Node server, auth, storage, and business logic
public/       Browser UI (vanilla JavaScript/CSS)
test/         Node test suite
deploy/       systemd unit, environment example, and Caddy snippet
docs/         Logo, README screenshots, usage guide, and Docker guides
Dockerfile    Container image for the Linux host-network recipe
compose.yaml  Docker Compose setup for that recipe
CHANGELOG.md  Release notes
```

The interface is currently in Simplified Chinese. The server API and documentation are not tied to any particular agent runtime.

## License

MIT. See [LICENSE](../LICENSE).
