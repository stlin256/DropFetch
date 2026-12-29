# Changelog

All notable changes to DropFetch are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses
[Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-29

### Added

- Resumable downloads through HTTP Range for owned files and share downloads.
  Both advertise `Accept-Ranges: bytes`; satisfiable ranges return `206` with
  `Content-Range`, and unsatisfiable ranges return `416`. For a share, a GET
  without a valid resume grant is counted under the normal rules and receives
  a signed, short-lived resume cookie for that file; later byte-range requests
  that present the grant do not consume another credit. The signing key is
  stored in SQLite so resumed transfers survive a server restart. Download caps
  remain usage guardrails rather than access control.
- Docker packaging for Linux hosts: a `Dockerfile`, a `compose.yaml` using host
  networking, a container CI workflow that builds and smoke-tests but never
  publishes, and English/Chinese Docker documentation. No prebuilt image is
  published to GHCR or any other registry.
- Versioned `INDEX.json`: `schemaVersion: 1` and a `revision` that increments on
  every rebuild, plus `relPath` for each file (relative to `INBOX_DIR`). The
  existing absolute `path` and `sha256` fields are preserved.
- Startup filesystem/SQLite reconciliation: orphaned partial files are removed,
  pending upload records whose parts are missing are deleted, and completed
  files left in the wrong live/trash location are moved to the location recorded
  in SQLite. Missing completed files are counted in the `startup_reconciled` log
  event and are not recreated. This is a targeted check, not a general repair
  for every crash scenario.
- Upload source identity for resume. `POST /api/uploads` accepts optional
  `sourceMtime` and first-chunk `prefixSha256`; the server stores and returns
  them together with the hashed prefix length. Before resuming, the web UI
  compares the modification time and
  first-chunk SHA-256 and refuses a changed file, prompting the user to cancel
  the old record and upload again. When the browser cannot compute the digest,
  only the modification-time check is used; ordinary uploads are unaffected.
- `OIDC_ISSUER` may now be an HTTPS URL with a path (for example a realm path).
  Credentials, query strings, and fragments remain rejected, and `PUBLIC_URL`
  remains an exact HTTPS origin. The tested login flow remains Pocket ID with a
  passkey.

### Changed

- SQLite now runs with `synchronous=FULL` on top of the existing WAL journal
  mode.
- The share-creation confirmation now says when a link can be opened directly
  (when no password is set) instead of always referring to a password.
- Login and session messages are generalized from “Passkey 登录” to “登录”. The
  sign-in button remains “使用 Passkey 登录”, and the README hero and badges
  still emphasize passkeys. The interface remains Simplified Chinese only.

### Fixed

- The web UI no longer accepts a resume when the source file's modification
  time or first-chunk SHA-256 no longer matches the recorded upload; it reports
  the mismatch and asks for a fresh upload.
- Concurrent share-password unlock attempts can no longer exceed the
  failed-attempt limit.
- Unexpected errors during startup reconciliation are logged as
  `startup_reconcile_failed` instead of preventing the service from starting.

### Security

- Share-password unlocks reserve an attempt slot atomically before the
  asynchronous scrypt verification, closing a concurrent bypass of the failure
  limit. The attempt is counted only after the form and CSRF check are
  validated, so slow request bodies cannot occupy unlock slots. After a lock
  expires, one probe is admitted; a successful unlock clears the count. The
  existing minimum of four characters is unchanged.

### Testing

- Added coverage for byte-range downloads, concurrent share-attempt limiting,
  startup reconciliation, upload resume identity fields, OIDC issuer paths, and
  manifest versioning. `npm test` reports 33 passing tests.

## [0.1.0] - 2026-12-29

Initial release: a self-hosted, single-owner file inbox for AI agents, with
passkey (Pocket ID) authentication, resumable chunked uploads, virtual folders,
a recoverable recycle bin, share links with optional passwords, expiry,
download limits and speed limits, SQLite metadata, and a read-only `INDEX.json`
for agents.
