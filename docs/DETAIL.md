# 视觉桥接（Vision bridge）

让**纯文本模型路由**获得「看」图的能力，并且是**模型主动调用工具**式的读图：

- 用户发的图仍然以缩略图留在消息里（GUI 可点开大图）；
- 纯文本模型在请求里看到的是 DSH 内置的图像占位符；
- 模型调用 `read_image` 时，由本机（或任意 OpenAI 兼容）视觉模型生成文字描述，
  描述出现在工具结果／思维链里。

## 工作原理

1. **不改写会话事件**。用户消息里的 `image` 块原样落盘，前端照常渲染缩略图。
2. **请求侧使用 DSH 内置的 text-only 降级**。当路由声明的 `input` 明确不含
   `image` 时，`LlmRuntime` 会把图像块投影成
   `[image omitted because this model accepts text only; attachment sha256:XXXXXXXX]`
   占位文字，纯文本后端永远收不到图像块。
3. **插件给纯文本路由的 agent 安装 `read_image` 变体**。在 `agent/created` 时
   判定路由声明的输入模态；只有「明确不含 image」的路由才会在 agent scope 注册
   同名工具，遮蔽内置的 `read_image`。变体读取附件字节并调用视觉模型，把文字
   描述作为工具结果返回；内置工具那条「路由必须支持图像」的门控因此不适用。
4. **系统提示注入读图约定**，告诉模型占位符意味着有一张可读的图，以及
   `read_image` 的 `file_path` 该传什么。

多模态路由（例如声明了 `image` 的 deepseek 模型）不会被安装变体，原生视觉能力
完全不受影响。

## 调用约定

模型看到占位符后应调用：

```json
{ "file_path": "attachment:sha256:XXXXXXXX" }
```

`XXXXXXXX` 是占位符里的摘要前缀（完整 64 位也可以）。变体也接受：

- `sha256:XXXXXXXX`
- 附件内容寻址对象路径 `~/.dsh/attachments/v1/objects/<xx>/<sha256>`
- 普通图片文件路径（PNG/JPEG/WebP/GIF）

## 配置

| 键 | 说明 |
| --- | --- |
| `baseUrl` | 视觉模型的 OpenAI 兼容 API 基址，例如 `http://127.0.0.1:8080/v1` |
| `model` | 视觉模型名，例如 `qwen3-vl-4b` |
| `apiKey` | 可选；本地 llama-server 通常留空 |
| `prompt` | 可选；自定义转述指令，留空用内置默认 |
| `maxTokens` | 单张图片描述的最大 token 数，默认 384 |
| `providers` | 只对这些 provider 生效；留空表示按路由声明的输入模态自动判定 |

安装后可在 Web 的 **Plugins 页 → 视觉桥接** 的插件行点「配置」直接编辑以上字段；
表单写入 profile 的设置文档，保存后按 Host 的配置重载生效。`baseUrl` 或 `model`
为空时插件处于 inert 状态：不注册任何监听器或提示段。

## 开关

bundle 的 **enabled** 状态即总开关：禁用时 `apply` 不运行，系统提示与 `read_image`
变体一并撤回，会话立即恢复原生行为。无需重启。
