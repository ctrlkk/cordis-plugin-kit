# Cordis OneBot · DeepSeek Harness

把 QQ 私聊和群聊接入 DSH 的默认模型。内置模式管理 SnowLuma 和本机 QQ 的启动，并接入 OneBot；获得 SnowLuma 著作权人的书面授权后，可以启用自动下载和校验。已有正向 WebSocket 网关的用户可以选外置模式。

这是 [Cordis Plugin Kit](https://github.com/ctrlkk/cordis-plugin-kit) 的独立 DSH 插件。源码、问题反馈和带 WebUI 的完整版工作台在同一个仓库。

## 安装

首版对应 **DSH `0.2.2-rc.5`、Node.js ≥ 24.9**。先配置一个可用的 DSH 默认模型。桌面应用使用 `desktop` profile；浏览器里的 `dsh web` 使用 `web` profile，两者的已安装插件列表独立。

从源码试装：在仓库根目录执行 `pnpm install`，再进入 `plugins/onebot/dsh`：

```sh
pnpm pack
dsh plugin --profile web add ./dsh-cordis-onebot-0.2.3.tgz
```

使用桌面版时，先完全退出桌面应用，再执行 `dsh plugin --profile desktop add ./dsh-cordis-onebot-0.2.3.tgz`，然后重新打开。

包已预编译，安装时无需构建。发布到 npm 后，安装命令为 `dsh plugin --profile web add dsh-cordis-onebot`。

## 在 DSH 内配置

打开 **插件 → 已安装 → Cordis OneBot**，配置表单就在插件详情页。这里可以启用渠道、切换连接模式、设置机器人 QQ 号和私聊／群聊白名单。改动在点击「保存配置」后生效；「配置已启用」表示已保存启用设置，不代表网关已连通。若未出现表单，确认插件包及其 `cordis-onebot` 组件已启用。

内置模式可在页面中查看并确认 SnowLuma 协议，手动安装目录也会显示在页面上。外置模式先保存连接模式和 WebSocket 地址，再在同一页保存令牌：DSH 凭据服务保存令牌，页面只显示是否已配置。设置 `CORDIS_ONEBOT_TOKEN` 环境变量的方式仍可用。

下文的 YAML 示例可用于手动配置。

## 内置 SnowLuma

需要本机已安装 QQ NT，并能打开 QQ 登录窗口。发行包支持 Windows x64、Linux x64/ARM64；仅有 WSL 的 DSH 进程无法启动 Windows 里的 QQ。插件默认关闭，不下载或启动任何程序。

1. 阅读 SnowLuma `v2.4.2` 的 [EULA](https://github.com/TomyJan/SnowLuma/blob/v2.4.2/EULA.md) 和[隐私政策](https://github.com/TomyJan/SnowLuma/blob/v2.4.2/PRIVACY.md)。SnowLuma 是非官方 QQ 工具。
2. 同意后，在当前 profile 的 `cordis.patch.yml`（桌面版默认 `~/.dsh/profiles/desktop/cordis.patch.yml`，Web 版默认 `~/.dsh/profiles/web/cordis.patch.yml`）加入以下配置。QQ 号和群号请保留引号。已有 `id: cordis-onebot` 的话，编辑原条目。

   ```yaml
   - id: cordis-onebot
     config:
       enabled: true
       mode: builtin
       accept_agreement: true
       qq_id: "123456789"      # 可选：要求扫码登录的账号与此一致
       private_chats: ["234567890"]
       groups: ["345678901"]
   ```

3. 从 [SnowLuma 社区镜像](https://github.com/TomyJan/SnowLuma/releases/tag/v2.4.2) 手动下载对应平台的 `v2.4.2` 发行包。解压到当前 profile 的 `cordis-onebot/snowluma/v2.4.2/`，使 `index.mjs` 和 `native/` 直接位于此目录下。  
   [EULA §5.4](https://github.com/TomyJan/SnowLuma/blob/v2.4.2/EULA.md) 要求自动化部署需事先取得著作权人的书面授权。已有授权时，可在上述 `config` 增加 `download_snowluma: true`，让插件在首次启动时下载固定版本的 Lite 包，并用内置 SHA-256 校验后安装。
4. 重启桌面应用或运行 `dsh web`，在插件启动的 QQ 窗口完成登录。随后可以在允许的群里 `@` 机器人，或从白名单账号发私聊。Web 模式下，终端会显示 `[cordis-onebot] OneBot 已连接`。

运行数据保存在 `cordis-onebot/runtime/`。内置 OneBot 和 SnowLuma 管理端只监听本机，插件自动配置令牌。停用插件会断开网关并停止它管理的 SnowLuma 工作进程；QQ 客户端仍由用户管理。

## 外置 OneBot

在启动 DSH 的进程环境里设置 `CORDIS_ONEBOT_TOKEN`，再使用外置模式配置。`ws_url` 不带令牌或查询参数；跨主机部署建议使用 `wss://`。

```yaml
- id: cordis-onebot
  config:
    enabled: true
    mode: external
    ws_url: "ws://127.0.0.1:3001/"
    private_chats: ["234567890"]
    groups: ["345678901"]
```

两种模式下，白名单留空意味着不回复该类消息。首版收发纯文本；私聊和群聊分别保留短期上下文，同一群内共享上下文。被接收的文字会发送给 DSH 默认模型，用于生成回复。QQ 会话不挂载 DSH 工具，也不会创建网页侧边栏会话。重启或重载插件会清空内存中的上下文。
