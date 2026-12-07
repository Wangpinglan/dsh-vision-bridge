/**
 * dsh-vision-bridge 客户端半：在 Plugins 页给本插件提供配置表单。
 *
 * 两条入口：
 *  - `plugins.bundle.config`（bundle 详情页，无需再点行）：Owner 只传 `view`，
 *    不传 `form`，所以这里通过 `configForms` 服务（`whileServed`）拿到该 entry
 *    的共享表单；
 *  - `plugins.row.config`（row 详情页）：Owner 直接传 `ConfigPageForm`。
 *
 * 表单编辑的是 Host 侧 profile patch 层的插件行 config，字段对应 index.js 的
 * Config schema。写入走 Host 的 settings 通道（revision 栅栏），不另存一份配置。
 *
 * @module @wangpinlan/dsh-vision-bridge/client
 */
window.__ModuleLoader__.load({
  id: '@wangpinlan/dsh-vision-bridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** settings namespace：profile patch 里本插件行的 entry id。 */
    const NAMESPACE = 'dsh-vision-bridge'
    /** row 级配置 slot key：`<package name>#<row id>`。 */
    const ROW_KEY = '@wangpinlan/dsh-vision-bridge#dsh-vision-bridge'
    /** bundle 级配置 slot key：bundle 的包名。 */
    const BUNDLE_KEY = '@wangpinlan/dsh-vision-bridge'
    /** 客户端 locale 命名空间。 */
    const NS = 'visionBridge'

    const zh = {
      summary: '视觉模型 {model} · {baseUrl}',
      baseUrl: '视觉服务地址',
      baseUrlHint: 'OpenAI 兼容的 /v1 基址',
      model: '视觉模型名',
      modelHint: '例如 qwen3-vl-4b',
      apiKey: 'API Key',
      apiKeyHint: '本地 llama-server 通常留空',
      prompt: '描述指令',
      promptHint: '模型没有自带指令时使用的默认提示词。模型可通过 read_image 的 prompt 参数按场景覆盖（如「只读文字」「检查布局」）；留空用内置默认',
      maxTokens: '最大生成 token',
      maxTokensHint: '描述输出的长度上限（token，约 1 字≈1 token）：128≈120 字、256≈240 字、384≈360 字、640≈600 字（默认）、768≈750 字。本值不占图像 token，但「图像 token + 本值」要落在视觉服务的 CTX 内：1080p 截图约 1200 图像 token，配 640 约需 CTX ≥ 2048。设太小会截断描述，设太大可能超出服务上下文。如果你的视觉模型上下文远大于 2048（如 4096、8192），一定要把本值拉大（建议 1024–2048），否则长描述会在默认值处被截断。',
      providers: '生效的 provider',
      providersHint: '必填：勾选需要桥接的模型提供方。声明了 image 但后端其实无视觉的（如 llama.cpp 纯文本模型）必须勾上；一个都不勾时只桥接「声明为纯文本」的路由',
      providersLoadFailed: '读取模型提供方列表失败，可手动输入 provider id',
      providersNone: '没有可勾选的提供方，可手动输入 provider id',
      providersManual: '手动输入 provider id（逗号分隔）',
      required: '必填',
      optional: '可选',
      requiredNote: '标记为必填的项为空时插件不会生效（inert）；apiKey/prompt/maxTokens 可选。',
      fetchModels: '从端点拉取模型',
      fetching: '拉取中…',
      needBaseUrl: '先填写视觉服务地址',
      noModels: '端点没有返回模型列表',
      fetchFailed: '拉取失败',
      save: '保存',
      saving: '保存中…',
      reset: '恢复默认',
      saved: '已保存',
      failed: '保存失败',
      loading: '配置加载中… (v2)',
      unavailable: '当前 Host 未提供该插件的配置',
      readOnly: '当前 profile 不可写',
    }
    const en = {
      summary: 'vision model {model} · {baseUrl}',
      baseUrl: 'Vision endpoint',
      baseUrlHint: 'OpenAI-compatible /v1 base URL',
      model: 'Vision model',
      modelHint: 'e.g. qwen3-vl-4b',
      apiKey: 'API key',
      apiKeyHint: 'Usually empty for a local llama-server',
      prompt: 'Description prompt',
      promptHint: 'Default prompt used when the calling model passes none. The model can override it per call through read_image’s prompt parameter (e.g. “read the text”, “check the layout”); leave empty for the built-in default',
      maxTokens: 'Max tokens',
      maxTokensHint: 'Upper bound on the description output (roughly 1 token per CJK character): 128≈120 chars, 256≈240, 384≈360, 640≈600 (default), 768≈750. It does not count toward image tokens, but image tokens + this value must fit the vision server CTX: a 1080p screenshot is ~1200 visual tokens, so 640 needs CTX ≥ 2048. Too small truncates the description; too large can exceed the server context. If the vision model context is much larger than 2048 (e.g. 4096 or 8192), raise this value (1024–2048 recommended) — otherwise long descriptions get cut at the default.',
      providers: 'Bridged providers',
      providersHint: 'Required: tick the providers to bridge. A route that declares image input but has no vision encoder (e.g. a llama.cpp text model) must be ticked here; ticking nothing bridges only routes declared text-only',
      providersLoadFailed: 'Could not load the provider list; type provider ids manually',
      providersNone: 'No providers to tick; type provider ids manually',
      providersManual: 'Provider ids, comma separated',
      required: 'Required',
      optional: 'Optional',
      requiredNote: 'The plugin stays inert while a required field is empty; apiKey, prompt and maxTokens are optional.',
      fetchModels: 'Fetch models from endpoint',
      fetching: 'Fetching…',
      needBaseUrl: 'Fill the endpoint first',
      noModels: 'The endpoint returned no model list',
      fetchFailed: 'Fetch failed',
      save: 'Save',
      saving: 'Saving…',
      reset: 'Reset to default',
      saved: 'Saved',
      failed: 'Save failed',
      loading: 'Loading configuration… (v2)',
      unavailable: 'This Host does not expose this plugin\'s configuration',
      readOnly: 'This profile is not writable',
    }

    /** 字段定义（key 与 Config schema 同名）。 */
    function fieldSpecs(tr) {
      return [
        { key: 'baseUrl', label: tr('baseUrl', 'Vision endpoint'), hint: tr('baseUrlHint', 'OpenAI-compatible /v1 base URL'), required: true },
        { key: 'model', label: tr('model', 'Vision model'), hint: tr('modelHint', 'e.g. qwen3-vl-4b'), required: true },
        { key: 'apiKey', label: tr('apiKey', 'API key'), hint: tr('apiKeyHint', 'Usually empty for a local llama-server'), required: false },
        { key: 'prompt', label: tr('prompt', 'Description prompt'), hint: tr('promptHint', 'Leave empty to use the built-in prompt'), required: false, multiline: true },
        { key: 'maxTokens', label: tr('maxTokens', 'Max tokens'), hint: tr('maxTokensHint', 'Output token cap; add the image tokens to stay within the server CTX'), required: false },
        { key: 'providers', label: tr('providers', 'Bridged providers'), hint: tr('providersHint', 'Tick the providers to bridge'), required: true, placeholder: 'strata' },
      ]
    }

    /** 单个文本字段。 */
    function TextField({ field, value, onChange, multiline, tr }) {
      const style = { display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 12 }
      const input = {
        padding: '6px 8px',
        borderRadius: 6,
        border: '1px solid var(--dsh-border, rgba(128,128,128,.35))',
        background: 'var(--dsh-input-bg, transparent)',
        color: 'inherit',
        fontSize: 13,
        fontFamily: 'inherit',
        width: '100%',
        boxSizing: 'border-box',
      }
      const placeholder = field.placeholder === undefined ? undefined : field.placeholder
      const control = multiline
        ? h('textarea', { value, rows: 3, placeholder, style: { ...input, resize: 'vertical' }, onChange: e => onChange(e.target.value) })
        : h('input', { value, placeholder, style: input, onChange: e => onChange(e.target.value) })
      // 必填/可选徽标：必填红底红字，可选灰底淡字。
      const badge = h('span', {
        style: {
          marginLeft: 6,
          fontSize: 10.5,
          padding: '1px 5px',
          borderRadius: 4,
          background: field.required ? 'rgba(198,40,40,.12)' : 'rgba(128,128,128,.12)',
          color: field.required ? 'var(--dsh-danger, #c62828)' : 'inherit',
          opacity: field.required ? 1 : 0.75,
        },
      }, field.required ? tr('required', 'Required') : tr('optional', 'Optional'))
      return h('label', { style }, h('span', { style: { fontSize: 12, opacity: 0.85 } }, field.label, badge), control,
        field.hint ? h('span', { style: { fontSize: 11, opacity: 0.6 } }, field.hint) : null)
    }

    /** providers 字段的 JSON 值 → 输入框文本。 */
    function providersText(value) {
      if (Array.isArray(value)) return value.join(', ')
      return value === undefined || value === null ? '' : String(value)
    }

    /** providers 字段的 JSON 值 → provider id 数组。 */
    function providersArray(value) {
      if (Array.isArray(value)) return value.filter(id => typeof id === 'string')
      return String(value === undefined || value === null ? '' : value)
        .split(',').map(s => s.trim()).filter(Boolean)
    }

    /** 把草稿转换成一类 set 操作。 */
    function opsFor(draft, fields) {
      const ops = []
      for (const field of fields) {
        if (!Object.hasOwn(draft, field.key)) continue
        const raw = draft[field.key]
        if (field.key === 'providers') {
          ops.push({
            op: 'set',
            path: ['providers'],
            value: Array.isArray(raw) ? raw.slice() : providersArray(raw),
          })
        } else if (field.key === 'maxTokens') {
          const n = Number(raw)
          if (Number.isFinite(n)) ops.push({ op: 'set', path: ['maxTokens'], value: n })
        } else {
          ops.push({ op: 'set', path: [field.key], value: String(raw ?? '') })
        }
      }
      return ops
    }

    /** provider 多选：选项来自 Host 的模型目录（所有已添加的 provider）。 */
    function ProviderChecks({ field, tr, groups, selected, onChange }) {
      const badge = h('span', {
        style: {
          marginLeft: 6,
          fontSize: 10.5,
          padding: '1px 5px',
          borderRadius: 4,
          background: field.required ? 'rgba(198,40,40,.12)' : 'rgba(128,128,128,.12)',
          color: field.required ? 'var(--dsh-danger, #c62828)' : 'inherit',
          opacity: field.required ? 1 : 0.75,
        },
      }, field.required ? tr('required', 'Required') : tr('optional', 'Optional'))
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 12 } },
        h('span', { style: { fontSize: 12, opacity: 0.85 } }, field.label, badge),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, padding: '2px 0' } },
          groups.map(group => h('label', {
            key: group.id,
            style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' },
          },
          h('input', {
            type: 'checkbox',
            checked: selected.includes(group.id),
            onChange: event => {
              const next = event.target.checked
                ? [...selected, group.id]
                : selected.filter(id => id !== group.id)
              onChange(next)
            },
          }),
          h('span', null, group.name !== undefined && group.name !== group.id
            ? `${group.name} (${group.id})`
            : group.id)))),
        field.hint ? h('span', { style: { fontSize: 11, opacity: 0.6 } }, field.hint) : null)
    }

    /** 字段 + 保存/恢复默认/状态行，供两种表单入口共用。 */
    function Fields({ t, value, writable, mutate, revision, fields, loadCatalog }) {
      const [draft, setDraft] = React.useState({})
      const [status, setStatus] = React.useState('idle')
      const [models, setModels] = React.useState(null)
      const [fetching, setFetching] = React.useState(false)
      const [fetchError, setFetchError] = React.useState(null)
      const [providerGroups, setProviderGroups] = React.useState(null)
      const [providerError, setProviderError] = React.useState(null)
      const tr = (key, fallback) => (typeof t === 'function' ? t(key) : fallback)
      const read = key => (Object.hasOwn(draft, key) ? draft[key] : value[key])
      const text = key => {
        const v = read(key)
        if (key === 'providers') return providersText(v)
        return v === undefined || v === null ? '' : String(v)
      }
      React.useEffect(() => {
        let cancelled = false
        if (typeof loadCatalog !== 'function') return undefined
        Promise.resolve()
          .then(() => loadCatalog())
          .then((catalog) => {
            if (cancelled) return
            const groups = catalog && Array.isArray(catalog.groups)
              ? catalog.groups
                .filter(group => group && typeof group.id === 'string')
                .map(group => ({ id: group.id, name: typeof group.name === 'string' ? group.name : undefined }))
              : []
            setProviderGroups(groups)
          })
          .catch((error) => {
            if (!cancelled) setProviderError(error instanceof Error ? error.message : String(error))
          })
        return () => { cancelled = true }
      }, [loadCatalog])
      const save = async () => {
        if (!writable) return
        setStatus('saving')
        try {
          const ops = opsFor(draft, fields)
          if (ops.length === 0) { setStatus('saved'); return }
          const ok = await mutate(ops, revision)
          setStatus(ok ? 'saved' : 'failed')
          if (ok) setDraft({})
        } catch {
          setStatus('failed')
        }
      }
      const reset = async () => {
        if (!writable) return
        try {
          const ok = await mutate(fields.map(field => ({ op: 'unset', path: [field.key] })), revision)
          setStatus(ok ? 'saved' : 'failed')
          if (ok) setDraft({})
        } catch {
          setStatus('failed')
        }
      }
      /** 从 baseUrl 的 `/v1/models` 拉取候选模型名，列表只有一个时直接填入。 */
      const fetchModels = async () => {
        const base = String(read('baseUrl') ?? '').trim()
        if (base.length === 0) { setFetchError(tr('needBaseUrl', 'Fill the endpoint first')); return }
        setFetching(true)
        setFetchError(null)
        try {
          const trimmed = base.replace(/\/+$/, '')
          const apiBase = /\/v\d+(?:$|\/)/iu.test(trimmed) ? trimmed : trimmed + '/v1'
          const response = await fetch(apiBase + '/models', { headers: { Accept: 'application/json' } })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          const json = await response.json()
          const list = Array.isArray(json && json.data) ? json.data
            : Array.isArray(json && json.models) ? json.models : []
          const ids = [...new Set(list
            .map(item => (item && (item.id || item.model || item.name)) || '')
            .filter(name => typeof name === 'string' && name.length > 0))]
          if (ids.length === 0) { setFetchError(tr('noModels', 'The endpoint returned no model list')); return }
          setModels(ids)
          if (ids.length === 1) setDraft(prev => ({ ...prev, model: ids[0] }))
        } catch (error) {
          setFetchError(String(error && error.message ? error.message : error))
        } finally {
          setFetching(false)
        }
      }
      const selectStyle = {
        padding: '6px 8px',
        borderRadius: 6,
        border: '1px solid var(--dsh-border, rgba(128,128,128,.35))',
        background: 'var(--dsh-input-bg, transparent)',
        color: 'inherit',
        fontSize: 13,
        fontFamily: 'inherit',
        width: '100%',
        boxSizing: 'border-box',
      }
      /** model 字段下方追加「拉取/候选」控件，其余字段保持原样。 */
      const modelExtra = h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: -6, marginBottom: 12 } },
        h('button', {
          type: 'button',
          disabled: fetching,
          onClick: fetchModels,
          style: { padding: '6px 12px', borderRadius: 6, cursor: fetching ? 'wait' : 'pointer', fontSize: 12 },
        }, fetching ? tr('fetching', 'Fetching…') : tr('fetchModels', 'Fetch models from endpoint')),
        fetchError === null ? null : h('span', { style: { fontSize: 12, color: 'var(--dsh-danger, #c62828)' } }, `${tr('fetchFailed', 'Fetch failed')}: ${fetchError}`),
      )
      const modelPicker = models === null || models.length <= 1 ? null : h('select', {
        value: text('model'),
        onChange: event => setDraft(prev => ({ ...prev, model: event.target.value })),
        style: { ...selectStyle, marginTop: -6, marginBottom: 12 },
      }, models.map(id => h('option', { key: id, value: id }, id)))
      const providerList = providersArray(read('providers'))
      const useChecks = Array.isArray(providerGroups) && providerGroups.length > 0
      const providerFallbackNote = providerError !== null
        ? tr('providersLoadFailed', 'Could not load the provider list; type provider ids manually')
        : (Array.isArray(providerGroups) ? tr('providersNone', 'No providers to tick; type provider ids manually') : null)
      return h('div', { style: { maxWidth: 520 } },
        fields.map((field) => {
          if (field.key === 'providers') {
            if (useChecks) {
              return h(ProviderChecks, {
                key: field.key,
                field,
                tr,
                groups: providerGroups,
                selected: providerList,
                onChange: next => setDraft(prev => ({ ...prev, providers: next })),
              })
            }
            return h(React.Fragment, { key: field.key },
              h(TextField, {
                field: { ...field, hint: providerFallbackNote !== null ? providerFallbackNote : field.hint },
                value: text(field.key),
                tr,
                onChange: next => setDraft(prev => ({ ...prev, [field.key]: next })),
              }))
          }
          if (field.key === 'model') {
            return h(React.Fragment, { key: field.key },
              h(TextField, {
                field,
                value: text(field.key),
                tr,
                onChange: next => setDraft(prev => ({ ...prev, [field.key]: next })),
              }),
              modelExtra,
              modelPicker)
          }
          return h(TextField, {
            key: field.key,
            field,
            value: text(field.key),
            multiline: field.multiline === true,
            tr,
            onChange: next => setDraft(prev => ({ ...prev, [field.key]: next })),
          })
        }),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
          h('button', {
            type: 'button',
            disabled: !writable || status === 'saving',
            onClick: save,
            style: { padding: '6px 14px', borderRadius: 6, cursor: writable ? 'pointer' : 'not-allowed' },
          }, status === 'saving' ? tr('saving', 'Saving…') : tr('save', 'Save')),
          h('button', {
            type: 'button',
            disabled: !writable || status === 'saving',
            onClick: reset,
            style: { padding: '6px 14px', borderRadius: 6, cursor: writable ? 'pointer' : 'not-allowed' },
          }, tr('reset', 'Reset to default')),
          status === 'saved' ? h('span', { style: { fontSize: 12, color: 'var(--dsh-success, #2e7d32)' } }, tr('saved', 'Saved')) : null,
          status === 'failed' ? h('span', { style: { fontSize: 12, color: 'var(--dsh-danger, #c62828)' } }, tr('failed', 'Save failed')) : null,
          writable ? null : h('span', { style: { fontSize: 12, opacity: 0.6 } }, tr('readOnly', 'This profile is not writable')),
        ),
        h('p', { style: { fontSize: 11, opacity: 0.6, marginTop: 10 } }, tr('requiredNote', 'The plugin stays inert while a required field is empty.')),
      )
    }

    /** bundle 详情页表单：数据来自 configForms 服务（ConfigForm 接口）。 */
    function BundleForm({ form, t, loadCatalog }) {
      const [snap, setSnap] = React.useState(() => form.getSnapshot())
      React.useEffect(() => form.subscribe(() => setSnap(form.getSnapshot())), [form])
      const tr = (key, fallback) => (typeof t === 'function' ? t(key) : fallback)
      if (snap.status === 'loading') return h('p', { style: { opacity: 0.7 } }, tr('loading', 'Loading configuration…'))
      if (snap.status === 'unavailable') return h('p', { style: { opacity: 0.7 } }, tr('unavailable', 'This Host does not expose this plugin\'s configuration'))
      return h(Fields, {
        t,
        value: snap.value || {},
        writable: snap.writable !== false,
        mutate: form.mutate.bind(form),
        revision: snap.revision,
        fields: fieldSpecs(tr),
        loadCatalog,
      })
    }

    /** row 详情页表单：数据由 Owner 以 ConfigPageForm 传入。 */
    function RowForm({ form, t, loadCatalog }) {
      const tr = (key, fallback) => (typeof t === 'function' ? t(key) : fallback)
      const state = form && form.state
      if (state === undefined) return h('p', { style: { opacity: 0.7 } }, tr('loading', 'Loading configuration…'))
      if (state.status === 'unavailable') return h('p', { style: { opacity: 0.7 } }, tr('unavailable', 'This Host does not expose this plugin\'s configuration'))
      return h(Fields, {
        t,
        value: state.value || {},
        writable: state.writable !== false,
        mutate: (ops, revision) => form.mutate(ops, revision),
        revision: state.revision,
        fields: fieldSpecs(tr),
        loadCatalog,
      })
    }

    /** 列表与 row 摘要。 */
    function Summary({ value }) {
      return h('span', null, `read_image → ${value.model || 'qwen3-vl-4b'} @ ${value.baseUrl || 'http://127.0.0.1:8080/v1'}`)
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.models'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'vision-bridge: locale dictionaries')
        const t = ctx.locale.bind(NS)
        /** 读取 Host 的模型目录：所有已添加的 provider 及其模型。 */
        const loadCatalog = async () => {
          const response = await ctx.remote.models.catalog()
          if (!response || response.ok !== true) {
            throw new Error(response && response.error ? String(response.error.message || response.error.code) : 'catalog failed')
          }
          return response.value
        }

        // row 详情页：Owner 直接提供 ConfigPageForm。
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: ROW_KEY,
          locale: NS,
        }, props => (props.view === 'summary'
          ? h(Summary, { value: (props.form && props.form.state && props.form.state.value) || {} })
          : h(RowForm, { form: props.form, t: props.t || t, loadCatalog }))))

        // bundle 详情页：Owner 不传 form，必须经 configForms 服务接表单。
        ctx.inject(['configForms'], (scoped) => {
          const forms = scoped.configForms
          if (forms === undefined || typeof forms.get !== 'function' || typeof forms.whileServed !== 'function') return
          const form = forms.get(NAMESPACE)
          scoped.effect(() => forms.whileServed([NAMESPACE], () => scoped.slots.inject('plugins.bundle.config', () => scoped.slots.register({
            name: 'plugins.bundle.config',
            key: BUNDLE_KEY,
            locale: NS,
          }, props => h(BundleForm, { form, t: props.t || t, loadCatalog })))), 'vision-bridge: bundle config form')
        })
      },
    }
  },
})
