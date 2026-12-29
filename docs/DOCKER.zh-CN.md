# Docker 与 Docker Compose

[English](DOCKER.md) | 简体中文

DropFetch 可以在 Linux 宿主机上以非特权容器运行。随附的
[Compose 文件](../compose.yaml) 使用 host 网络，使同一台宿主机上的 HTTPS
反向代理可以通过 `127.0.0.1:4193` 访问应用。

> 要点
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

**没有任何容器镜像发布到 GHCR 或其他镜像仓库。**
[容器工作流](../.github/workflows/container.yml) 只在 Pull Request 和推送到
`main` 时构建镜像并做冒烟测试，从不推送镜像。请按下面的步骤在部署宿主机上本地构建镜像。

产品概览见 [README](../README.md)（[简体中文](../README.zh-CN.md)）；通用要求、配置参考和安全模型见[使用文档](USAGE.zh-CN.md)。

## 为什么使用 host 网络？

DropFetch 默认监听 `127.0.0.1:4193`。它的安全模型假定同一台宿主机上运行
TLS 反向代理，且 `PUBLIC_URL` 必须与浏览器访问的主机名一致。使用
`network_mode: host` 时：

- 应用直接绑定宿主机的回环接口；
- 宿主机上原生的 Caddy 或 Nginx 进程可以通过 `127.0.0.1:4193` 访问它；
- 不需要容器端口映射，不需要发布容器 IP，也没有容器专用的监听地址。

不要在 Compose 服务里添加 `ports:`。在 host 网络下端口发布没有意义，
也不会让应用在其他地址上可达。

位于另一个容器中的反向代理也必须共享 host 网络命名空间，才能访问这个回环套接字。
使用 bridge 网络的 Caddy 容器无法连接宿主机的 `127.0.0.1`。

## 前置条件

- 一台 Linux 宿主机，安装 Docker Engine 和 Docker Compose v2（用
  `docker compose version` 确认）。
- 一个可通过 HTTPS 访问的 OIDC 提供方，例如 Pocket ID，以及为其配置、回调地址为
  `https://<your-domain>/auth/callback` 的 OIDC 客户端。
- 同一台宿主机上的反向代理。仓库包含
  [`deploy/Caddyfile.snippet`](../deploy/Caddyfile.snippet)。
- DropFetch 的源码检出；下文将其作为当前目录。

## 1. 准备宿主机用户和目录

