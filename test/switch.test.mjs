import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'

/**
 * 构造最小 Cordis 外壳：记录 agent/created、agent/pre-step 监听器，
 * 统计 read_image 变体与 systemPrompt 段落的注册/卸载次数。
 * @param {{ providers?: string[], modalitiesByProvider?: Record<string, string[] | undefined> }} options
 */
function harness({ providers = [], modalitiesByProvider = {} } = {}) {
  const listeners = {}
  const counts = { registered: 0, disposed: 0, sections: 0, removed: 0 }
  let selection = { provider: 'strata', model: 'qwen4-35b-a3b-ud-iq4_xs' }

  const llm = {
    prepareCall: async () => ({ stream: () => {} }),
    resolveModelInfo: async (provider, model) => ({
      provider,
      id: model,
      name: model,
      inputModalities: Object.hasOwn(modalitiesByProvider, provider)
        ? modalitiesByProvider[provider]
        : undefined,
    }),
  }
  const tools = {
    /** @type {object | undefined} */
    last: undefined,
    register(tool) {
      this.last = tool
      counts.registered += 1
      return () => { counts.disposed += 1 }
    },
  }
  const agent = {
    ctx: {
      get: name => (name === 'tools' ? tools : undefined),
      tools,
      inject: (_deps, callback) => {
        callback({
          effect: run => {
            run()
            counts.sections += 1
            return () => { counts.removed += 1 }
          },
          systemPrompt: { section: () => {} },
        })
      },
    },
    model: { current: () => ({ ...selection }) },
  }
  const ctx = {
    get: name => (name === 'llm' ? llm : name === 'agents' ? { list: () => [] } : undefined),
    on: (event, callback) => { listeners[event] = callback },
    effect: () => {},
  }

  apply(ctx, { baseUrl: 'http://127.0.0.1:8080', model: 'qwen3-vl-4b', providers })

  const created = async () => listeners['agent/created']({ agent, signal: new AbortController().signal })
  const preStep = async () => listeners['agent/pre-step']({ agent, signal: new AbortController().signal }, () => {})
  const select = next => { selection = next }

  return { counts, created, preStep, select, tools }
}

test('the registered read_image declares host independent and drops the retired environment field', async () => {
  const { tools, created } = harness({ providers: ['strata'] })

  await created()
  assert.equal(tools.last.host, 'independent')
  assert.equal(Object.hasOwn(tools.last, 'environment'), false)
})

test('listed provider installs the variant on creation and uninstalls it after the model switches away', async () => {
  const { counts, created, preStep, select } = harness({ providers: ['strata'] })

  await created()
  assert.equal(counts.registered, 1)
  assert.equal(counts.sections, 1)

  select({ provider: 'deepseek-account', model: 'deepseek-flash' })
  await preStep()
  assert.equal(counts.disposed, 1)
  assert.equal(counts.removed, 1)

  select({ provider: 'strata', model: 'qwen4-35b-a3b-ud-iq4_xs' })
  await preStep()
  assert.equal(counts.registered, 2)
  assert.equal(counts.sections, 2)
})

test('a listed agent created on a non-target route never installs the variant', async () => {
  const { counts, created, select } = harness({ providers: ['strata'] })
  select({ provider: 'deepseek-account', model: 'deepseek-flash' })
  await created()
  assert.equal(counts.registered, 0)
  assert.equal(counts.sections, 0)
})

test('empty provider list follows declared modalities and uninstalls when a native vision route takes over', async () => {
  const { counts, created, preStep, select } = harness({
    providers: [],
    modalitiesByProvider: { strata: ['text'], 'deepseek-account': ['text', 'image'] },
  })

  await created()
  assert.equal(counts.registered, 1)

  select({ provider: 'deepseek-account', model: 'deepseek-flash' })
  await preStep()
  assert.equal(counts.disposed, 1)
  assert.equal(counts.removed, 1)

  select({ provider: 'strata', model: 'qwen4-35b-a3b-ud-iq4_xs' })
  await preStep()
  assert.equal(counts.registered, 2)
})
