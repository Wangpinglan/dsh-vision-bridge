/**
 * dsh-vision-bridge — 让纯文本模型「主动看见」图片。
 *
 * v4 架构（请求边界改写 + per-agent read_image 变体）：
 *
 *  1. **不改写会话事件**。用户消息里的 image 块原样落盘，GUI 仍渲染缩略图。
 *  2. **GUI 上传不受限**。路由仍声明 `input: [text, image]`（否则
 *     `session-controller` 的图片准入会以 `MODEL_DOES_NOT_SUPPORT_IMAGES`
 *     拒绝上传）。桥接与否由插件配置决定，而不是路由声明。
 *  3. **请求边界改写**：包装 `llm.prepareCall()`，对命中 `providers` 名单
 *     （或声明为 text-only）的路由，在 `preparedCall.stream()` 交给 adapter
 *     之前把每个 image 块换成一段占位文字（带完整 attachment id 与调用指引）。
 *     纯文本后端永远收不到图像块；事件与 GUI 完全不受影响。
 *  4. **per-agent `read_image` 变体**：目标路由的 agent 创建时（以及每次
 *     pre-step 幂等补装），在 `agent.ctx` 注册同名工具。agent scope 的 own
 *     注册优先于继承的全局工具，因此变体直接遮蔽内置 `read_image`（内置那条
 *     「路由必须支持图像」的门控也因此不再适用）。变体读取附件字节 → 调用
 *     外挂 OpenAI 兼容视觉模型 → 以文字描述作为工具结果（出现在思维链里）。
 *  5. **系统提示**按 agent 注入简短约定，强化「占位符 → read_image」的用法。
 *
 * 生效范围：`config.providers` 非空时只对这些 provider 生效；为空时退化为
 * 「路由声明明确不含 image」才桥接。多模态路由（如 deepseek-flash）不受影响。
 *
 * 开关语义：bundle 的 enabled 状态即总开关；`config.baseUrl` / `model` 为空时
 * 插件 inert。
 *
 * @module @local/dsh-vision-bridge
 */
