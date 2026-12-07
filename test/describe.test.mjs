import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeBytes } from '../index.js'

const config = {
  baseUrl: 'http://127.0.0.1:8080',
  model: 'qwen3-vl-4b',
  apiKey: '',
  prompt: '',
  maxTokens: 640,
  timeoutMs: 30_000,
}

async function withFetch(payload, run) {
  const original = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => payload })
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

test('describeBytes returns trimmed text for a normally finished description', async () => {
  const text = await withFetch(
    { choices: [{ message: { content: '  完整描述  ' }, finish_reason: 'stop' }] },
    () => describeBytes(config, new Uint8Array([1]), 'image/png', undefined, '', ''),
  )
  assert.equal(text, '完整描述')
})

test('describeBytes flags length-truncated output and points the model at a focused retry', async () => {
  const text = await withFetch(
    { choices: [{ message: { content: '半截描述' }, finish_reason: 'length' }] },
    () => describeBytes(config, new Uint8Array([1]), 'image/png', undefined, '', ''),
  )
  assert.match(text, /^半截描述/)
  assert.match(text, /被截断/)
  assert.match(text, /再次调用 read_image/)
})

test('describeBytes returns null when the server returns no usable content', async () => {
  const empty = await withFetch(
    { choices: [{ message: { content: '   ' }, finish_reason: 'stop' }] },
    () => describeBytes(config, new Uint8Array([1]), 'image/png', undefined, '', ''),
  )
  assert.equal(empty, null)

  const missing = await withFetch(
    { choices: [] },
    () => describeBytes(config, new Uint8Array([1]), 'image/png', undefined, '', ''),
  )
  assert.equal(missing, null)
})
