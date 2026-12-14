<p align="center">
  <img src="assets/social-1280x640.png" alt="dsh-vision-bridge — give a text-only model eyes" width="820">
</p>

# dsh-vision-bridge

让**纯文本模型**在 DeepSeek Harness（DSH）里按需「看图」的插件。

用户发的图仍然以缩略图留在对话里；模型在请求里看到的是一段带附件引用的占位文字；当模型调用 `read_image` 时，插件读取附件字节、交给本机（或任意 OpenAI 兼容）视觉模型，把**文字描述**作为工具结果返回——描述出现在思维链里，而不是把图直接塞给纯文本后端。

```
用户发图 → 消息保留 image 块（GUI 缩略图）
        → 请求边界把 image 块换成占位文字（含 attachment id 与 read_image 指引）
        → 模型调用 read_image("attachment:sha256:…")
        → per-agent read_image 变体读取附件 → 调用视觉模型 → 返回中文描述
```

## 安装

要求 DSH `0.3.0-alpha.1` 及以上 0.3.x（见 `engines.dsh`）。

在 DSH 主界面打开 **插件 → 添加插件**，在输入框里填下面任意一种：

**npm 包（推荐）**

```
@wangpinlan/dsh-vision-bridge
```

命令行等价写法：

```bash
dsh plugin --profile web add @wangpinlan/dsh-vision-bridge
```

**GitHub 仓库地址**

```
https://github.com/Wangpinglan/dsh-vision-bridge
```

也接受 `github:Wangpinglan/dsh-vision-bridge` 或 `git+https://github.com/Wangpinglan/dsh-vision-bridge.git`；想跟某个分支/提交时用这种方式。

**本地目录**（开发 / 自用）

```
/absolute/path/to/dsh-vision-bridge
```

必须是绝对路径，也可以加 `file:` 前缀。相对路径会被拒绝。

也可以把仓库地址直接发给 DSH 里的 Agent，说一句「装这个插件」：

```
https://github.com/Wangpinglan/dsh-vision-bridge
```

Agent 会调用 `plugin_manager` 的 `install_bundle` 完成安装（它会自己把地址转成 `git+https://...` 的安装 spec），装完还能顺手帮你启用、拉取模型和填配置。

**包名**

本插件已发布到 npm：`@wangpinlan/dsh-vision-bridge`（当前版本 0.1.0），可直接用 `dsh plugin add` 安装；上面的 Git 地址与本地目录用于开发或未发布版本。

安装完成后，到 **插件 → 视觉桥接** 启用，并按下一节填写配置。

> 对话框下方可以切换安装源（例如「中国大陆镜像源」）。如果拉取超时，先换一个源再试。

## 配置

安装后默认是 **inert** 的（`baseUrl`/`model` 为空，不安装任何监听器）。在插件详情页填写：

| 键 | 说明 |
| --- | --- |
| `baseUrl` | 视觉模型的 OpenAI 兼容基址，例如 `http://127.0.0.1:8080/v1` |
| `model` | 视觉模型名，例如 `qwen3-vl-4b`；填好 `baseUrl` 后可点「从端点拉取模型」自动列出候选 |
| `apiKey` | 可选；本地 llama-server 通常留空 |
| `prompt` | 可选；**默认提示词**。模型调用 `read_image` 时可传 `prompt` 参数按场景覆盖（如「只读文字」「检查布局」「描述主体」）；模型没传时用这里的默认值，并附上用户当前的问题 |
| `maxTokens` | 单张图描述的最大 token 数，默认 640 |
| `providers` | 需要桥接的 provider 列表，例如 `strata` |

**`providers` 很关键**：DSH 的 GUI 在 `hasImage` 时会检查当前路由的 `inputModalities`，声明不含 `image` 就拒绝上传。所以目标路由通常仍要声明 `input: [text, image]`（让 GUI 放行），再由本插件在请求边界把图换成文字。`providers` 留空时，插件只桥接「声明明确不含 image」的路由。

## 视觉模型

任意 OpenAI 兼容的视觉服务都行，推荐本地 llama.cpp + Qwen3-VL-4B。本仓库不附带模型与启动脚本；llama-server 的典型参数是：

```bash
llama-server -m Qwen3-VL-4B-Instruct-IQ4_XS.gguf --mmproj mmproj-F16.gguf \
  --host 0.0.0.0 --port 8080 -ngl 99 -c 4096 --jinja --alias qwen3-vl-4b
```

把 `providers` 设为你实际使用的文本模型 provider（例如 `strata`）。

读图场景不需要长上下文：每次请求只有一条指令 + 一张图 + 最多几百 token 输出，`CTX=2048~4096` 足够，长上下文留给文本模型。

## 已知限制

- **模型切换后需要再发一轮**：变体在 agent 创建或下一次 `pre-step` 安装，而本步工具列表在此之前已捕获。
- **视觉服务不在线时** `read_image` 返回错误（不会静默降级）。
- **请求边界改写**通过包装 `llm.prepareCall()` 实现；与其它同样改写请求的插件叠加时行为取决于注册顺序。
- **依赖宿主内部 API**：`agent.ctx.tools`、`systemPrompt.section`、`llm.prepareCall`、settings 的 `volatile`/`configForms`。DSH 升级后请按版本验证。

## 开发

```bash
npm test          # node --test，覆盖 lib/pure.js
npm pack --dry-run
```

目录结构：

| 文件 | 作用 |
| --- | --- |
| `index.js` | Host 半：请求边界、per-agent 工具、系统提示 |
| `lib/pure.js` | 纯函数（可单测） |
| `client.js` | 浏览器半：插件详情页配置表单 |
| `cordis.patch.yml` | bundle 行声明 |
| `locale/`、`docs/`、`icon.svg` | 展示资源 |

## Contributors

- Wangpinglan
- DeepSeek

## License

MIT