import { basename } from 'node:path'
import { access, copyFile, link, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { markAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import Schema from '@deepseek-ai/schemastery'
import {
  buildVisionInstruction,
  createLruCache,
  digestFromPath,
  replaceImagesWithPlaceholders,
  sniffMediaType,
} from './lib/pure.js'

/**
 * 未提供任何提示词时使用的默认指令：中性描述型，不预设「检查」或任何具体场景。
 * 调用方模型想指定关注点时，应通过 read_image 的 `prompt` 参数传入。
 */
const DEFAULT_PROMPT =
  '你是图像描述助手。一个看不到图的助手会拿你的描述来回答用户，请用简体中文客观、完整地描述这张图片。\n' +
  '请覆盖：1) 画面主体、布局与各部分相对位置；2) 图中出现的所有文字，逐字转写并说明大致位置；\n' +
  '3) 若下方附有用户当前的问题或目标，优先回答用户关心的部分。\n' +
  '用要点式表达，总篇幅控制在 350 字左右；信息多时优先给出最重要的 5 条，不要为求全而写成流水账。'

/**
 * 注入系统提示的读图约定。请求边界换出来的占位文字本身已带调用提示，
 * 这段系统提示用于强化「看到占位符必须先读图」的行为。
 */
const PROMPT_GUIDE =
  'Some user messages contain an image placeholder of the form ' +
  '"[image omitted because this model cannot decode images directly ... attachment sha256:XXXXXXXX]". ' +
  'That placeholder means the user attached an image you cannot see directly. ' +
  'To view its content, call the read_image tool with file_path set to ' +
  '"attachment:sha256:XXXXXXXX" (use the digest from the placeholder). The tool returns a ' +
  'detailed textual description of the image. Call read_image for every such placeholder ' +
  'before answering, because the image content is usually the core of the question. ' +
  'When the user has a specific goal (read the text, check the layout, find an element), ' +
  'pass it as the read_image prompt parameter so the vision model knows what to report.'

/** 供模型阅读的工具描述。 */
const TOOL_DESCRIPTION =
  'Read an image and return a detailed textual description of its content. ' +
  'Use file_path = "attachment:sha256:XXXXXXXX" for the image placeholder shown in a ' +
  'message, or pass a path to a PNG/JPEG/WebP/GIF file. ' +
  'Pass the optional prompt parameter to tell the vision model what to focus on ' +
  '(for example "read all the text", "check the layout", "describe the subject"). ' +
  'When omitted, the deployment default prompt and the current user question are used. ' +
  'The result is text, not the image itself.'

/** 插件配置。字段均可选；baseUrl 或 model 为空时插件不生效。 */
export const Config = Schema.object({
  // 每个字段都标记 `.volatile()`：DSH 设置页只投影 volatile 字段（见
  // packages/settings/settings/src/schema.ts 的 volatileForm），否则该插件不会
  // 出现在设置文档的 namespaces 里，前端表单永远停在「配置加载中」。
  baseUrl: Schema.string()
    .description('外挂视觉模型的 OpenAI 兼容 API 基址，例如 http://127.0.0.1:8080/v1')
    .default('')
    .volatile(),
  model: Schema.string()
    .description('视觉模型名，例如 qwen3-vl-4b')
    .default('')
    .volatile(),
  apiKey: Schema.string()
    .description('可选；本地 llama-server 通常留空')
    .default('')
    .volatile(),
  prompt: Schema.string()
    .description('可选；自定义转述指令，留空用内置默认')
    .default('')
    .volatile(),
  maxTokens: Schema.natural()
    .min(64)
    .description('单张图描述输出的最大 token 数（默认 384，约 1 字≈1 token）。它不占图像 token，但「图像 token + 本值」需 ≤ 视觉服务 CTX：1080p 截图约 1200 图像 token，配 384 需 CTX ≥ 2048。')
    .default(640)
    .volatile(),
  timeoutMs: Schema.natural()
    .min(1000)
    .description('单次视觉请求的超时（毫秒）；超时返回错误，而不是一直等待')
    .default(30000)
    .volatile(),
  providers: Schema.array(Schema.string())
    .description('需要桥接的 provider 名单；留空表示只桥接声明为 text-only 的路由')
    .default([])
    .volatile(),
})

/**
 * 把 volatile 配置字段解包成普通值。运行时每个 volatile 字段是 `{ get, set }`
 * 包装（schemastery/cosmokit），插件内部按普通对象读取更直接。
 * @param config - Cordis 传入的插件配置。
 */
function plainConfig(config) {
  const read = value => value !== null && typeof value === 'object' && typeof value.get === 'function'
    ? value.get()
    : value
  return {
    baseUrl: read(config.baseUrl) ?? '',
    model: read(config.model) ?? '',
    apiKey: read(config.apiKey) ?? '',
    prompt: read(config.prompt) ?? '',
    maxTokens: read(config.maxTokens) ?? 768,
    timeoutMs: read(config.timeoutMs) ?? 30000,
    providers: read(config.providers) ?? [],
  }
}

/** 附件服务是唯一硬依赖；llm 用于请求边界改写与路由判定。 */
export const inject = ['attachments']

// ---------------------------------------------------------------------------
// 路由判定
// ---------------------------------------------------------------------------

/** 请求边界改写与变体安装共用的路由判定缓存。 */
const routeCache = new Map()

/**
 * 当前路由是否需要桥接。
 * @param provider - provider id。
 * @param model - model id。
 * @param config - 插件配置。
 * @param llm - llm 服务（可能缺失）。
 * @param signal - 取消信号。
 */
async function isTargetSelection(provider, model, config, llm, signal) {
  if (typeof provider !== 'string' || typeof model !== 'string') return false
  if (config.providers.length > 0) return config.providers.includes(provider)
  if (llm === undefined) return false
  const key = `${provider}\u0000${model}`
  if (routeCache.has(key)) return routeCache.get(key)
  try {
    const info = await llm.resolveModelInfo(provider, model, signal)
    const modalities = info?.inputModalities
    // 只有「明确声明了模态且不含 image」才算纯文本路由；未声明时保守不接管。
    const textOnly = Array.isArray(modalities) && modalities.length > 0 && !modalities.includes('image')
    routeCache.set(key, textOnly)
    return textOnly
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

/** 取出一个事件里可能携带图像块的消息内容；不适用时返回 undefined。 */
function messageContentOf(event) {
  if (event.type === 'user/message') return event.data?.content
  if (event.type === 'tool/result') return event.data?.message?.content
  return undefined
}

/**
 * 取会话里最后一条真实用户消息的文本，作为视觉模型的上下文。
 * 只取 source.kind === 'user' 的消息，跳过运行时上下文/系统回显。
 * @returns 用户问题文本（已截断），没有时返回空串。
 */
function latestUserQuestion(session) {
  if (session === undefined) return ''
  try {
    const messages = session.deriveMessages()
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      if (message?.role !== 'user' || message.source?.kind !== 'user') continue
      const text = (message.content ?? [])
        .filter(block => block?.type === 'text' && typeof block.text === 'string')
        .map(block => block.text)
        .join('\n')
        .trim()
      if (text.length > 0) return text.slice(0, 1500)
    }
  } catch {
    // 取不到上下文时退化为纯描述指令。
  }
  return ''
}

/** 在会话已落盘的事件里，按摘要前缀找到完整的图像附件引用。 */
function findAttachmentRef(session, digest) {
  if (session === undefined) return undefined
  try {
    for (const seq of session.surface.nodes) {
      const event = session.eventAt(seq)
      if (event === undefined) continue
      const content = messageContentOf(event)
      if (!Array.isArray(content)) continue
      for (const block of content) {
        if (block?.type !== 'image') continue
        const attachmentId = String(block.attachment?.attachmentId ?? '')
        if (attachmentId.startsWith(`sha256:${digest}`)) return block.attachment
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

// ---------------------------------------------------------------------------
// 请求边界：image 块 → 占位文字
// ---------------------------------------------------------------------------

/**
 * 把请求消息里的 image 块换成占位文字。
 * @param options - `preparedCall.stream()` 收到的请求。
 * @returns 改写后的请求（无图时原样返回）。
 */
function withTextPlaceholders(options) {
  const { messages, changed } = replaceImagesWithPlaceholders(options?.messages)
  if (!changed) return options
  // 复制而不是就地修改：loop 构造的请求是 deep-frozen 的。
  const wrapped = { ...options, messages }
  // 保住「由 agent loop 构造」的身份标记（WeakSet），供下游监听器识别。
  markAgentLoopRequest(wrapped)
  return wrapped
}

// ---------------------------------------------------------------------------
// 视觉模型调用
// ---------------------------------------------------------------------------

/**
 * 规范化 OpenAI 兼容基址：用户常填 `http://host:8080`，而接口在 `/v1` 下。
 * 已含 `/v1`（或其它 `/vN`）的地址原样使用。
 */
function apiBase(raw) {
  const trimmed = String(raw ?? '').trim().replace(/\/+$/, '')
  if (trimmed === '') return trimmed
  return /\/v\d+(?:$|\/)/iu.test(trimmed) ? trimmed : `${trimmed}/v1`
}

/**
 * 调用外挂 OpenAI 兼容视觉模型，把图片字节转述成文字。
 * 请求同时受调用方取消信号与 `timeoutMs` 约束。
 * @returns 转述文字；失败返回 null。
 */
export async function describeBytes(config, data, mediaType, signal, modelPrompt, contextText) {
  try {
    const base64 = Buffer.from(data).toString('base64')
    const dataUrl = `data:${mediaType};base64,${base64}`
    // 模型自带 prompt 时完全按它的来；否则用部署默认并附上用户当前的问题。
    const { instruction, context } = buildVisionInstruction(config.prompt, modelPrompt, contextText, DEFAULT_PROMPT)
    const userText = context.length > 0
      ? `${instruction}\n\n用户当前的问题/目标：\n${context}`
      : instruction
    const headers = { 'Content-Type': 'application/json' }
    if (config.apiKey && config.apiKey.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`

    const base = apiBase(config.baseUrl)
    // 超时与调用方取消取交集：本地视觉服务挂起时不要让工具永久等待。
    const timeout = AbortSignal.timeout(Math.max(1000, config.timeoutMs ?? 30000))
    const requestSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers,
      signal: requestSignal,
      body: JSON.stringify({
        model: config.model,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: userText },
            { type: 'image_url', image_url: { url: dataUrl } },
          ],
        }],
        max_tokens: config.maxTokens,
        stream: false,
      }),
    })
    if (!response.ok) return null
    const json = await response.json()
    const choice = json?.choices?.[0]
    const text = choice?.message?.content
    if (typeof text !== 'string' || !text.trim()) return null
    const trimmed = text.trim()
    // 输出达到 max_tokens 时服务端返回 finish_reason=length。描述本身就是
    // 半截的，必须让模型知道，否则它会拿半截描述当完整事实回答。
    return choice?.finish_reason === 'length'
      ? `${trimmed}\n\n[描述已到输出上限被截断；若还缺信息，请再次调用 read_image，用更聚焦的 prompt 只问缺的部分。]`
      : trimmed
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// read_image 变体
// ---------------------------------------------------------------------------

/** 媒体类型 → 预览扩展名。 */
const PREVIEW_EXTENSION = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

/**
 * 给无扩展名的附件对象建一个带扩展名的硬链接（同卷、普通用户可用、不复制字节），
 * 让 GUI 的预览器按扩展名选中图片渲染器；硬链接失败时回退成复制。
 * @returns 可预览的路径，或 undefined（无法创建时）。
 */
async function previewPathOf(attachments, ref, mediaType, fallback) {
  const host = hostPathOf(attachments, ref, undefined)
  if (typeof host !== 'string' || host.length === 0) return fallback
  const extension = PREVIEW_EXTENSION[mediaType]
  if (extension === undefined) return fallback
  const preview = `${host}.${extension}`
  try {
    await access(preview)
    return preview
  } catch {
    // 尚未创建，继续。
  }
  try {
    await link(host, preview)
    return preview
  } catch {
    try {
      await copyFile(host, preview)
      return preview
    } catch {
      return fallback
    }
  }
}

/**
 * 工具行「打开文件」用的真实路径：附件服务暴露的宿主机对象路径。
 * 拿不到时退回调用参数（逻辑引用），不阻断描述。
 */
function hostPathOf(attachments, ref, fallback) {
  try {
    const p = attachments.imageHostPath?.(ref)
    if (typeof p === 'string' && p.length > 0) return p
  } catch {
    // 老版本附件服务没有 imageHostPath，退回逻辑引用。
  }
  return fallback
}

/** 描述缓存的键：内容摘要 + 可能影响描述文本的配置。 */
function visionCacheKey(digest, modelPrompt, config) {
  return `${digest}\u0000${modelPrompt}\u0000${config.prompt}\u0000${config.model}\u0000${config.baseUrl}`
}

/**
 * 构造 per-agent 的 `read_image` 变体定义：返回文字描述，不返回 image 块。
 * @param ctx - 插件上下文（取 attachments 服务）。
 * @param config - 插件配置。
 * @param descriptionCache - 同一图片 + 同一指令的转述缓存。
 */
function createReadImageTool(ctx, config, descriptionCache) {
  return {
    name: 'read_image',
    description: TOOL_DESCRIPTION,
    parameters: {
      file_path: {
        type: 'string',
        required: true,
        description: 'A path to an image file, or "attachment:sha256:<digest>" taken from an image placeholder.',
      },
      prompt: {
        type: 'string',
        description: 'Optional instruction for the vision model, e.g. "read all the text", "check the layout", '
          + '"describe the subject". Omit to use the deployment default prompt and the current user question.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          description: { type: 'string' },
          image: {
            type: 'object',
            additionalProperties: false,
            properties: {
              attachmentId: { type: 'string' },
              mediaType: { type: 'string' },
              bytes: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
              // 附件服务给保存过的图带 display name；缺了它 additionalProperties:false
              // 会拒绝整个 value（实测报 "value.image.name is not a declared property"）。
              name: { type: 'string' },
            },
            required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
          },
        },
        // 标准 JSON Schema：`required` 必须是数组，不能写成属性级 `required: true`
        // （后者会被 assertSupportedJsonSchema 拒绝，工具注册因此失败）。
        required: ['path', 'description', 'image'],
      },
      // 工具结果同时给出描述文字和图像块：
      //  - GUI 的 read_image 卡片从 content 的 image 块渲染缩略图，点开能看原图；
      //  - 模型请求侧由 withTextPlaceholders() 把 image 块换成占位文字，
      //    纯文本后端依然收不到图像。
      render: (_args, value) => [
        { type: 'text', text: value.description },
        { type: 'image', attachment: value.image },
      ],
      // 持久化真实文件路径，让工具行的「打开文件」指向附件实体而不是
      // `attachment:sha256:…` 逻辑引用。
      presentationMeta: (_args, value) => ({ path: value.path }),
    },
    // 读附件/本地文件，与目标机器无关（DSH 0.3 起该字段名为 host）。
    host: 'independent',
    async execute(args, exec) {
      const filePath = typeof args?.file_path === 'string' ? args.file_path.trim() : ''
      if (filePath.length === 0) throw new Error('file_path must be a non-empty string')
      const modelPrompt = typeof args?.prompt === 'string' ? args.prompt : ''
      const attachments = ctx.get('attachments')
      if (attachments === undefined) throw new Error('no attachment service is mounted')

      // 1) 附件引用（占位符里的摘要 / 附件对象路径）。
      const digest = digestFromPath(filePath)
      if (digest !== undefined) {
        const ref = findAttachmentRef(exec.agent?.session, digest)
        if (ref === undefined) throw new Error(`no image attachment matches "${filePath}"`)
        // 附件的 mediaType 直接取自事件里的引用，预览链接要在读字节前建好
        // （缓存命中时也保证链接存在）。
        const displayPath = await previewPathOf(attachments, ref, ref.mediaType ?? 'image/png', filePath)
        const cacheKey = visionCacheKey(digest, modelPrompt, config)
        const cached = descriptionCache.get(cacheKey)
        if (cached !== undefined) return { path: displayPath, description: cached, image: ref }
        let stored
        try {
          stored = await attachments.readImage(ref, exec.signal)
        } catch (error) {
          throw new Error(`cannot read attachment "${filePath}": ${error instanceof Error ? error.message : String(error)}`)
        }
        const mediaType = stored.ref?.mediaType ?? ref.mediaType ?? 'image/png'
        const description = await describeBytes(config, stored.data, mediaType, exec.signal, modelPrompt, latestUserQuestion(exec.agent?.session))
        if (description === null) throw new Error('the vision model returned no description; check that the local vision server is running')
        descriptionCache.set(cacheKey, description)
        return { path: displayPath, description, image: ref }
      }

      // 2) 普通文件路径：读出字节、落成附件（内容寻址幂等），再转述。
      let bytes
      try {
        bytes = await readFile(filePath, { signal: exec.signal })
      } catch (error) {
        throw new Error(`cannot read "${filePath}": ${error instanceof Error ? error.message : String(error)}`)
      }
      const mediaType = sniffMediaType(bytes)
      if (mediaType === undefined) throw new Error(`"${filePath}" is not a supported PNG/JPEG/WebP/GIF image`)
      const fileDigest = createHash('sha256').update(bytes).digest('hex')
      const cacheKey = visionCacheKey(fileDigest, modelPrompt, config)
      const fileRef = await attachments.saveImage({ data: new Uint8Array(bytes), mediaType, name: basename(filePath) })
      const cached = descriptionCache.get(cacheKey)
      if (cached !== undefined) return { path: filePath, description: cached, image: fileRef }
      const description = await describeBytes(config, bytes, mediaType, exec.signal, modelPrompt, latestUserQuestion(exec.agent?.session))
      if (description === null) throw new Error('the vision model returned no description; check that the local vision server is running')
      descriptionCache.set(cacheKey, description)
      return { path: filePath, description, image: fileRef }
    },
  }
}

// ---------------------------------------------------------------------------
// 插件入口
// ---------------------------------------------------------------------------

/**
 * 挂载视觉桥接：请求边界换占位文字，给目标路由的 agent 安装 read_image 变体。
 * @param ctx - Cordis 上下文。
 * @param config - 插件配置。
 */
export function apply(ctx, config) {
  /** 配置不完整时插件 inert：什么都不注册，图像原样发往路由。 */
  const settings = plainConfig(config)
  const configured = () =>
    Boolean(settings.baseUrl && settings.baseUrl.trim() && settings.model && settings.model.trim())
  if (!configured()) return

  const llm = ctx.get('llm')
  const tool = createReadImageTool(ctx, settings, createLruCache(200))
  /** 已经安装过变体的 agent；判定失败时不标记，便于模型切换后补装。 */
  const installed = new WeakSet()
  /** 每个 agent 的变体卸载器：模型切到非目标路由时恢复内置 read_image。 */
  const uninstallers = new WeakMap()

  // --- 请求边界：包装 prepareCall，在 adapter 收到请求前替换 image 块 ---
  if (llm !== undefined && typeof llm.prepareCall === 'function') {
    const hadOwn = Object.hasOwn(llm, 'prepareCall')
    const originalPrepare = llm.prepareCall
    llm.prepareCall = async function prepareCallWithVisionBridge(callConfig, signal) {
      const prepared = await originalPrepare.call(this, callConfig, signal)
      if (prepared === undefined) return prepared
      if (!(await isTargetSelection(callConfig.provider, callConfig.model, settings, this, signal))) return prepared
      return {
        ...prepared,
        stream: options => prepared.stream(withTextPlaceholders(options)),
      }
    }
    // 插件卸载时恢复原方法，避免留下失效包装。
    ctx.effect(() => () => {
      if (hadOwn) llm.prepareCall = originalPrepare
      else delete llm.prepareCall
    }, 'vision-bridge.prepareCall')
  }

  /** 为目标 agent 安装 read_image 变体与读图约定（同步、幂等）。 */
  function install(agent) {
    if (installed.has(agent)) return true
    let active = true
    const teardown = [() => { active = false }]
    try {
      if (agent.ctx.get('tools') === undefined) return false
      try {
        teardown.push(agent.ctx.tools.register(tool))
      } catch {
        // 同 scope 已有同名注册时静默跳过。
      }
      try {
        agent.ctx.inject(['systemPrompt'], (scoped) => {
          if (!active) return
          teardown.push(scoped.effect(
            () => scoped.systemPrompt.section({
              name: 'vision-bridge',
              order: 900,
              text: PROMPT_GUIDE,
            }),
            'vision-bridge.prompt-section',
          ))
        })
      } catch {
        // 没有 systemPrompt 服务时仅保留工具变体。
      }
      installed.add(agent)
      // 卸载时按注册顺序反向清理：停止补装、撤工具、撤提示段落。
      uninstallers.set(agent, () => {
        for (const dispose of teardown.splice(0)) {
          try {
            dispose()
          } catch {
            // 已经失效的注册不阻塞卸载。
          }
        }
      })
      return true
    } catch {
      return false
    }
  }

  /** 撤销目标 agent 的变体，让 DSH 内置 read_image 重新生效。 */
  function uninstall(agent) {
    if (!installed.has(agent)) return
    installed.delete(agent)
    const dispose = uninstallers.get(agent)
    uninstallers.delete(agent)
    if (dispose !== undefined) {
      try {
        dispose()
      } catch {
        // 卸载失败不影响会话继续运行。
      }
    }
  }

  /**
   * 配置了 provider 名单时同步判定并安装：providers 判定是纯字符串比较，
   * 所以 agent 创建阶段就能装好，首轮工具列表不会漏掉 read_image。
   */
  function installIfListed(agent) {
    if (installed.has(agent)) return true
    if (settings.providers.length === 0) return false
    const selection = agent.model?.current?.()
    if (selection === undefined || !settings.providers.includes(selection.provider)) return false
    return install(agent)
  }

  /**
   * 当前 agent 路由是否需要桥接：名单非空时只认字符串命中，名单为空时
   * 按路由声明的模态判定。每次都读取当前模型选择，切换模型后立即生效。
   */
  async function shouldBridge(agent, signal) {
    const selection = agent.model?.current?.()
    if (selection === undefined) return false
    if (settings.providers.length > 0) return settings.providers.includes(selection.provider)
    return isTargetSelection(selection.provider, selection.model, settings, llm, signal)
  }

  /**
   * 让目标 agent 的变体与当前路由保持一致：命中则安装，切换走后卸载。
   * 模型选择在会话中途切换不会重建 agent，所以每步都对齐一次。
   */
  async function syncInstallation(agent, signal) {
    try {
      if (await shouldBridge(agent, signal)) install(agent)
      else uninstall(agent)
    } catch {
      // 判定失败时保持现状，避免误卸正在使用的变体。
    }
  }

  // 新建/恢复会话时立即判定（名单命中时同步装好）；模型选择在会话中途切换时由 pre-step 对齐。
  ctx.on('agent/created', ({ agent, signal }) => {
    if (installIfListed(agent)) return undefined
    return syncInstallation(agent, signal)
  })
  ctx.on('agent/pre-step', async (payload, next) => {
    await syncInstallation(payload.agent, payload.signal)
    return next()
  })

  // 插件重载时，已存在的会话不会重新触发 agent/created：遍历对齐一次。
  try {
    const agents = ctx.get('agents')
    if (agents !== undefined && typeof agents.list === 'function') {
      for (const agent of agents.list()) void syncInstallation(agent)
    }
  } catch {
    // agents 服务不可用时不补装，行为等同插件未启用。
  }
}
