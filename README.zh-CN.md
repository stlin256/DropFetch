<p align="center">
  <img src="docs/assets/logo.svg" width="88" height="88" alt="DropFetch 图标">
</p>

<h1 align="center">DropFetch</h1>

<p align="center">
  <strong>把文件放进来，让 Agent 自己来取。</strong><br>
  给 AI Agent 的私有文件投递箱，使用 Passkey 保护。
</p>

<p align="center">
  <a href="https://github.com/stlin256/DropFetch/actions/workflows/test.yml"><img src="https://img.shields.io/github/actions/workflow/status/stlin256/DropFetch/test.yml?branch=main&style=flat-square&label=tests" alt="测试"></a>
  <img src="https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24+">
  <img src="https://img.shields.io/badge/Passkey-WebAuthn-4D6BFE?style=flat-square" alt="Passkey / WebAuthn">
  <a href="docs/DOCKER.zh-CN.md"><img src="https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose"></a>
  <img src="https://img.shields.io/badge/Self--hosted-2EA44F?style=flat-square" alt="自托管">
  <img src="https://img.shields.io/badge/License-MIT-yellow?style=flat-square" alt="MIT 许可证">
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <strong>简体中文</strong> ·
  <a href="docs/USAGE.zh-CN.md">设置与运维</a>
</p>

---

<p align="center">
  <img src="docs/assets/hero.png" width="100%" alt="浏览器中的 DropFetch 文件投递箱，显示文件夹、文件和分享操作">
</p>

**DropFetch** 是文件与 AI Agent 之间最短的那段路。人这一侧是一个安静、由 Passkey 保护的文件管理器；Agent 那一侧是一个平铺目录和一份带版本号的 `INDEX.json`，用普通的文件系统权限即可读取。没有云盘，没有 Agent SDK，也没有需要自己搭建的集成。

<p align="center">
  <em>不是 Agent 运行时，不是云盘，只是一次交接。</em>
</p>

## 为什么是 DropFetch

把一个文件交给 Agent，难点通常不在 Agent，而在于把文件放到它看得到的地方，同时不把这件事变成云同步项目或自写 API。DropFetch 负责的正是这次交接。

- **Passkey 守门。** 通过 OIDC 使用 Passkey 登录，参考配置是 Pocket ID；只有显式允许的 subject 才能进入，会话保存在服务端，应用不保存本地密码。
- **传得过去，也续得上。** 分块上传在刷新或断网后继续，续传前会校验源文件身份；自己的文件和分享链接中的大文件下载也可以续传。
- **像一个真正的文件管理器。** 多级文件夹、重命名与移动、按整组恢复的回收站，以及明确的永久删除。
- **分享有边界。** 可添加提取密码、1 小时到 90 天有效期、下载次数上限和下载限速；明文链接只展示一次，可随时撤销。
- **为 Agent 而设计。** 平铺的 `files/` 目录与带版本号的 `INDEX.json`，包含校验和与文件夹元数据。Agent 只需要读权限：没有 SDK、没有 API 客户端、没有遥测。
- **小到可以自己掌控。** Node.js 24、内置 SQLite、原生 JavaScript/CSS，只有一个运行时依赖。没有前端构建步骤，没有第二个服务，并同时提供加固过的 systemd 单元与 Docker 方案。

## 界面

界面保持克制。以下画面来自演示投递箱；当前界面为简体中文。

<p align="center">
  <img src="docs/assets/screens.png" width="100%" alt="DropFetch 分享弹窗、分享管理与回收站">
</p>
<p align="center">
  <sub>分享控制、分享管理与回收站。</sub>
</p>

<p align="center">
  <img src="docs/assets/mobile.png" width="270" alt="DropFetch 手机浏览器界面">
</p>
<p align="center">
  <sub>同一套投递箱，从手机也能操作。</sub>
</p>

## 工作方式

<p align="center">
  <img src="docs/assets/architecture.png" width="100%" alt="浏览器上传到 DropFetch，DropFetch 写出 files 和 INDEX.json，本地 AI Agent 以只读方式读取">
</p>

DropFetch 有意把两侧分开。

- **浏览器只与 DropFetch 通信。** 登录、上传、文件夹和分享都在同一个 HTTPS 入口之后；浏览器完全不知道 Agent 的存在。
- **磁盘就是契约。** 最终文件平铺保存在 `files/`；文件夹、名称和回收站存在 SQLite 中，每次变化都会重写一份带版本号的 `INDEX.json`，其中包含校验和、大小和虚拟文件夹路径。
- **Agent 读取本地文件。** 它只需要 `files/` 与 `INDEX.json` 的只读权限，不需要 DropFetch 会话或 API 客户端。移动文件夹只改变元数据，不改变物理路径。

完整的清单约定与运维说明见[设置与运维](docs/USAGE.zh-CN.md#agent-清单)。

## 安全

DropFetch 适合保存你不愿放进公开存储桶的文件。默认配置偏保守：

- **身份交给你的提供方。** DropFetch 校验 ID Token 与显式 subject 白名单，会话保存在服务端，并使用安全、HttpOnly 的 Cookie。分享密码使用 scrypt 哈希，分享令牌只保存哈希。
- **请求在入口就被检查。** 会改变状态的请求有 Host 与 Origin 校验；浏览器侧有严格的 CSP、禁止嵌入、禁止 MIME 嗅探和不缓存等响应头。
- **分享是有边界的。** 有效期、下载次数上限和下载限速让链接保持克制。下载上限是使用约定，不是防转发系统。
- **上传内容始终是数据。** DropFetch 不执行、不解析也不渲染上传内容；下载一律作为附件。没有内置病毒扫描，也没有应用层静态加密。
- **单所有者、单个信任边界。** 所有被允许的 subject 共享同一个投递箱。每个信任边界运行一个实例，并保护宿主机文件系统。

完整的[安全模型](docs/USAGE.zh-CN.md#安全模型)与 [SECURITY.md](SECURITY.md) 说明更多细节和漏洞报告方式。

## 开始使用

DropFetch 自托管、采用 MIT 许可，并且小到可以自己掌控。从设置指南开始，或直接使用 Docker 方案。

<p align="center">
  <a href="docs/USAGE.zh-CN.md"><img src="https://img.shields.io/badge/Setup%20%26%20operations-1677ff?style=for-the-badge" alt="设置与运维"></a>
  <a href="docs/DOCKER.zh-CN.md"><img src="https://img.shields.io/badge/Docker%20guide-2496ED?style=for-the-badge&logo=docker&logoColor=white" alt="Docker 指南"></a>
  <a href="https://github.com/stlin256/DropFetch/releases"><img src="https://img.shields.io/badge/Releases-6E7781?style=for-the-badge" alt="版本发布"></a>
</p>

<p align="center">
  <a href="docs/USAGE.zh-CN.md#agent-清单">Agent 清单</a> ·
  <a href="docs/USAGE.md">English setup</a> ·
  <a href="docs/DOCKER.md">English Docker guide</a> ·
  <a href="SECURITY.md">安全策略</a> ·
  <a href="CHANGELOG.md">更新日志</a>
</p>

<p align="center">
  <sub><a href="LICENSE">MIT 许可</a> · 使用 <a href="https://nodejs.org">Node.js</a> 与 <a href="https://github.com/panva/openid-client">openid-client</a> 构建 · 参考 Passkey 提供方：<a href="https://github.com/stonith404/pocket-id">Pocket ID</a></sub>
</p>
