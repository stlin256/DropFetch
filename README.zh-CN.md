<p align="center">
  <img src="docs/assets/logo.svg" width="88" height="88" alt="DropFetch 图标">
</p>

<h1 align="center">DropFetch</h1>

<p align="center">
  <strong>把文件放进来，让 Agent 自己来取。</strong><br>
  给 AI Agent 的私有文件投递箱，使用 Passkey 保护。
</p>

<p align="center">
  <a href="https://github.com/stlin256/DropFetch/actions/workflows/test.yml"><img src="https://github.com/stlin256/DropFetch/actions/workflows/test.yml/badge.svg?branch=main" alt="测试"></a>
  <img src="https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24+">
  <img src="https://img.shields.io/badge/Passkey-WebAuthn-4D6BFE?style=flat-square" alt="Passkey / WebAuthn">
  <a href="docs/DOCKER.zh-CN.md"><img src="https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose"></a>
  <img src="https://img.shields.io/badge/Self--hosted-2EA44F?style=flat-square" alt="自托管">
  <img src="https://img.shields.io/badge/License-MIT-yellow?style=flat-square" alt="MIT 许可证">
</p>

<p align="center">
  <a href="#功能">功能</a> ·
  <a href="#界面">界面</a> ·
  <a href="#工作方式">工作方式</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#安全模型">安全</a> ·
  <a href="README.md">English</a>
</p>

---

<p align="center">
  <img src="docs/screenshots/file-manager.png" width="100%" alt="DropFetch 文件管理界面：多级文件夹、文件、分享操作和回收站">
</p>

**DropFetch** 是一个自托管、单所有者的文件投递箱，用来解决“人要把文件交给 AI Agent”这一段。它给人的一侧是一个普通的文件管理器，给 Agent 的一侧则是一个平铺目录和一份带版本号的 `INDEX.json`，任何本地工具都可以直接读取。

它不是 Agent 运行时，而是浏览器与文件系统之间的交接层：受 Passkey 保护的入口、可断点续传的上传与下载、轻量文件夹、可恢复的删除，以及带限制的分享链接。

## 功能

- **只用 Passkey 登录。** 通过 Pocket ID 的 OIDC 与 Passkey 登录；应用不保存本地密码，只有显式配置的 subject 才能进入。会话保存在服务端，使用 Secure Cookie。
- **上传可以中断后继续。** 文件按块上传并自动重试；刷新或断线后重新选择同一个文件即可续传。续传前会比对源文件的修改时间和首块 SHA-256 与服务端记录；不一致时浏览器会拒绝续传并提示取消旧记录后重新上传。如果浏览器无法计算摘要，则只使用修改时间校验；普通上传不受影响。未完成上传在 24 小时后清理。
- **下载也可以断点续传。** 自有文件和分享下载都支持 HTTP Range，并返回 `Accept-Ranges: bytes`。分享下载在开始传输时计数；随后短期的签名续传授权允许浏览器继续请求该文件的后续字节范围，而不额外消耗下载次数。
- **启动时做一致性对账。** 启动时 DropFetch 会比较 SQLite 与文件系统，修复中断操作造成的偏差：清理孤儿分片文件、删除分片已丢失的待续传记录，并把落在错误活动/回收站位置的已完成文件移回。丢失的已完成文件只在日志中报告。
- **文件夹不移动物理文件。** 多级文件夹、重命名和移动关系保存在 SQLite；物理文件仍平铺在 `files/`，`INDEX.json` 为 Agent 提供 `folderId` 和 `folderPath`。
- **真正的回收站。** 删除文件夹会把整棵子树作为一个组移入回收站；恢复时保留相对结构，重名会自动改名；永久删除和清空都需要明确操作。
- **带约束的分享。** 文件或文件夹都可以分享，可开启或关闭提取密码（4–128 个字符），有效期 1 小时到 90 天，可按分享设置下载次数上限与下载限速。明文链接只显示一次，可随时撤销。
- **简单、克制的技术栈。** Node.js 24、内置 `node:sqlite`、原生 JavaScript/CSS，只有一个运行时依赖 `openid-client`。没有前端构建步骤，也没有额外的外部服务，只需要你自己的 OIDC 提供方。
- **面向 Agent，不依赖云端。** Agent 通过只读文件系统权限访问 `files/` 和带版本号的 `INDEX.json`；不需要专用 SDK、上传连接器或分析统计。

## 界面

以下截图使用演示数据。

<p align="center">
  <img src="docs/screenshots/share-dialog.png" width="49%" alt="创建文件夹分享：密码、有效期、限速与下载次数上限">
  <img src="docs/screenshots/share-management.png" width="49%" alt="分享管理页：一条带密码保护的文件夹分享">
