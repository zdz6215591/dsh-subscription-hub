/**
 * Model display names: a machine id must read as a name, and the id must never
 * change.
 *
 * Measured cases: Mistral's `/v1/models` publishes `name` as a byte-for-byte copy
 * of `id` for the third-party models it proxies (`deepseek-v4-1-flash-1017`);
 * Antigravity omits `displayName` on several rows entirely; and Trae, Qoder,
 * CodeBuddy and Kiro publish hyphenated names such as `DeepSeek-V4-Pro`. None of
 * those should reach the picker as a slug.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { beautifyModelSlug, displayNameForId } from '../src/providers/common.js'
import { toKiroModelInfo } from '../src/providers/kiro/catalog.js'
import { toTraeModelInfo } from '../src/providers/trae/catalog.js'

test('the route projections apply the display rule to their own rows', () => {
  // These are the four routes reported as still showing hyphens. Each one goes
  // through a projection; the test pins that the projection formats the label.
  const trae = toTraeModelInfo({
    id: 'DeepSeek-V4-Flash-Official',
    name: 'DeepSeek-V4-Flash',
    functionName: 'solo_work_remote',
  }, 'trae')
  assert.equal(trae.name, 'DeepSeek V4 Flash')
  assert.equal(trae.id, 'DeepSeek-V4-Flash-Official', 'the wire id keeps its shape')

  const kiro = toKiroModelInfo({ id: 'claude-sonnet-4-5', name: 'Claude-Sonnet-4-5', supportsImages: true }, 'kiro')
  assert.equal(kiro.name, 'Claude Sonnet 4.5')
  assert.equal(kiro.id, 'claude-sonnet-4-5')
})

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
  // No hyphen survives into a display name, even in a compound product name.
  assert.equal(beautifyModelSlug('gpt-oss-120b-medium'), 'GPT OSS 120B Medium')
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

test('a hyphenated vendor name is displayed with spaces, never with the hyphen', () => {
  // A person would write these with spaces. Only the label changes; the id the
  // request carries is untouched.
  assert.equal(displayNameForId('x', 'GLM-5.3'), 'GLM 5.3')
  assert.equal(displayNameForId('x', 'DeepSeek-Flash (dfmodel)'), 'DeepSeek Flash (dfmodel)')
  assert.equal(displayNameForId('x', 'DeepSeek-V4-Pro'), 'DeepSeek V4 Pro')
  assert.equal(displayNameForId('x', 'Kimi-K2.8-Preview'), 'Kimi K2.8 Preview')
  assert.equal(displayNameForId('x', 'Qwen3.8-Max'), 'Qwen3.8 Max')
  // A `major-minor` pair becomes the dotted version a reader expects.
  assert.equal(displayNameForId('x', 'Claude-3-5-Sonnet'), 'Claude 3.5 Sonnet')
  assert.equal(displayNameForId('x', 'claude-sonnet-4-5'), 'Claude Sonnet 4.5')
  // A name that already reads correctly is unchanged.
  for (const name of ['Grok 4.5', 'Claude Sonnet 4.6', 'Gemini 4 Hydrogen', 'Auto']) {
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
