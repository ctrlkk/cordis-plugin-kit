# Cordis 以图搜图 · DeepSeek Harness

给 DeepSeek Harness 增加 `reverse_image_search` 工具：提供公网图片直链，返回相似图片和来源网页链接，方便进一步核对出处。它使用火山引擎豆包搜索 Global 版的视觉搜索，不保证找到原图或最早发布页。

这是 [Cordis Plugin Kit](https://github.com/ctrlkk/cordis-plugin-kit) 的独立 DSH 插件，由社区维护。**想在 QQ 或微信中使用同一套搜图能力？** 主仓库提供可独立部署的机器人工作台。

## 安装与使用

目标环境：**DSH `0.2.2-rc.5`、Web profile、Node.js ≥ 24.9**。你还需要在火山引擎联网搜索控制台创建可使用豆包搜索 Global 版的 API Key；API 调用可能产生费用。

发布到 npm 后，可使用以下命令安装：

```sh
dsh plugin --profile web add dsh-cordis-image-search
```

在启动 DSH 的终端中设置 `DOUBAO_SEARCH_API_KEY`，然后重新启动 DSH Web。Bash 可以用以下方式输入 Key：

```bash
read -rs -p 'Doubao Search API Key: ' DOUBAO_SEARCH_API_KEY
export DOUBAO_SEARCH_API_KEY
dsh web
```

PowerShell 7.2+：

```powershell
$env:DOUBAO_SEARCH_API_KEY = Read-Host -MaskInput 'Doubao Search API Key'
dsh web
```

在配置好模型的 DSH 会话中试一句：

> 用 `reverse_image_search` 搜这张图，给我三个可能的来源网页：https://upload.wikimedia.org/wikipedia/commons/9/9a/Gull_portrait_ca_usa.jpg

首版仅支持无需登录的公网 HTTP(S) 图片直链。图片 URL 会发给火山引擎豆包搜索服务；本地路径和 DSH 附件暂不支持。

## 从源码打包

在仓库根目录执行 `pnpm install`，再进入 `plugins/reverse-image-tools/dsh`：

```sh
pnpm pack
dsh plugin --profile web add ./dsh-cordis-image-search-0.1.0.tgz
```

打包时会编译独立的 DSH 入口并将共享搜索逻辑打入产物，用户安装 tarball 或 npm 包时无需构建。源码与问题反馈都在 [Cordis Plugin Kit](https://github.com/ctrlkk/cordis-plugin-kit)。
