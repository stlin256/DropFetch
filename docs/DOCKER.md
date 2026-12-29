# Docker and Docker Compose

English | [简体中文](DOCKER.zh-CN.md)

DropFetch can run as an unprivileged container on a Linux host. The supplied
[Compose file](../compose.yaml) uses host networking so that an HTTPS reverse
proxy on the same host can reach the application at `127.0.0.1:4193`.

> 中文要点
>
> - 仅支持 Linux 的 `host` 网络模式；macOS/Windows 的 Docker Desktop 不在本方案的支持范围内。
> - 镜像以非 root 的 `node` 用户运行，使用只读根文件系统，并默认
>   `DATA_DIR=/var/lib/dropfetch`、`INBOX_DIR=/srv/dropfetch`。
> - 数据保存在宿主机的 `./data/db` 和 `./data/inbox`；`.env` 只在运行时注入，不进入镜像。
> - 保持 `LISTEN_HOST=127.0.0.1`，由宿主机上的 Caddy/Nginx 反向代理到 `127.0.0.1:4193`；
>   Compose 不使用 `ports` 映射。
> - 没有发布到 GHCR 或其他镜像仓库的预构建镜像。请在本地执行
>   `docker compose up -d --build`。
> - Agent 的只读访问通过宿主机 `dropfetch` 组实现；不要把它加入 `docker` 组。

**No container image is published to GHCR or any other registry.** The
[container workflow](../.github/workflows/container.yml) only builds the image
and smoke-tests it on pull requests and pushes to `main`; it never pushes. Build
the image on the deployment host with the steps below.

For an overview of the product, see the [README](../README.md). For the
general requirements, configuration reference, and security model, see the
[usage guide](USAGE.md).

## Why host networking?

DropFetch listens on `127.0.0.1:4193` by default. Its security model expects a
TLS reverse proxy on the same host, and `PUBLIC_URL` must match the hostname in
the browser. With `network_mode: host`:

- the application binds the host's loopback interface directly;
- a native Caddy or Nginx process on the host reaches it at `127.0.0.1:4193`;
- there is no container port mapping, no container IP to publish, and no
  container-specific listener address.

Do not add `ports:` to the Compose service. Port publishing is meaningless with
host networking and would not make the app reachable on a separate address.

A reverse proxy in another container must also share the host network
namespace to reach this loopback socket. A bridge-network Caddy container
cannot connect to the host's `127.0.0.1`.

## Prerequisites

- A Linux host with Docker Engine and Docker Compose v2 (`docker compose
  version`).
- An HTTPS OIDC provider, such as Pocket ID, and an OIDC client configured for
  `https://<your-domain>/auth/callback`.
- A reverse proxy on the same host. The repository includes
  [`deploy/Caddyfile.snippet`](../deploy/Caddyfile.snippet).
- The DropFetch checkout, referenced below as the current directory.

## 1. Prepare the host user and directories