</p>
<p align="center">
  <img src="docs/screenshots/trash.png" width="72%" alt="回收站：一张被删除的图片及其原位置">
</p>
<p align="center">
  <img src="docs/screenshots/mobile.png" width="270" alt="DropFetch 移动端布局">
</p>

## 工作方式

DropFetch 有意把人、Agent 和元数据分开：

1. **浏览器侧。** 页面通过 Pocket ID 完成登录，随后只与 DropFetch 通信。上传与下载均可断点续传，默认每块 8 MiB；下载始终以附件形式返回。
2. **Agent 侧。** Agent 以自己的 Unix 用户运行，以只读方式读取 `files/` 和 `INDEX.json`，不需要 API 客户端，也不需要访问 DropFetch 的网络接口。
3. **元数据。** SQLite 保存会话、上传状态、虚拟文件夹、分享、下载计数和回收站状态。文件或文件夹变化后会重建 `INDEX.json`，供 Agent 发现当前结构。

```text
/srv/dropfetch/
  files/       最终文件，平铺存放；Agent 只读
  .incoming/   未完成分块（仅服务账户）
  .trash/      回收站（仅服务账户）
  INDEX.json   文件夹与文件的机器可读清单
  README.txt   给读取者的安全提示
```

浏览器不能选择文件系统路径。上传名称会被清理，最终文件名由服务端生成，DropFetch 不渲染也不执行任何上传内容。文件夹只是元数据；移动或重命名文件夹不会改变磁盘上的文件位置。

### Agent 清单

`INDEX.json` 是面向 Agent 的投递箱视图。它会在文件和文件夹变化后重建，其中两个顶层字段可帮助客户端判断自己读到的是哪一版：

- `schemaVersion` — 清单结构版本，当前为 `1`。
- `revision` — 每次重建都会递增的整数。

`files[]` 中的每一项保留绝对路径 `path` 和 `sha256`，并包含 `relPath`，即文件相对于 `INBOX_DIR` 的路径（例如 `files/<generated-name>`）。Agent 仍通过只读文件系统访问 `files/` 和 `INDEX.json`；清单不会引入远程或写入 API。

## 快速开始

要求：

- 原生安装需要 Node.js 24 或更高版本。
- 可通过 HTTPS 访问的 OIDC 提供方。当前测试过的登录流程是 Pocket ID Passkey、PKCE 和 OIDC 授权码流程；其他 confidential OIDC 提供方尚未测试。
- DropFetch 前面需要 TLS 反向代理；[`deploy/Caddyfile.snippet`](deploy/Caddyfile.snippet) 提供了一个最小的 Caddy 示例。
- 一个运行服务的系统用户，以及一个用于投递的目录。本地试用时可以是任意可写目录；生产环境建议使用服务示例中的专用用户。
- 容器路径：需要 Linux 宿主机以及 Docker Engine、Docker Compose v2；宿主机不需要 Node.js，TLS 反向代理必须运行在同一台宿主机上。完整步骤见 [Docker 文档](docs/DOCKER.zh-CN.md)。

### 1. 安装

```sh
git clone https://github.com/stlin256/DropFetch.git
cd DropFetch
npm ci --ignore-scripts
```

### 2. 配置

```sh
cp deploy/dropfetch.env.example .env
$EDITOR .env
```

本地试用时先把 `DATA_DIR` 和 `INBOX_DIR` 指向可写目录；服务示例使用 `/var/lib/dropfetch` 和 `/srv/dropfetch`。

至少需要填写：

```dotenv
PUBLIC_URL=https://inbox.example.com
OIDC_ISSUER=https://auth.example.com
OIDC_CLIENT_ID=...
OIDC_CLIENT_SECRET=...
ALLOWED_SUBJECTS=...
```

`PUBLIC_URL` 必须与浏览器地址栏里的 HTTPS origin 完全一致，同时也是 OIDC 回调的基础地址。`ALLOWED_SUBJECTS` 是逗号分隔的 OIDC subject 列表；名单里的所有 subject 共享同一个单用户投递箱。

`OIDC_ISSUER` 可以是带路径的 HTTPS URL，例如某提供方使用 realm 路径时的 `https://auth.example.com/realms/main`；不得包含凭据、查询参数或片段。该值必须与身份提供方的 issuer 标识完全一致，提供方发布的值带结尾斜杠时也要保留。`PUBLIC_URL` 仍然必须是精确的 HTTPS origin。当前测试过的登录流程是 Pocket ID Passkey；只有授权码流程和客户端配置兼容时，才能使用其他 confidential OIDC 提供方。

在 Pocket ID（已测试的提供方）中创建 OIDC 客户端：

- 回调地址：`https://inbox.example.com/auth/callback`
- 启用带 PKCE 的授权码流程
- 回调主机与 `PUBLIC_URL` 保持一致