容器设计为非 root UID/GID 运行。在宿主机上复用专用的服务用户（与[使用文档](USAGE.zh-CN.md#作为服务运行)中
systemd 单元的思路相同），这样容器创建的文件归属于一个已知账户。
如果用户已存在，跳过第一条命令。

```sh
sudo useradd --system --user-group --home-dir /var/lib/dropfetch --shell /usr/sbin/nologin dropfetch
sudo install -d -o dropfetch -g dropfetch -m 0700 data/db
sudo install -d -o dropfetch -g dropfetch -m 0750 data/inbox
id -u dropfetch
id -g dropfetch
```

Compose 文件相对 `compose.yaml` 解析 `./data/db` 和 `./data/inbox`。
生产环境请把检出的仓库放在稳定路径下。如果 Agent 将通过所属组访问投递目录，
路径中的每一级父目录都必须允许该组穿越。

镜像内置账户为 `node`，UID/GID 为 1000。不要假定 1000 就是正确的宿主机身份：
下一步要映射服务用户的数字 UID/GID。目录必须在容器启动前存在并可被该身份写入；
Docker 的绑定挂载会覆盖镜像中准备好的所有权。

## 2. 配置 `.env`

从示例创建运行时环境文件。它由 Compose 读取，启动时注入进程，
永远不会复制进镜像。

```sh
cp deploy/dropfetch.env.example .env
chmod 600 .env
$EDITOR .env
```

至少设置[使用文档](USAGE.zh-CN.md#配置)中的 OIDC 与公网 URL 值。保留以下面向容器的路径和监听设置：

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

添加宿主机服务用户的 UID/GID，让 Compose 设置容器进程身份。
把示例数字替换为上一步命令的输出：

```dotenv
DROPFETCH_UID=1001
DROPFETCH_GID=1001
```

Compose 从 `.env` 读取 `DROPFETCH_UID` 和 `DROPFETCH_GID` 做变量插值，
同时也会把同一个文件传入容器。如果省略，Compose 回退到 `1000:1000`。
这些数字仍必须与 `data/db`、`data/inbox` 的所有者一致。

注意：

- `PUBLIC_URL` 是用户访问的 HTTPS origin，不是
  `http://127.0.0.1:4193`。OIDC 重定向 URI 是
  `$PUBLIC_URL/auth/callback`。
- Compose 把 `DATA_DIR`、`INBOX_DIR` 和 `LISTEN_HOST` 固定为
  [compose.yaml](../compose.yaml) 中显示的值。这三项应与绑定挂载和回环安全模型
  保持一致。其他设置（包括 `LISTEN_PORT`）来自 `.env`。
- 保持 `LISTEN_HOST=127.0.0.1`。在 host 网络下使用私网地址会直接暴露监听端口，
  并且需要 `TRUSTED_PROXY_IP`；本方案不这样做。回环方案中不要设置
  `TRUSTED_PROXY_IP`。
- 不要提交 `.env`。它被 Git 忽略，也排除在 Docker 构建上下文之外。

## 3. 在容器前启用 HTTPS

在宿主机上运行 Caddy 或 Nginx，并反向代理到回环端口。随附的片段是：

```caddyfile
inbox.example.com {
    reverse_proxy 127.0.0.1:4193
}
```

使用 [`deploy/Caddyfile.snippet`](../deploy/Caddyfile.snippet) 中的完整示例。
确保主机名与 `PUBLIC_URL` 一致，并让 OIDC 客户端使用
`https://inbox.example.com/auth/callback`。

DropFetch 会拒绝 `Host` 头与 `PUBLIC_URL` 中的主机不完全一致的请求。
Caddy 默认保留传入的 Host 头。使用 Nginx 时，请显式保留它：

```nginx
proxy_set_header Host $host;
```

不要把 Host 改写成 `127.0.0.1:4193`，否则会得到 HTTP 400 响应。
在代理处终止 TLS，并让 4193 端口只监听回环地址。

## 4. 构建并启动

在检出目录中校验 Compose 文件并构建本地镜像：

```sh
docker compose config --quiet
docker compose up -d --build
```

构建会拉取 `node:24-bookworm-slim`，用
`npm ci --omit=dev --ignore-scripts --no-audit --no-fund` 安装生产依赖，
并只复制应用代码。首次构建需要访问 Docker Hub 和 npm registry。
然后检查服务：

```sh
docker compose ps
```

首次启动时健康检查还在运行，状态可能短暂显示 `starting`。用下面的命令跟踪日志：

```sh
docker compose logs -f --tail=100 dropfetch
```

启动失败会记录为 JSON 日志。必填变量缺失或无效会导致进程退出，
因此如果容器不断重启，请检查日志。

## 5. 验证健康状态与登录

镜像的健康检查会带上由 `PUBLIC_URL` 推导出的 Host 头访问 `/healthz`。
可以直接查看：

```sh
docker inspect --format '{{.State.Health.Status}}' "$(docker compose ps -q dropfetch)"
```

结果应为 `healthy`。要自行探测回环端点，请发送应用期望的同一个 Host 头：

```sh
curl -fsS -H 'Host: inbox.example.com' http://127.0.0.1:4193/healthz
```

用 `PUBLIC_URL` 中的主机替换 `inbox.example.com`（如果使用非默认端口，也要包含端口）。
响应为 `{"status":"running"}`。缺少 Host 头或 Host 头不一致会返回 HTTP 400。

打开 `https://inbox.example.com/`。未登录时显示入口页，其中带有 Passkey 登录入口。
完成 Pocket ID 流程，端到端确认 OIDC 回调配置。

## Agent 只读组访问

容器写出的目录布局与非容器部署相同：文件创建为同组可读（`0640`），
`files/` 允许同组穿越，`.incoming/` 和 `.trash/` 仍只有服务账户可访问。
满足以下条件时 Agent 可以读取：

1. 容器进程的主组是宿主机的 `dropfetch` 组（`DROPFETCH_GID`）；
2. `data/inbox` 归服务身份所有，模式为 `0750`；
3. Agent 用户已加入该组。

```sh
sudo usermod -aG dropfetch <agent-user>
```

Agent 用户必须重新登录一次（启动新会话），组变更才会生效。
Agent 需要读取 `data/inbox/files/` 和 `data/inbox/INDEX.json`；
不需要访问 `data/db`（SQLite 数据库）、`.env` 或源码检出目录。
整条通往投递目录的路径都需要父目录穿越权限。

不要把 Agent 用户加入 `docker` 组。在大多数安装中，属于 `docker` 组相当于 root 权限。
如果 Agent 无法加入服务组，请按[使用文档](USAGE.zh-CN.md#给-agent-只读权限)所述，为 `files/`、`INDEX.json` 和
`README.txt` 配置等价的只读 ACL；不要授予它 `.incoming/` 或 `.trash/` 的访问权限。

## 日志、重启与会话

容器日志是 JSON 行，Compose 的 `json-file` 驱动将其限制为最多三个文件、
每个 10 MiB。查看最近日志或重启正在运行的容器：

```sh
docker compose logs -f --tail=100 dropfetch
docker compose restart dropfetch
```

`docker compose restart` 不会重新构建镜像，也不会把 `.env` 重新加载到现有容器。
修改 `.env` 后，用 `docker compose up -d` 重建服务。修改应用或 Dockerfile 后，
请重新构建并重建容器（见“升级”）。

[使用文档](USAGE.zh-CN.md#运维)中的会话管理 CLI 可以在现有容器内运行。如果容器未运行，先启动容器：

```sh
docker compose exec dropfetch node src/admin.mjs list
docker compose exec dropfetch node src/admin.mjs revoke-all
```

容器环境中已经带有配置，因此在那里不需要 `--env-file` 参数。

## 备份与恢复

持久状态保存在宿主机上：

- `data/db/inbox.sqlite`（会话、上传状态、文件夹、分享、回收站状态）；
- `data/inbox/files/`、`data/inbox/INDEX.json` 和回收站状态。

为获得 SQLite 数据库和文件树的一致副本，请停止服务：

```sh
sudo install -d -m 0700 /var/backups/dropfetch
docker compose stop dropfetch
sudo tar -C data -czf "/var/backups/dropfetch/dropfetch-$(date -u +%Y%m%dT%H%M%SZ).tar.gz" db inbox
sudo chmod 600 /var/backups/dropfetch/dropfetch-*.tar.gz
docker compose start dropfetch
```

归档包含数据库目录和整个投递目录，其中包括 `.incoming/`、`.trash/` 和 `INDEX.json`。
`INDEX.json` 可以从数据库重建，但保留它能让 Agent 视图立即可用。
含有 OIDC 客户端密钥的 `.env` 应另外存放在同样受保护的备份中；
不要把它放进所有人可读的归档。

恢复时，停止服务，将归档解压覆盖数据目录，恢复服务身份的所有权，然后重新启动：

```sh
docker compose stop dropfetch || true
sudo tar -C data -xzf /var/backups/dropfetch/<backup-file>.tar.gz
sudo chown -R "$(id -u dropfetch):$(id -g dropfetch)" data/db data/inbox
docker compose start dropfetch
```

先用相同的应用版本恢复备份，再根据需要进行升级。`docker compose down` 会删除容器，
但不会删除这些绑定挂载的目录。

## 升级

先备份，然后更新源码、重新构建并重建容器：

```sh
git pull --ff-only
docker compose build --pull
docker compose up -d
docker compose ps
docker compose logs --tail=100 dropfetch
```

现有容器会被停止并替换，因此会有短暂停机。本方案不包含滚动部署：
只使用一个宿主机回环端口和一组数据目录。升级后请确认 `/healthz`、入口页和登录都正常。

## 端口与平台限制

- **本方案仅适用于 Linux。** `network_mode: host` 以及同机回环反代的假设属于
  Linux 行为。macOS 和 Windows 上的 Docker Desktop 在虚拟机中运行容器，
  host 网络语义不同；请改用 Linux 宿主机（或 Linux 虚拟机/远程 Docker 宿主机）。
- **不发布容器端口。** 应用绑定宿主机的 `127.0.0.1:4193`。发布 4193 端口没有必要，
  本设计也不支持。只有反向代理应监听公网接口。
- **每个宿主机端口只运行一个实例。** 宿主机上的 systemd DropFetch 单元或任何其他
  占用 4193 的进程都会与容器冲突。迁移前停止旧服务，不要同时运行两者。
- **共享宿主机网络命名空间。** 容器可以访问宿主机上的其他回环服务，在网络层没有隔离。
  非 root 用户、已丢弃的能力（capabilities）、只读根文件系统和 localhost 绑定
  可以缩小攻击面，但不能替代网络分段。
- **保持监听在回环地址。** 将 `LISTEN_HOST` 设为 `0.0.0.0` 会被应用拒绝；
  使用私网地址则需要 `TRUSTED_PROXY_IP`，并会通过 host 网络暴露监听端口。
  本 Compose 配置固定 `LISTEN_HOST=127.0.0.1`。
- **只读根文件系统。** 所有持久写入都应位于 `DATA_DIR` 和 `INBOX_DIR` 之下；
  `/tmp` 是 tmpfs。如果添加会写入其他位置的特性，请显式挂载该路径，
  而不是去掉 `read_only`。
- **绑定挂载的所有权。** 镜像会准备 `/var/lib/dropfetch` 和 `/srv/dropfetch`，
  但绑定挂载会遮盖这些权限。容器报告权限错误时，请修正宿主机的所有权。
  容器用户必须能在挂载目录中创建 `inbox.sqlite`、`files/`、`.incoming/`、
  `.trash/` 和 `INDEX.json`。
- **修改端口。** 如果在 `.env` 中修改 `LISTEN_PORT`，也要同时更新反向代理目标。
  镜像健康检查读取同一个环境变量。`DATA_DIR` 和 `INBOX_DIR` 由 Compose 固定；
  如果要迁移它们，请同时修改 `compose.yaml` 中的绑定挂载。

## 镜像包含什么

- 基础镜像为 `node:24-bookworm-slim`。
- 按 `package-lock.json` 安装生产依赖，并禁用生命周期脚本。
- `src/`、`public/`、`package.json` 和 `package-lock.json`。仓库的 `.env`、
  测试套件、Git 元数据、`docs/` 和 `deploy/` 示例都排除在构建上下文之外。
- 非 root 的 `node` 用户（UID/GID 1000），拥有 `/var/lib/dropfetch`（模式 `0700`）
  和 `/srv/dropfetch`（模式 `0750`）。Compose 会将宿主机的 UID/GID 映射进容器。
- 针对 `/healthz` 的 `HEALTHCHECK`，会发送来自 `PUBLIC_URL` 的 Host 头。
  它需要环境中的 `PUBLIC_URL`。应用本身要求全部必填设置，因此测试环境提供伪造的
  OIDC 值。

## 容器 CI

[`container.yml`](../.github/workflows/container.yml) 在推送到 `main` 和
`pull_request` 时运行。它会：

- 复制示例为临时 `.env` 来校验 Compose 文件，结束后删除该文件；
- 用 `docker build` 构建 `dropfetch:ci`；
- 以 host 网络、只读根文件系统、丢弃 capabilities、临时数据目录和伪造的 OIDC 设置
  启动它；
- 验证 `/healthz`、镜像健康状态，以及入口页上的 Passkey 登录链接；
- 失败时打印容器日志，并删除容器和临时目录。

该工作流只有 `contents: read` 权限，不发布镜像，也不申请 packages 权限。

## 故障排查

- **`docker compose up` 报缺少 `.env`：** 把 `deploy/dropfetch.env.example`
  复制为 `.env` 并填写（第 2 步）。
- **启动退出并输出 `Configure ...` 或 `Invalid ...`：** 某个必填变量为空、
  仍包含 `CHANGE_ME`，或值无效。检查 `docker compose logs dropfetch`。
- **健康检查一直不健康，日志显示 HTTP 400：** `PUBLIC_URL` 与浏览器 Host
  不一致，或代理改写了 Host。修正代理头或公网 URL。
- **`/var/lib/dropfetch` 或 `/srv/dropfetch` 出现 Permission denied：**
  宿主机绑定挂载的所有者与 `DROPFETCH_UID`/`DROPFETCH_GID` 不一致。
  修正宿主机所有权并重启。
- **端口 4193 已被占用：** 停止现有的 systemd 服务或其他监听进程，
  或者同时修改 `LISTEN_PORT` 和代理目标。
- **页面加载后登录失败：** 检查 OIDC 重定向 URI 是否精确等于
  `$PUBLIC_URL/auth/callback`、客户端密钥是否正确，以及 `ALLOWED_SUBJECTS`
  是否包含提供方返回的 subject。
