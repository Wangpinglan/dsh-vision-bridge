import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildVisionInstruction,
  createLruCache,
  digestFromPath,
  placeholderText,
  replaceImagesWithPlaceholders,
  sniffMediaType,
} from '../lib/pure.js'

const bytes = (...values) => Uint8Array.from(values)
const HEX64 = 'a'.repeat(64)

test('sniffMediaType detects the four accepted formats from magic bytes', () => {
  assert.equal(sniffMediaType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), 'image/png')
  assert.equal(sniffMediaType(bytes(0xff, 0xd8, 0xff, 0xe0)), 'image/jpeg')
  assert.equal(sniffMediaType(bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61)), 'image/gif')
  assert.equal(
    sniffMediaType(bytes(0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50)),
    'image/webp',
  )
})

test('sniffMediaType rejects short and unsupported payloads', () => {
  assert.equal(sniffMediaType(bytes()), undefined)
  assert.equal(sniffMediaType(bytes(0x89, 0x50)), undefined)
  assert.equal(sniffMediaType(bytes(0x42, 0x4d, 0x36)), undefined)
})

test('digestFromPath accepts the placeholder, sha256, and object-path forms', () => {
  assert.equal(digestFromPath('attachment:sha256:deadbeef'), 'deadbeef')
  assert.equal(digestFromPath(`attachment:${HEX64}`), HEX64)
  assert.equal(digestFromPath(`sha256:${HEX64}`), HEX64)
  assert.equal(digestFromPath(`/home/u/.dsh/attachments/v1/objects/aa/${HEX64}`), HEX64)
})

test('digestFromPath returns undefined for plain paths and malformed input', () => {
  assert.equal(digestFromPath('/tmp/photo.png'), undefined)
  assert.equal(digestFromPath('attachment:sha256:xyz'), undefined)
  assert.equal(digestFromPath('attachment:sha256:ABCDEF12'), undefined)
  assert.equal(digestFromPath(42), undefined)
  assert.equal(digestFromPath(undefined), undefined)
})

test('placeholderText carries the attachment id and the read_image instruction', () => {
  const text = placeholderText({ attachmentId: 'sha256:deadbeef' })
  assert.match(text, /image omitted/)
  assert.match(text, /attachment sha256:deadbeef/)
  assert.match(text, /read_image/)
  assert.match(text, /"attachment:sha256:deadbeef"/)
  assert.match(placeholderText(undefined), /sha256:unknown/)
})

test('replaceImagesWithPlaceholders swaps image blocks and keeps other blocks', () => {
  const messages = [{
    role: 'user',
    content: [
      { type: 'image', attachment: { attachmentId: 'sha256:11111111' } },
      { type: 'text', text: '这是什么' },
    ],
  }]
  const result = replaceImagesWithPlaceholders(messages)
  assert.equal(result.changed, true)
  assert.deepEqual(result.messages[0].content.map(block => block.type), ['text', 'text'])
  assert.equal(result.messages[0].content[1].text, '这是什么')
  assert.match(result.messages[0].content[0].text, /attachment:sha256:11111111/)
})

test('replaceImagesWithPlaceholders leaves image-free input identical', () => {
  const messages = [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]
  const result = replaceImagesWithPlaceholders(messages)
  assert.equal(result.changed, false)
  assert.equal(result.messages, messages)
})

test('replaceImagesWithPlaceholders tolerates non-message content', () => {
  const messages = [{ role: 'user', content: 'plain string' }, { role: 'assistant' }]
  const result = replaceImagesWithPlaceholders(messages)
  assert.equal(result.changed, false)
  assert.equal(result.messages, messages)
})

test('replaceImagesWithPlaceholders rewrites every image across messages', () => {
  const messages = [
    { content: [{ type: 'image', attachment: { attachmentId: 'sha256:aaaaaaaa' } }] },
    { content: [{ type: 'image', attachment: { attachmentId: 'sha256:bbbbbbbb' } }, { type: 'text', text: 'x' }] },
  ]
  const result = replaceImagesWithPlaceholders(messages)
  assert.equal(result.changed, true)
  const texts = result.messages.flatMap(message => message.content.map(block => block.text))
  assert.equal(texts.length, 3)
  assert.ok(texts.some(text => text.includes('sha256:aaaaaaaa')))
  assert.ok(texts.some(text => text.includes('sha256:bbbbbbbb')))
})

test('buildVisionInstruction lets a model prompt win outright', () => {
  const built = buildVisionInstruction('deployment default', 'read the text', 'user question', 'built-in')
  assert.equal(built.instruction, 'read the text')
  assert.equal(built.context, '')
})

test('buildVisionInstruction falls back to the deployment default and the user context', () => {
  const built = buildVisionInstruction('deployment default', '', '  user question  ', 'built-in')
  assert.equal(built.instruction, 'deployment default')
  assert.equal(built.context, 'user question')
  const bare = buildVisionInstruction('', undefined, undefined, 'built-in')
  assert.equal(bare.instruction, 'built-in')
  assert.equal(bare.context, '')
})

test('createLruCache keeps the most recent entries and evicts the oldest', () => {
  const cache = createLruCache(2)
  cache.set('a', '1')
  cache.set('b', '2')
  assert.equal(cache.get('a'), '1')
  cache.set('c', '3')
  assert.equal(cache.get('b'), undefined)
  assert.equal(cache.get('a'), '1')
  assert.equal(cache.get('c'), '3')
  assert.equal(cache.size(), 2)
})

test('createLruCache returns undefined for a missing key', () => {
  const cache = createLruCache(1)
  assert.equal(cache.get('missing'), undefined)
  assert.equal(cache.size(), 0)
})
