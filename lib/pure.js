/**
 * Pure helpers for the vision bridge: no Cordis, no services, no I/O.
 * Kept separate so `node --test` can cover them without booting the Host.
 *
 * @module @wangpinglan/dsh-vision-bridge/lib/pure
 */

/**
 * Sniff a supported image format from its leading bytes.
 * Mirrors the formats the built-in `read_image` accepts.
 * @param {Uint8Array} data - file bytes.
 * @returns {'image/png'|'image/jpeg'|'image/webp'|'image/gif'|undefined} media type, or undefined when unsupported.
 */
export function sniffMediaType(data) {
  if (data.length >= 8
    && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'image/png'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.length >= 6
    && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) return 'image/gif'
  if (data.length >= 12
    && data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46
    && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) return 'image/webp'
  return undefined
}

/**
 * Extract an attachment digest from a model-supplied `file_path`.
 * Accepts `attachment:sha256:<8~64 hex>`, `sha256:<8~64 hex>`, and the
 * content-addressed object path `.../objects/<xx>/<64 hex>`.
 * @param {unknown} filePath - raw argument value.
 * @returns {string|undefined} hex digest prefix, or undefined for a plain file path.
 */
export function digestFromPath(filePath) {
  if (typeof filePath !== 'string') return undefined
  const value = filePath.trim()
  const attachment = /^attachment:(?:sha256:)?([a-f0-9]{8,64})$/u.exec(value)
  if (attachment !== null) return attachment[1]
  const brand = /^sha256:([a-f0-9]{8,64})$/u.exec(value)
  if (brand !== null) return brand[1]
  const object = /(?:^|[/\\])objects[/\\][a-f0-9]{2}[/\\]([a-f0-9]{64})$/u.exec(value)
  if (object !== null) return object[1]
  return undefined
}

/**
 * Model-facing placeholder for one image occurrence.
 * @param {{ attachmentId?: unknown }} ref - attachment reference carried by the image block.
 * @returns {string} placeholder text.
 */
export function placeholderText(ref) {
  const id = String(ref?.attachmentId ?? 'sha256:unknown')
  // 占位里只带 8 位摘要：digestFromPath 支持前缀匹配，短摘要足够定位附件，
  // 多图/长会话还能省下不少上下文。
  const short = id.startsWith('sha256:')
    ? `sha256:${id.slice('sha256:'.length, 'sha256:'.length + 8)}`
    : id.slice(0, 8)
  return `[image omitted because this model cannot decode images directly. ` +
    `attachment ${short}. To view its content, call read_image with file_path "attachment:${short}".]`
}

/**
 * 有上限的简单 LRU 缓存（Map 的插入顺序即最近使用顺序）。
 * @param {number} limit - 最多保留的条目数。
 * @returns {{ get: (key: string) => string | undefined, set: (key: string, value: string) => void, size: () => number }}
 */
export function createLruCache(limit) {
  const store = new Map()
  return {
    get(key) {
      const value = store.get(key)
      if (value === undefined) return undefined
      store.delete(key)
      store.set(key, value)
      return value
    },
    set(key, value) {
      store.delete(key)
      store.set(key, value)
      while (store.size > limit) store.delete(store.keys().next().value)
    },
    size() {
      return store.size
    },
  }
}

/**
 * Replace every image content block with a text placeholder.
 * Returns the original inputs when no message carries an image.
 * @param {readonly { content?: readonly { type?: string }[] }[]} messages - request messages.
 * @returns {{ messages: readonly unknown[], changed: boolean }} copied messages and whether anything changed.
 */
export function replaceImagesWithPlaceholders(messages) {
  if (!Array.isArray(messages)) return { messages, changed: false }
  let changed = false
  const next = messages.map((message) => {
    const content = Array.isArray(message?.content) ? message.content : undefined
    if (content === undefined) return message
    let mutated = false
    const blocks = content.map((block) => {
      if (block?.type !== 'image') return block
      mutated = true
      return { type: 'text', text: placeholderText(block.attachment) }
    })
    if (!mutated) return message
    changed = true
    return { ...message, content: blocks }
  })
  return { messages: changed ? next : messages, changed }
}

/**
 * 组装发给视觉模型的指令与上下文。
 * 模型自己传了 prompt 就完全按它的来；否则用部署默认（或内置默认），并附上用户当前的问题。
 * @param {string|undefined} configPrompt 部署默认提示词，可为空。
 * @param {string|undefined} modelPrompt 调用方（read_image）传入的提示词，可为空。
 * @param {string|undefined} userContext 用户当前的问题，仅在没有模型提示词时使用。
 * @param {string} defaultPrompt 内置兜底提示词。
 * @returns {{ instruction: string, context: string }}
 */
export function buildVisionInstruction(configPrompt, modelPrompt, userContext, defaultPrompt) {
  const model = typeof modelPrompt === 'string' ? modelPrompt.trim() : ''
  if (model.length > 0) return { instruction: model, context: '' }
  const configured = typeof configPrompt === 'string' ? configPrompt.trim() : ''
  const instruction = configured.length > 0 ? configured : defaultPrompt
  const context = typeof userContext === 'string' ? userContext.trim() : ''
  return { instruction, context }
}
