/**
 * Model display names: a name the upstream copies from the id must read as a
 * name, and the id must never change.
 *
 * Measured case: Mistral's `/v1/models` publishes `name` as a byte-for-byte copy
 * of `id` for the third-party models it proxies, so the picker showed
 * `deepseek-v4-1-flash-1017`. Antigravity omits `displayName` on several rows
 * entirely. Both read as slugs.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { beautifyModelSlug, displayNameForId } from '../src/providers/common.js'

test('a slug copied into the name is beautified', () => {
  // The reported case, exactly.
  assert.equal(displayNameForId('deepseek-v4-1-flash-1017', 'deepseek-v4-1-flash-1017'), 'DeepSeek V4.1 Flash 1017')
  // A version carrying several parts keeps them together.
  assert.equal(beautifyModelSlug('deepseek-v4-1'), 'DeepSeek V4.1')
  // A bare `major-minor` pair after a vendor is a version too.
  assert.equal(beautifyModelSlug('glm-5-2'), 'GLM 5.2')
  assert.equal(beautifyModelSlug('zai-glm-5-3'), 'ZAI GLM 5.3')
  assert.equal(beautifyModelSlug('zai-glm-5-3-flash'), 'ZAI GLM 5.3 Flash')
})

test('a date or snapshot segment stays its own word', () => {
  assert.equal(beautifyModelSlug('codestral-2508'), 'Codestral 2508')
  assert.equal(beautifyModelSlug('mistral-large-4'), 'Mistral Large 4')
  // `8x22b` is a size, not a version: the `x` keeps it one word.
  assert.equal(beautifyModelSlug('open-mixtral-8x22b'), 'Open Mixtral 8x22b')
})

test('vendor initialisms keep their spelling', () => {
  assert.equal(beautifyModelSlug('glm-5-3'), 'GLM 5.3')
  assert.equal(beautifyModelSlug('gpt-oss-120b-medium'), 'GPT-OSS 120B Medium')
  assert.equal(beautifyModelSlug('minimax-m3'), 'MiniMax M3')
  assert.equal(beautifyModelSlug('kimi-k3'), 'Kimi K3')
  assert.equal(beautifyModelSlug('qwen3-8-max'), 'Qwen3 8 Max')
})

test('a route keeps the id it received while only the label changes', async () => {
  // The contract that makes this safe: a request still carries the slug.
  const { toMistralModelInfo } = await import('../src/providers/mistral.js')
  const info = toMistralModelInfo({
    id: 'deepseek-v4-1-flash-1017',
    name: 'deepseek-v4-1-flash-1017',
    supportsImages: false,
    supportsReasoning: false,
  }, 'mistral')
  assert.equal(info.id, 'deepseek-v4-1-flash-1017', 'the wire id is untouched')
  assert.equal(info.name, 'DeepSeek V4.1 Flash 1017')
})

test('a name a human wrote is left exactly as upstream sent it', () => {
  // Only a bare slug is rewritten: an upstream that NAMED its model is
  // authoritative, and re-casing it would be us overriding a vendor.
  for (const name of ['Grok 4.5', 'Claude Sonnet 4.6', 'GLM-5.3', 'Gemini 4 Hydrogen', 'Auto', 'DeepSeek-Flash (dfmodel)']) {
    assert.equal(displayNameForId('some-id', name), name, name)
  }
  // An empty name falls back to the id's readable form rather than an empty label.
  assert.equal(displayNameForId('deepseek-v4-1-flash-1017', ''), 'DeepSeek V4.1 Flash 1017')
})

test('beautifying never invents a version and is idempotent on an ordinary label', () => {
  // A slug with no version keeps no version.
  assert.equal(beautifyModelSlug('auto'), 'Auto')
  // The function is applied to a label, not to its own output: feeding the result
  // back must not double a dot or mangle the spacing.
  const once = beautifyModelSlug('deepseek-v4-1-flash-1017')
  assert.equal(displayNameForId('deepseek-v4-1-flash-1017', once), once)
})
