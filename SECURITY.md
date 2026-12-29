# Security policy

DropFetch is designed to sit behind HTTPS and an OIDC provider, with a separate
Unix account for the agent that reads the inbox. Please do not open a public
issue for a vulnerability that could expose files, sessions, share links, or the
host.

Use GitHub's private vulnerability reporting on this repository
(`Security` → `Report a vulnerability`). Include the affected version or commit,
a concise reproduction, and the impact you believe is possible. Please allow
time for a fix before publishing details.

In scope: authentication or session bypass, cross-request forgery, share-scope
escapes, share-token or password exposure, path traversal, XSS, and quota or
download-limit bypasses.

Out of scope: findings that require an already compromised host or agent
account, misconfiguration of the OIDC provider or reverse proxy, and missing
malware scanning or encryption at rest (see the [security model](docs/USAGE.md#security-model)).
