# Cordis Plugin Kit

[![License: AGPL-3.0-or-later](https://img.shields.io/badge/License-AGPL--3.0--or--later-2563EB?style=flat)](LICENSE) [![Cordis](https://img.shields.io/badge/Cordis-4.1.0-7C3AED?style=flat)](https://github.com/deepseek-ai/cordis) [![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.22.0-5FA04E?style=flat&logo=nodedotjs&logoColor=white)](https://nodejs.org) [![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6?style=flat&logo=typescript&logoColor=white)](https://www.typescriptlang.org) [![Checked with Biome](https://img.shields.io/badge/Checked_with-Biome-60a5fa?style=flat&logo=biome)](https://biomejs.dev)

插件化的 IM 机器人工作台。

宿主负责发现、装载、启停插件，并在浏览器里提供一个可插拔的 WebUI；渠道插件把 QQ / 微信的消息统一成一份契约，消息调度插件按会话收集并防抖合并，最后交给 Agent 插件生成回复。整个链路上的能力（工具、上下文、输出语法）都通过注册表开放给插件，互不直接依赖。

## 特性

- **插件即文件夹**：一个插件是一个目录，宿主扫描 `plugin.json` 清单，自动完成构建、装载、启停与资源回收；后端、前端两侧都可以单独省略。
- **运行时可管理**：WebUI 里可以启用、停用、重载任意插件，停用即撤销它的 API、路由与前端资源；状态通过 SSE 实时推送到浏览器。
- **契约分层清晰**：`message-contract` 只定义渠道、调度与 Agent 之间的数据结构，不认识任何一方的具体实现；`message-kit` 提供回复拆分、Markdown 解析、媒体处理等内核能力。
- **扩展点开放**：Agent 工具（`agentTools`）、Agent 能力（`agentCapabilities`，含系统段落、尾部快照、输出语法、片段解析）、工作区（`workspace`）都可以由插件注册。
- **开发体验完整**：源码模式下 Vite 直接加载插件前后端，改代码即时生效；产物模式下 esbuild 打包、原子发布，热更新不影响正在运行的页面。

## 架构

```mermaid
flowchart TD
  browser["浏览器"]

  subgraph host["cordis-server（宿主）"]
    lifecycle["插件宿主：扫描 / 装载 / 启停 / 撤销 API 与资源"]
    hono["Hono 路由：/api/plugins · /api/events · /api/live"]
  end

  dispatch["message-dispatch（调度）：按会话收集防抖 · 能力片段转渠道原语"]
  channels["各渠道插件（onebot / weixin / qqbot）：消息 → UnifiedInbound"]
  agent["pi-agent（Agent）：模型 · 角色提示词 · 工作区"]
  tools["工具类插件（web-tools / jm-tools / pixiv-tools…）"]

  browser -->|"/api/plugins/:id/* · /api/live (SSE)"| host
  host -->|"provide / inject"| dispatch
  host -->|"ctx.webui.register(id, app)"| channels
  dispatch -->|"Agent.run(AgentRunInput)"| agent
  tools -.->|"agentTools / agentCapabilities"| agent
```

数据流：**渠道入站 → 统一消息 → 会话队列 → Agent → 回复分组 → 渠道原语 → 原路发出**。

业务插件的私有样式使用 CSS Modules。组件从 `./style.module.css?plugin` 默认导入类名映射，前端入口用 `export { styles } from "./style.module.css?plugin"` 让样式随插件启停。开发与生产都按插件 ID 和文件路径生成类名；主题变量和公共组件样式由 `cordis-ui` 提供。覆盖公共类时，把 `:global(.公共类名)` 放在本地类的作用范围内。

## 目录结构

```
apps/
  cordis-server/          宿主：插件宿主、Hono API、生产入口与开发入口
  cordis-web/             WebUI 应用壳（Vite），根插件由 CORDIS_WEBUI_PLUGIN 指定
packages/
  plugin-sdk/             插件 SDK：host / client / protocol / ui / react / artifacts
  message-contract/       渠道 → 调度 → Agent 之间的契约（纯类型，无运行时依赖）
  message-kit/            内核能力：回复拆分、Markdown、媒体、工作区、指令
  ui/                     cordis-ui 组件库（宿主壳与插件共用）
  json-config/            插件配置读写（Zod 校验 + 原子写入）
  utils/                  通用工具：下载、路径、进程、WebSocket
  onebot/ qqbot/ weixin/  各渠道客户端
  snowluma/               SnowLuma 发行包下载与进程管理（OneBot 内置模式）
plugins/
  <id>/
    plugin.json           插件清单
    server/src/backend.ts 后端入口
    client/src/frontend.tsx 前端入口
    shared/               前后端共用的类型与常量
```

## 环境要求

- Node.js >= 24.22.0（`.node-version` 锁定 24.22.2）
- pnpm 12.16.1（`packageManager` 字段声明）

## 快速开始

```bash
pnpm install

# 开发：同时启动 WebUI（5178）与后端（5179），Vite 代理 /api 与 /plugins 到后端
pnpm dev

# 只启动其中一端
pnpm dev:web
pnpm dev:server
```

生产构建与运行：

```bash
pnpm build     # 构建 UI、SDK、Web 应用壳、宿主与全部插件产物
pnpm start     # 单进程同时提供 WebUI 与 API，默认监听 5178
```

启动后打开 <http://127.0.0.1:5178>，在「总览」页可以启用、停用、重载插件。

## DeepSeek Harness 插件

[Cordis 以图搜图](plugins/reverse-image-tools/dsh/README.md) 可以单独安装到 DSH Web，为会话提供相似图片和来源网页查询。DSH 插件与工作台共用豆包搜索实现；如果想把搜图接进 QQ / 微信，可以部署上面的工作台。

[Cordis OneBot](plugins/onebot/dsh/README.md) 把 QQ 私聊和群聊接入 DSH 默认模型，能管理内置 SnowLuma 的启动，也可以直连已有的 OneBot 服务。获得 SnowLuma 书面授权后可启用自动下载和校验。

## 部署

仓库自带 `ecosystem.config.cjs`，用 [PM2](https://pm2.keymetrics.io/) 托管：

```bash
pnpm build
pm2 start ecosystem.config.cjs
```

进程会加载 `.env`（`--env-file-if-exists`）、启用出站代理与 source map，并在收到 `SIGINT` / `SIGTERM` 时优雅关闭、按逆序停用全部插件。
