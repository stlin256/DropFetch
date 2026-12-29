<p align="center">
  <img src="docs/assets/logo.svg" width="88" height="88" alt="DropFetch icon">
</p>

<h1 align="center">DropFetch</h1>

<p align="center">
  <strong>Drop files in. Let your agent fetch them.</strong><br>
  A private, passkey-protected file inbox for AI agents.
</p>

<p align="center">
  <a href="https://github.com/stlin256/DropFetch/actions/workflows/test.yml"><img src="https://img.shields.io/github/actions/workflow/status/stlin256/DropFetch/test.yml?branch=main&style=flat-square&label=tests" alt="Tests"></a>
  <img src="https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24+">
  <img src="https://img.shields.io/badge/Passkey-WebAuthn-4D6BFE?style=flat-square" alt="Passkey / WebAuthn">
  <a href="docs/DOCKER.md"><img src="https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose"></a>
  <img src="https://img.shields.io/badge/Self--hosted-2EA44F?style=flat-square" alt="Self-hosted">
  <img src="https://img.shields.io/badge/License-MIT-yellow?style=flat-square" alt="MIT License">
</p>

<p align="center">
  <strong>English</strong> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="docs/USAGE.md">Setup &amp; operations</a>
</p>

---

<p align="center">
  <img src="docs/assets/hero.png" width="100%" alt="DropFetch file inbox in a browser window, showing folders, files and sharing controls">
</p>

**DropFetch** is the shortest path between a file on your computer and the AI agent that needs it. You get a calm, passkey-protected file manager. Your agent gets a flat directory and a versioned `INDEX.json`, readable with ordinary filesystem permissions. No cloud drive, no agent SDK, no integration to build.

<p align="center">
  <em>Not an agent runtime. Not a cloud drive. Just the handoff.</em>
</p>

## Why DropFetch

The hard part of handing a file to an agent is rarely the agent. It is getting the file somewhere the agent can see it, without turning the job into a cloud-sync project or a custom API. DropFetch is that handoff.

- **Passkey at the door.** Sign in with a passkey through OIDC; Pocket ID is the reference setup. Only an explicit subject allowlist can enter, sessions live on the server, and there is no local password store.
- **Transfers that survive.** Chunked uploads keep going after a refresh or a network drop, with a source-identity check before resuming. Large downloads resume too, for your files and for share links.
- **A file manager that behaves like one.** Multi-level folders, rename and move, a recycle bin that restores folders as a group, and explicit permanent deletion.
- **Sharing with boundaries.** Add an optional extraction password, an expiry between one hour and 90 days, a download cap and a speed limit. The plaintext link is shown once and can be revoked.
- **Agent-ready by construction.** A flat `files/` directory and a versioned `INDEX.json` with checksums and folder metadata. Your agent needs read access and nothing else: no SDK, no API client, no telemetry.
- **Small enough to own.** Node.js 24, built-in SQLite, vanilla JavaScript/CSS, and one runtime dependency. No frontend build step and no second service, with both a hardened systemd unit and a Docker recipe.

## Screens

The interface stays out of the way. These views are from the demo inbox; the UI is currently in Simplified Chinese.

<p align="center">
  <img src="docs/assets/screens.png" width="100%" alt="DropFetch share dialog, share management and recycle bin">
</p>
<p align="center">
  <sub>Share controls, share management, and the recycle bin.</sub>
</p>

<p align="center">
  <img src="docs/assets/mobile.png" width="270" alt="DropFetch on a mobile browser">
</p>
<p align="center">
  <sub>The same inbox from a phone.</sub>
</p>

## How it works

<p align="center">
  <img src="docs/assets/architecture.png" width="100%" alt="Browser uploads to DropFetch; DropFetch writes files and INDEX.json; a local AI agent reads them with read-only access">
</p>

DropFetch keeps the two sides deliberately separate.

- **The browser talks only to DropFetch.** Authentication, uploads, folders and sharing all sit behind one HTTPS surface. The browser knows nothing about the agent.
- **The disk is the contract.** Final files stay flat under `files/`. Folders, names and trash live in SQLite, and every change rewrites a versioned `INDEX.json` containing checksums, sizes and virtual folder paths.
- **The agent reads local files.** It gets read-only access to `files/` and `INDEX.json`; it never needs a DropFetch session or an API client. Moving a folder changes metadata, not the physical path.

The complete manifest contract and operating notes are in the [setup and operations guide](docs/USAGE.md#agent-manifest).

## Security

DropFetch is built to keep files you would not put in a public bucket. The defaults are conservative:

- **Identity stays with your provider.** DropFetch validates ID tokens and an explicit subject allowlist, keeps sessions server-side and uses secure, HTTP-only cookies. Share passwords are scrypt-hashed; share tokens are stored only as hashes.
- **Requests are checked at the edge.** Host and Origin checks protect state-changing calls. A strict CSP, frame denial, sniffing protection and no-store caching cover the browser side.
- **Sharing is deliberate.** Expiry, download caps and speed limits keep links bounded. A download cap is a usage guardrail, not a redistribution system.
- **Uploads are always data.** DropFetch does not execute, parse or render uploaded content; downloads are attachments. There is no built-in virus scanning or application-level encryption at rest.
- **One owner, one trust boundary.** Every allowed subject shares the same inbox. Run one instance for each trust boundary and protect the host filesystem.

The [full security model](docs/USAGE.md#security-model) and [SECURITY.md](SECURITY.md) cover the details and responsible disclosure.

## Get DropFetch

DropFetch is self-hosted, MIT-licensed and small enough to keep. Start with the setup guide, or use the Docker recipe.

<p align="center">
  <a href="docs/USAGE.md"><img src="https://img.shields.io/badge/Setup%20%26%20operations-1677ff?style=for-the-badge" alt="Setup and operations"></a>
  <a href="docs/DOCKER.md"><img src="https://img.shields.io/badge/Docker%20guide-2496ED?style=for-the-badge&logo=docker&logoColor=white" alt="Docker guide"></a>
  <a href="https://github.com/stlin256/DropFetch/releases"><img src="https://img.shields.io/badge/Releases-6E7781?style=for-the-badge" alt="Releases"></a>
</p>

<p align="center">
  <a href="docs/USAGE.md#agent-manifest">Agent manifest</a> ·
  <a href="docs/USAGE.zh-CN.md">中文设置与运维</a> ·
  <a href="docs/DOCKER.zh-CN.md">中文 Docker 指南</a> ·
  <a href="SECURITY.md">Security policy</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <sub><a href="LICENSE">MIT licensed</a> · Built with <a href="https://nodejs.org">Node.js</a> and <a href="https://github.com/panva/openid-client">openid-client</a> · Reference passkey provider: <a href="https://github.com/stonith404/pocket-id">Pocket ID</a></sub>
</p>