The container is designed to run as a non-root UID/GID. On the host, reuse a
dedicated service user (the same idea as the systemd unit in the
[usage guide](USAGE.md#run-as-a-service)) so that files it creates are owned
by a known account. Skip the first command if the user already exists.

```sh
sudo useradd --system --user-group --home-dir /var/lib/dropfetch --shell /usr/sbin/nologin dropfetch
sudo install -d -o dropfetch -g dropfetch -m 0700 data/db
sudo install -d -o dropfetch -g dropfetch -m 0750 data/inbox
id -u dropfetch
id -g dropfetch
```

The Compose file resolves `./data/db` and `./data/inbox` relative to
`compose.yaml`. Put the checkout at a stable path in production. If the agent
will reach the inbox through its group, every parent directory must also be
traversable by that group.

The image's built-in account is `node` with UID/GID 1000. Do not assume that
1000 is the right host identity: map the service user's numeric UID/GID in the
next step. The directories must exist and be writable by that identity before
the container starts; Docker bind mounts replace the ownership prepared in the
image.

## 2. Configure `.env`

Create the runtime environment file from the example. It is read by Compose,
injected into the process at startup, and never copied into the image.

```sh
cp deploy/dropfetch.env.example .env
chmod 600 .env
$EDITOR .env
```

Set at least the OIDC and public URL values from the
[usage guide](USAGE.md#configure). Keep these container-oriented paths and
listener settings:

```dotenv
PUBLIC_URL=https://inbox.example.com
OIDC_ISSUER=https://auth.example.com
OIDC_CLIENT_ID=...
OIDC_CLIENT_SECRET=...
ALLOWED_SUBJECTS=...

LISTEN_HOST=127.0.0.1
LISTEN_PORT=4193
DATA_DIR=/var/lib/dropfetch
INBOX_DIR=/srv/dropfetch
```

Add the host service UID/GID so Compose can set the container process identity.
Replace the example numbers with the output from the previous step:

```dotenv
DROPFETCH_UID=1001
DROPFETCH_GID=1001
```

Compose reads `DROPFETCH_UID` and `DROPFETCH_GID` from `.env` for interpolation;
it also passes the same file into the container. If they are omitted, Compose
falls back to `1000:1000`. The numbers must still match the owner of
`data/db` and `data/inbox`.

Notes:

- `PUBLIC_URL` is the HTTPS origin users visit, not
  `http://127.0.0.1:4193`. The OIDC redirect URI is
  `$PUBLIC_URL/auth/callback`.
- Compose pins `DATA_DIR`, `INBOX_DIR`, and `LISTEN_HOST` to the values shown in
  [compose.yaml](../compose.yaml). Those three should stay aligned with the bind
  mounts and the loopback security model. Other settings, including
  `LISTEN_PORT`, come from `.env`.
- Keep `LISTEN_HOST=127.0.0.1`. Using a private address with host networking
  exposes the listener directly and requires `TRUSTED_PROXY_IP`; this recipe
  does not do that. Leave `TRUSTED_PROXY_IP` unset for the loopback setup.
- Do not commit `.env`. It is ignored by Git and excluded from the Docker build
  context.

## 3. Put HTTPS in front of the container

Run Caddy or Nginx on the host and proxy to the loopback port. The provided
snippet is:

```caddyfile
inbox.example.com {
    reverse_proxy 127.0.0.1:4193
}
```

Use the complete example in
[`deploy/Caddyfile.snippet`](../deploy/Caddyfile.snippet). Make sure the hostname
and `PUBLIC_URL` agree, and point the OIDC client at
`https://inbox.example.com/auth/callback`.

DropFetch rejects requests whose `Host` header does not exactly match the host
in `PUBLIC_URL`. Caddy preserves the incoming Host header by default. With
Nginx, keep it explicitly:

```nginx
proxy_set_header Host $host;
```

Do not rewrite Host to `127.0.0.1:4193`; that would produce HTTP 400 responses.
Terminate TLS at the proxy and keep port 4193 on loopback.

## 4. Build and start

From the checkout, validate the Compose file and build the local image:

```sh
docker compose config --quiet
docker compose up -d --build
```

The build pulls `node:24-bookworm-slim`, installs production dependencies with
`npm ci --omit=dev --ignore-scripts --no-audit --no-fund`, and copies only the
application code. The first build needs access to Docker Hub and the npm
registry. Then check the service:

```sh
docker compose ps
```

The first start may briefly show `starting` while the image health check runs.
Follow the logs with:

```sh
docker compose logs -f --tail=100 dropfetch
```

Startup failures are logged as JSON. A missing or invalid required variable
causes the process to exit, so check the logs if the container keeps
restarting.

## 5. Verify health and login

The image health check calls `/healthz` with the Host derived from
`PUBLIC_URL`. You can inspect it directly:

```sh
docker inspect --format '{{.State.Health.Status}}' "$(docker compose ps -q dropfetch)"
```

It should report `healthy`. To probe the loopback endpoint yourself, send the
same Host header that the application expects:

```sh
curl -fsS -H 'Host: inbox.example.com' http://127.0.0.1:4193/healthz
```

Replace `inbox.example.com` with the host from `PUBLIC_URL` (including a
non-default port if one is used). The response is `{"status":"running"}`. A
missing or different Host header returns HTTP 400.

Open `https://inbox.example.com/`. Without a session, this is the landing page
with the Passkey login link. Complete the Pocket ID flow to confirm the OIDC
callback configuration end to end.

## Agent read-only group access

The container writes the same layout as the non-container deployment: files
are created group-readable (`0640`), `files/` is group-traversable, and
`.incoming/` and `.trash/` are service-only. Access works when:

1. the container process's primary group is the host `dropfetch` group
   (`DROPFETCH_GID`);
2. `data/inbox` is owned by the service identity and mode `0750`;
3. the agent user is added to that group.

```sh
sudo usermod -aG dropfetch <agent-user>
```

The agent must start a new login session for the group change to take effect.
The agent needs read access to `data/inbox/files/` and
`data/inbox/INDEX.json`. It does not need access to `data/db` (the SQLite
database), `.env`, or the source checkout. The parent directory traversal
requirement applies to the whole path to the inbox.

Do not add the agent user to the `docker` group. Membership in `docker` is
equivalent to root on most installations. If the agent cannot join the service
group, use the equivalent read-only ACL approach described in the
[usage guide](USAGE.md#give-the-agent-read-only-access) for `files/`,
`INDEX.json`, and `README.txt`; do not grant it access to `.incoming/` or
`.trash/`.

## Logs, restarts, and sessions

Container logs are JSON lines and are limited by the Compose `json-file` driver
to three files of 10 MiB each. View recent logs or restart the running
container:

```sh
docker compose logs -f --tail=100 dropfetch
docker compose restart dropfetch
```

`docker compose restart` does not rebuild the image and does not reload `.env`
into the existing container. After changing `.env`, recreate the service with
`docker compose up -d`. After changing the application or Dockerfile, rebuild
and recreate it (see Upgrading).

The session administration CLI in the
[usage guide](USAGE.md#operations) can run inside the existing container. Start
a fresh container first if it is not running:

```sh
docker compose exec dropfetch node src/admin.mjs list
docker compose exec dropfetch node src/admin.mjs revoke-all
```

The container environment already contains the configuration, so no
`--env-file` argument is needed there.

## Backup and restore

The persistent state is on the host:

- `data/db/inbox.sqlite` (sessions, upload state, folders, shares, trash state);
- `data/inbox/files/`, `data/inbox/INDEX.json`, and the recycle-bin state.

Stop the service for a consistent copy of the SQLite database and the file
tree:

```sh
sudo install -d -m 0700 /var/backups/dropfetch
docker compose stop dropfetch
sudo tar -C data -czf "/var/backups/dropfetch/dropfetch-$(date -u +%Y%m%dT%H%M%SZ).tar.gz" db inbox
sudo chmod 600 /var/backups/dropfetch/dropfetch-*.tar.gz
docker compose start dropfetch
```

The archive contains the database directory and the entire inbox directory,
including `.incoming/`, `.trash/`, and `INDEX.json`. `INDEX.json` can be rebuilt
from the database, but keeping it makes the agent view immediately usable.
Keep `.env` (which contains the OIDC client secret) in a separate, equally
protected backup; do not put it in a world-readable archive.

To restore, stop the service, unpack over the data directories, restore the
service identity's ownership, and start again:

```sh
docker compose stop dropfetch || true
sudo tar -C data -xzf /var/backups/dropfetch/<backup-file>.tar.gz
sudo chown -R "$(id -u dropfetch):$(id -g dropfetch)" data/db data/inbox
docker compose start dropfetch
```

Restore a backup with the same application version first, then upgrade if
needed. `docker compose down` removes the container but does not delete these
bind-mounted directories.

## Upgrading

Back up first, then update the checkout, rebuild, and recreate the container:

```sh
git pull --ff-only
docker compose build --pull
docker compose up -d
docker compose ps
docker compose logs --tail=100 dropfetch
```

The existing container is stopped and replaced, so there is a short downtime.
There is no rolling deployment in this recipe: one host loopback port and one
set of data directories are used. Confirm `/healthz`, the landing page, and a
login after the upgrade.

## Port and platform limitations

- **Linux only for this recipe.** `network_mode: host` and the same-host
  loopback proxy assumption are Linux behavior. Docker Desktop on macOS and
  Windows runs containers in a VM with different host-network semantics; use a
  Linux host (or a Linux VM/remote Docker host) instead.
- **No published container port.** The application binds the host's
  `127.0.0.1:4193`. Publishing port 4193 is unnecessary and unsupported by this
  design. Only the reverse proxy should listen on public interfaces.
- **One instance per host port.** A host systemd DropFetch unit or any other
  process on port 4193 conflicts with the container. Stop the old service
  before migrating, and do not run both.
- **Shared host network namespace.** The container can reach other host
  loopback services and is not isolated at the network layer. The non-root
  user, dropped capabilities, read-only root filesystem, and localhost binding
  reduce the attack surface but do not replace network segmentation.
- **Keep the listener on loopback.** Setting `LISTEN_HOST` to `0.0.0.0` is
  rejected by the application; a private address requires `TRUSTED_PROXY_IP`
  and exposes the listener on the host network. This Compose setup pins
  `LISTEN_HOST=127.0.0.1`.
- **Read-only root filesystem.** All persistent writes are expected under
  `DATA_DIR` and `INBOX_DIR`; `/tmp` is a tmpfs. If you add a feature that
  writes elsewhere, mount that path explicitly rather than removing
  `read_only`.
- **Bind-mount ownership.** The image prepares `/var/lib/dropfetch` and
  `/srv/dropfetch`, but bind mounts hide those permissions. Fix host ownership
  when the container reports permission errors. The container user must be
  able to create `inbox.sqlite`, `files/`, `.incoming/`, `.trash/`, and
  `INDEX.json` in the mounted directories.
- **Changing the port.** If you change `LISTEN_PORT` in `.env`, update the
  reverse proxy target as well. The image health check reads the same
  environment variable. `DATA_DIR` and `INBOX_DIR` are pinned by Compose; change
  the bind mounts in `compose.yaml` at the same time if you relocate them.

## What the image contains

- `node:24-bookworm-slim` as the base.
- Production dependencies installed from `package-lock.json` with lifecycle
  scripts disabled.
- `src/`, `public/`, `package.json`, and `package-lock.json`. The repository's
  `.env`, test suite, Git metadata, `docs/`, and `deploy/` examples are excluded
  from the build context.
- A non-root `node` user (UID/GID 1000), with `/var/lib/dropfetch` (mode 0700)
  and `/srv/dropfetch` (mode 0750) owned by that user. Compose maps the host
  UID/GID into the container.
- A `HEALTHCHECK` against `/healthz` that sends the Host header from
  `PUBLIC_URL`. It needs `PUBLIC_URL` in the environment. The application
  itself requires all mandatory settings, which is why the test environment
  supplies fake OIDC values.

## Container CI

[`container.yml`](../.github/workflows/container.yml) runs on `push` to `main`
and on `pull_request`. It:

- checks the Compose file with a temporary `.env` copied from the example and
  removes that file afterwards;
- builds `dropfetch:ci` with `docker build`;
- starts it with host networking, read-only root filesystem, dropped
  capabilities, temporary data directories, and fake OIDC settings;
- verifies `/healthz`, the image health status, and the Passkey login link on
  the landing page;
- prints container logs and removes the container and temporary directories on
  failure.

The workflow has `contents: read` only and does not publish images or request
package permissions.

## Troubleshooting

- **`docker compose up` fails with a missing `.env`**: copy
  `deploy/dropfetch.env.example` to `.env` and fill it in (step 2).
- **Startup exits with `Configure ...` or `Invalid ...`**: a required variable
  is empty, still contains `CHANGE_ME`, or has an invalid value. Check
  `docker compose logs dropfetch`.
- **Health check stays unhealthy and logs show HTTP 400**: `PUBLIC_URL` and the
  browser Host differ, or the proxy rewrites Host. Fix the proxy header or the
  public URL.
- **Permission denied in `/var/lib/dropfetch` or `/srv/dropfetch`**: the host
  bind-mount owner does not match `DROPFETCH_UID`/`DROPFETCH_GID`. Fix the host
  ownership and restart.
- **Port 4193 already in use**: stop the existing systemd service or the other
  listener, or change `LISTEN_PORT` and the proxy target together.
- **Login fails after the page loads**: check the OIDC redirect URI is exactly
  `$PUBLIC_URL/auth/callback`, the client secret is correct, and
  `ALLOWED_SUBJECTS` contains the subject returned by the provider.