### 3. 放到 HTTPS 后面

应用默认监听 `127.0.0.1:4193`，把该地址反向代理到 `$PUBLIC_URL`。Caddy 示例：

```caddyfile
inbox.example.com {
    reverse_proxy 127.0.0.1:4193
}
```

### 4. 启动

```sh
npm start
```

`start` 脚本会在 `.env` 存在时加载它。打开 `$PUBLIC_URL`，用 Passkey 登录并上传文件；`INBOX_DIR` 下的 `INDEX.json` 和文件现在就可以被 Agent 读取了。

### 作为服务运行

仓库提供加固过的 systemd 单元：[`deploy/dropfetch.service`](deploy/dropfetch.service)。它假定应用位于 `/opt/dropfetch`，服务用户为 `dropfetch`，环境文件为 `/etc/dropfetch/dropfetch.env`。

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

如果 Node 不在 `/usr/bin/node`，请调整单元文件里的 `ExecStart`。该单元会创建私有状态目录 `/var/lib/dropfetch`，并允许写入 `/srv/dropfetch`；两个目录应与环境文件里的 `DATA_DIR`、`INBOX_DIR` 一致。

### 使用 Docker 运行（Linux）

仓库包含一份面向 Linux 宿主机的容器方案。镜像在本地构建（不发布预构建镜像），使用 host 网络，并由同一台宿主机上的 Caddy 或 Nginx 反向代理到 `127.0.0.1:4193`。宿主机需要 Docker Engine、Docker Compose v2 和该 TLS 反向代理，但不需要 Node.js。

Docker 与 systemd 二选一：两者都会绑定 `127.0.0.1:4193`。完整的配置、宿主机 UID/GID 映射、备份、升级和限制见 [docs/DOCKER.zh-CN.md](docs/DOCKER.zh-CN.md)。

### 给 Agent 只读权限

最简单的方式是把专用 Agent 用户加入 `dropfetch` 组：

```sh
sudo usermod -aG dropfetch <agent-user>
```

文件与 `INDEX.json` 按组可读（`0640`），`files/` 允许组内用户进入；`.incoming/` 和 `.trash/` 仍然只有服务账户可访问。新加入组的 Agent 用户需要重新登录一次才能获得组权限。如果 Agent 不能加入服务组，就给 `/srv/dropfetch`、`files/`、`INDEX.json` 和 `README.txt` 配置等价的只读 ACL；不要开放 `.incoming/` 或 `.trash/`。

## 配置

| 变量 | 必填 | 默认 | 用途 |
| --- | --- | --- | --- |
| `PUBLIC_URL` | 是 | — | 公网 UI 与 OIDC 回调的精确 HTTPS origin |
| `OIDC_ISSUER` | 是 | — | OIDC 提供方的 issuer URL；可以带路径，但不能包含凭据、查询参数或片段（已用 Pocket ID 测试） |
| `OIDC_CLIENT_ID` | 是 | — | OIDC 客户端 ID |
| `OIDC_CLIENT_SECRET` | 是 | — | OIDC 客户端密钥 |
| `ALLOWED_SUBJECTS` | 是 | — | 逗号分隔、允许登录的 OIDC subject |
| `LISTEN_HOST` | 否 | `127.0.0.1` | 监听的回环或私网 IPv4 地址 |
| `LISTEN_PORT` | 否 | `4193` | 应用端口 |
| `TRUSTED_PROXY_IP` | 条件 | — | 反向代理的私网 IPv4；`LISTEN_HOST` 不是回环时必填 |
| `DATA_DIR` | 是 | — | 存放 `inbox.sqlite` 的目录 |
| `INBOX_DIR` | 是 | — | 存放 `files/`、`.incoming/`、`.trash/`、`INDEX.json` 的目录 |
| `MAX_FILE_MIB` | 否 | `4096` | 单文件大小上限 |
| `MAX_TOTAL_GIB` | 否 | `30` | 活动文件加回收站的总额度 |
| `CHUNK_MIB` | 否 | `8` | 上传分块大小 |
| `MAX_FILE_COUNT` | 否 | `5000` | 活动文件加回收站的文件数量上限 |
| `SESSION_MAX_DAYS` | 否 | `30` | 会话最长有效期 |
| `SESSION_IDLE_DAYS` | 否 | `14` | 会话闲置超时 |
| `PARTIAL_TTL_HOURS` | 否 | `24` | 未完成上传的清理时间 |

更多限制见 [`src/config.mjs`](src/config.mjs)。不要提交 `.env` 或生产环境文件。

## 安全模型

- **身份认证**完全交给 OIDC 提供方。DropFetch 校验 ID Token 与 subject 白名单，使用服务端会话，并使用带 `Secure`、`HttpOnly`、`SameSite=Lax` 的 `__Host-` Cookie。
- **请求**的 Host 必须与 `PUBLIC_URL` 匹配；会改变状态的 API 请求必须携带配置的 `Origin`。响应带严格 CSP、`X-Frame-Options: DENY`、`nosniff` 和 `Cache-Control: no-store`。
- **分享链接**使用随机令牌，数据库只保存哈希。带密码的分享使用 scrypt 哈希、带 CSRF 保护的解锁表单、短期 grant Cookie、按分享生效的限速，以及在异步校验前原子预占名额的失败次数限制器；锁定期结束后只允许一个并发试探，成功解锁会清除计数。下载次数和速率限制按整个分享累计；下载次数上限是使用约定，不是访问控制。
- **文件夹分享是实时的。** 分享创建后移入该文件夹的文件，也会通过该链接变得可见。每次请求都会重新检查目标文件夹和分享范围。
- **上传内容是数据。** DropFetch 不执行、解析或渲染上传内容；下载始终以 `application/octet-stream` 附件返回。没有病毒扫描或内容消毒。
- **单所有者边界。** 允许列表里的所有 subject 共享同一个投递箱，没有按 subject 的租户隔离。一个信任边界对应一个实例。
- **静态数据。** 文件依赖主机文件系统权限保护，而不是应用层加密；如果需要更强保护，请使用磁盘加密和备份。
- **它不是网络边界。** 请放在 HTTPS 后面，限制可访问源站的人群，并把 OIDC 密钥和环境文件保存在版本控制之外。

安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 运维

- **启动对账：** 服务启动时会比较 SQLite 与目录树。它从 `.incoming/` 清理孤儿分片文件，删除分片已丢失的待续传记录，并把落在错误活动/回收站位置上的已完成文件移回 SQLite 记录的位置。发生清理、移动或发现丢失文件时，会记录一条名为 `startup_reconciled` 的 JSON 日志并给出计数；丢失的已完成文件只在日志中计数，不会被重建。这是一次针对性检查，不是通用修复工具。
- **下载范围：** 自有文件与分享下载都支持 HTTP Range，并返回 `Accept-Ranges: bytes`。对于分享，不带有效续传授权的 GET 按原有规则计数，并收到该文件的短期签名续传 Cookie；之后携带该授权继续请求字节范围的请求不额外消耗下载次数。重新开始一次完整下载，或不带该授权的范围请求，会再次计数。
- **会话：** 使用 `src/admin.mjs` 查看、撤销单个或全部会话：

  ```sh
  node --env-file=/etc/dropfetch/dropfetch.env /opt/dropfetch/src/admin.mjs list
  node --env-file=/etc/dropfetch/dropfetch.env /opt/dropfetch/src/admin.mjs revoke <session-id>
  node --env-file=/etc/dropfetch/dropfetch.env /opt/dropfetch/src/admin.mjs revoke-all
  ```

- **备份：** 备份计划应包含 `INBOX_DIR/files/`、`INBOX_DIR/INDEX.json` 和 `DATA_DIR/inbox.sqlite`。为了得到一致的 SQLite 备份，请先停止服务，或使用 `sqlite3 ... ".backup ..."`。生成的 `INDEX.json` 可以从数据库重建。
- **清理：** 回收站和过期分享记录不会自动清理；不需要时请清空回收站或撤销分享。回收站仍计入存储空间和文件数量上限。

## 开发

```sh
npm ci --ignore-scripts
npm test
```

测试使用 Node 内置测试运行器（当前 33 项测试），覆盖认证边界、Host/Origin 校验、CSRF、配额与大小限制、上传断点续传与续传身份、虚拟文件夹、回收站成组恢复、分享范围与撤销、可选密码、下载次数上限、Range 下载、分享密码限流并发、启动对账、OIDC issuer 路径、清单版本化，以及限速与密码失败限制。

```text
src/          Node 服务、认证、存储与业务逻辑
public/       浏览器 UI（原生 JavaScript/CSS）
test/         Node 测试套件
deploy/       systemd 单元、环境变量示例与 Caddy 片段
docs/         Logo、README 截图与 Docker 文档
Dockerfile    面向 Linux host 网络方案的容器镜像
compose.yaml  该方案的 Docker Compose 配置
CHANGELOG.md  版本说明
```

界面目前为简体中文；服务端 API 和文档不绑定特定 Agent 运行时。

## 许可证

MIT，见 [LICENSE](LICENSE)。

使用 [Node.js](https://nodejs.org) 与 [openid-client](https://github.com/panva/openid-client) 构建；Passkey 登录由 [Pocket ID](https://github.com/stonith404/pocket-id) 提供。
