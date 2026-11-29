/**
 * Antigravity's reasoning levels, per FAMILY.
 *
 * The hub used to hand `low, medium, high` to every level-thinking model. The
 * reference (`ref-dsh-plugin-subscriptions/src/translate/antigravity-thinking.ts`)
 * establishes that the set differs per family, so the old behaviour over-offered on
 * two families and offered no way to switch thinking off at all. These pin the table
 * and the two rules that protect it from the prefix guess.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import './keep-alive.js'
import { antigravityEfforts, isLevelThinkingModel } from '../src/providers/agy/catalog.js'
import { agyFamilyEfforts, agyTierOf, groupAgyFamilies, parseAgyUserQuotaSummary, uniqueAgyLabels } from '../src/providers/agy.js'
import { mergeModelCatalog, resolveAgyModel } from '../src/providers/agy/models.js'
import { AccountTokenManager } from '../src/providers/accounts.js'
import { AgyAdapter } from '../src/providers/agy.js'
import type { AgySession } from '../src/auth/store.js'

const levels = (model: string): readonly string[] => resolveAgyModel('agy', model).reasoning?.efforts?.map(e => e.id) ?? []

/**
 * One adapter with no credentials: `resolveOwnModel` reads nothing but the pinned
 * table, so only the configured-default wiring is under test here.
 */
function adapterWith(defaultEffortOf?: (model: string) => string | undefined): AgyAdapter {
  const tokens = new AccountTokenManager<AgySession>({
    provider: 'agy',
    displayName: 'Antigravity',
    makeOptions: () => ({
      preemptMs: 5 * 60_000,
      refresh: async (session: AgySession) => session,
      isPermanent: () => false,
    }),
    onAccountRemoved: () => undefined,
  })
  return new AgyAdapter({
    models: [],
    streamIdleTimeoutMs: 30_000,
    tokens,
    discovery: false,
    ...defaultEffortOf === undefined ? {} : { defaultEffortOf },
  })
}

test('each family offers exactly the levels it accepts', () => {
  // claude and gpt-oss take ONE budget each, so offering three would let the user pick
  // a level the runtime cannot express.
  assert.deepEqual(antigravityEfforts('claude-opus-4-6-thinking'), ['off', 'high'])
  assert.deepEqual(antigravityEfforts('gpt-oss-120b-medium'), ['off', 'medium'])
  // The pro family has no third distinct level.
  assert.deepEqual(antigravityEfforts('gemini-pro-agent'), ['off', 'low', 'high'])
  assert.deepEqual(antigravityEfforts('gemini-3.1-pro'), ['off', 'low', 'high'])
  // The flash families take all three.
  assert.deepEqual(antigravityEfforts('gemini-3.8-flash-tiered'), ['off', 'low', 'medium', 'high'])
  assert.deepEqual(antigravityEfforts('gemini-2.5-flash'), ['off', 'low', 'medium', 'high'])
  // An id nothing matches gets NO picker rather than a default set.
  assert.deepEqual(antigravityEfforts('mystery-1'), [])
})

test('an id that names its own level is bound to that level only', () => {
  // `gemini-3.5-flash-low` IS the low variant: a three-way choice would be false.
  assert.deepEqual(antigravityEfforts('gemini-3.5-flash-low'), ['off', 'low'])
})

test('off is offered wherever any level is, so thinking can be disabled', () => {
  // The reference accepts `effort === 'off'` for every family. Its absence was why the
  // picker had no way to turn thinking OFF at all.
  for (const model of ['claude-opus-4-6-thinking', 'gpt-oss-120b-medium', 'gemini-pro-agent', 'gemini-3.8-flash-tiered']) {
    assert.equal(antigravityEfforts(model)[0], 'off', model)
  }
  // But never for a model that takes no level at all.
  assert.deepEqual(antigravityEfforts('mystery-1'), [])
})

test('the pinned catalog OUTRANKS the family regex, so a lite model keeps no picker', () => {
  // `gemini-3.1-flash-lite` matches the family regex but the pinned row says it has no
  // thinking support, and this was an adopted fix: sending `thinkingLevel` to it is a
  // 400. The family table must therefore never be consulted for a pinned row that
  // declares no level support.
  assert.equal(isLevelThinkingModel('gemini-3.1-flash-lite'), false)
  assert.deepEqual(levels('gemini-3.1-flash-lite'), [])
  // The same id via the table would have offered levels — which is exactly why the
  // gate exists.
  assert.ok(antigravityEfforts('gemini-3.1-flash-lite').length > 0)
})

test('the pinned level-thinking rows now carry their family sets, not one shared set', () => {
  assert.deepEqual(levels('claude-sonnet-4-6'), ['off', 'high'])
  assert.deepEqual(levels('claude-opus-4-6-thinking'), ['off', 'high'])
  assert.deepEqual(levels('gpt-oss-120b-medium'), ['off', 'medium'])
  assert.deepEqual(levels('gemini-pro-agent'), ['off', 'low', 'high'])
  assert.deepEqual(levels('gemini-3.8-flash-tiered'), ['off', 'low', 'medium', 'high'])
  assert.deepEqual(levels('gemini-3.5-flash-low'), ['off', 'low'])
})

test('the default effort is always one of the offered levels', () => {
  // The harness rejects a default outside the set, so this is an invariant, not a taste.
  for (const model of ['claude-sonnet-4-6', 'gpt-oss-120b-medium', 'gemini-pro-agent', 'gemini-3.8-flash-tiered', 'gemini-3.5-flash-low']) {
    const reasoning = resolveAgyModel('agy', model).reasoning
    assert.notEqual(reasoning, undefined, model)
    assert.equal(reasoning!.efforts.some(e => e.id === reasoning!.defaultEffort), true, model)
  }
})

test('the configured default thinking level reaches the resolved model', async () => {
  // This is the fix for "set the default to high, the picker keeps opening on
  // medium": the adapter declared `defaultEffortOf` and never called it, so the
  // pinned table's own `medium` hint was the only default Antigravity could ever
  // report. The override has to survive all the way to `resolveModel`, which is
  // what the model picker and the request path both read.
  const configured = adapterWith(model => (model === 'gemini-3.8-flash-tiered' ? 'high' : undefined))
  const resolved = await configured.resolveOwnModel('agy', 'gemini-3.8-flash-tiered')
  assert.equal(resolved.reasoning?.defaultEffort, 'high')
  // The LEVELS stay the table's, not the override's: an override is a default, not
  // a capability claim.
  assert.deepEqual(resolved.reasoning?.efforts.map(e => e.id), ['off', 'low', 'medium', 'high'])

  // No configured level: the table's own hint stands (medium, not the first entry).
  const plain = await adapterWith().resolveOwnModel('agy', 'gemini-3.8-flash-tiered')
  assert.equal(plain.reasoning?.defaultEffort, 'medium')

  // A configured level the family does not accept is DROPPED, not appended: it
  // would otherwise ride on every request and be rejected upstream.
  const stale = await adapterWith(() => 'ultra').resolveOwnModel('agy', 'gemini-3.5-flash-low')
  assert.deepEqual(stale.reasoning?.efforts.map(e => e.id), ['off', 'low'])
  assert.equal(stale.reasoning?.defaultEffort, 'low')

  // A model with no picker gains none from an override.
  const noLevels = await adapterWith(() => 'high').resolveOwnModel('agy', 'gemini-2.5-flash-lite')
  assert.equal(noLevels.reasoning, undefined)
})
test('agy: tiered ids become one family row with an effort axis', () => {
  const { singles, families } = groupAgyFamilies([
    { id: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
    { id: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)' },
    { id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
    { id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' },
    { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
  ])
  assert.equal(singles.length, 1, 'the untiered model is left alone')
  assert.equal(families.length, 1)
  assert.equal(families[0]?.family, 'gemini-4-hydrogen')
  assert.equal(families[0]?.name, 'Gemini 4 Hydrogen')
  assert.deepEqual([...(families[0]?.variants.keys() ?? [])], ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(agyFamilyEfforts(families[0]?.variants ?? new Map()).map(e => [e.id, e.name]), [
    ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra High'],
  ])
})

test('agy: a single-tier family keeps its own id instead of being renamed', () => {
  const { singles, families } = groupAgyFamilies([{ id: 'gemini-3.8-flash-low', name: 'Gemini 3.8 Flash' }])
  assert.equal(families.length, 0)
  assert.deepEqual(singles, [{ id: 'gemini-3.8-flash-low', name: 'Gemini 3.8 Flash' }])
})

test('agy: two rows sharing one label are told apart, and no id is dropped', () => {
  const rows = uniqueAgyLabels([
    { id: 'gemini-3.8-flash-low', name: 'Gemini 3.8 Flash' },
    { id: 'gemini-3.8-flash-medium', name: 'Gemini 3.8 Flash' },
    { id: 'claude-opus-4-6', name: 'Claude Opus 4.6' },
  ])
  assert.equal(rows.length, 3, 'nothing is hidden')
  assert.equal(rows[2]?.name, 'Claude Opus 4.6', 'a unique label is untouched')
  assert.equal(new Set(rows.map(row => row.name)).size, 3, 'every label is now distinct')
  assert.match(rows[0]?.name ?? '', /Gemini 3\.8 Flash \(/)
})

test('agy: the live maxTokens/maxOutputTokens survive into the roster and the resolved model', () => {
  // Measured on a live account: Antigravity publishes `maxTokens` (the combined
  // window) and `maxOutputTokens` on the SAME endpoint as the roster. They were
  // dropped, so `gemini-4-hydrogen-tiered-xhigh` resolved with no context
  // capacity and DSH could not compact when switching to it.
  const rows = mergeModelCatalog({
    models: {
      'gemini-4-hydrogen-tiered-xhigh': {
        displayName: 'Gemini 4 Hydrogen (XHigh)',
        maxTokens: 1_048_576,
        maxOutputTokens: 262_144,
        supportsImages: true,
        supportsThinking: true,
      },
      'gpt-oss-120b-medium': {
        displayName: 'GPT-OSS 120B',
        maxTokens: 131_072,
        maxOutputTokens: 32_768,
        supportsImages: false,
      },
    },
  })
  const xhigh = rows.find(row => row.id === 'gemini-4-hydrogen-tiered-xhigh')
  assert.equal(xhigh?.context?.contextWindow, 1_048_576)
  assert.equal(xhigh?.defaultMaxTokens, 262_144)
  assert.deepEqual(xhigh?.inputModalities, ['text', 'image'])
  // A model the endpoint marks text-only keeps no image modality, even though it
  // is unknown to the pinned table.
  const textOnly = rows.find(row => row.id === 'gpt-oss-120b-medium')
  assert.deepEqual(textOnly?.inputModalities, ['text'])

  // Resolving with the live row reports it; without one nothing is invented.
  assert.equal(resolveAgyModel('agy', 'gemini-4-hydrogen-tiered-xhigh', xhigh && {
    id: xhigh.id,
    name: xhigh.name,
    ...xhigh.context === undefined ? {} : { contextWindow: xhigh.context.contextWindow },
    ...xhigh.defaultMaxTokens === undefined ? {} : { maxOutputTokens: xhigh.defaultMaxTokens },
  }).context?.contextWindow, 1_048_576)
  assert.equal(resolveAgyModel('agy', 'gemini-4-hydrogen-tiered-xhigh').context, undefined)
})

test('agy: two ids for one tier fold into one family and keep every concrete id', () => {
  // The live endpoint publishes `…-high` AND `…-tiered-high`. The optional
  // `-tiered` marker is part of the id spelling, not the family name, or the
  // two forms became separate "models" with no metadata at all.
  assert.deepEqual(agyTierOf('gemini-4-hydrogen-tiered-xhigh'), {
    family: 'gemini-4-hydrogen',
    tier: 'xhigh',
  })
  assert.deepEqual(agyTierOf('gemini-4-hydrogen-high'), { family: 'gemini-4-hydrogen', tier: 'high' })
  const { families, singles } = groupAgyFamilies([
    { id: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen' },
    { id: 'gemini-4-hydrogen-tiered-high', name: 'Gemini 4 Hydrogen' },
    { id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen' },
    { id: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen' },
    { id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen' },
  ])
  assert.equal(singles.length, 0)
  assert.equal(families.length, 1, 'one row for the family, not two')
  assert.equal(families[0]?.family, 'gemini-4-hydrogen')
  assert.deepEqual([...(families[0]?.variants.keys() ?? [])], ['low', 'medium', 'high', 'xhigh'])
  // Every tier still resolves to a real upstream id, and prefers the plain
  // spelling over the `-tiered` variant that carries the level selector.
  assert.equal(families[0]?.variants.get('high'), 'gemini-4-hydrogen-high')
})

test('agy: a tier only published as -tiered still routes, and its metadata wins', async () => {
  // The `-tiered` id is the ONLY one that exists for some tiers on some
  // accounts; dropping it would leave the family without that level.
  const { families } = groupAgyFamilies([
    { id: 'gemini-4-hydrogen-tiered-low', name: 'Gemini 4 Hydrogen' },
    { id: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen' },
  ])
  assert.equal(families[0]?.variants.get('low'), 'gemini-4-hydrogen-tiered-low')

  // The picker row is the bare family id, which no upstream call accepts: the
  // adapter resolves it through a variant's live metadata instead.
  const adapter = adapterWith()
  const resolved = await adapter.resolveOwnModel('agy', 'gemini-4-hydrogen-tiered-xhigh')
  // No discovery and no configured row, so nothing is invented here.
  assert.equal(resolved.context, undefined, 'an unread capacity stays unreported')
})

test('agy: the roster rows carry the live capacity, so the editor shows it too', async () => {
  // `resolveOwnModel` alone is not enough: the model editor and the picker read
  // the ROSTER, and a row without a window is a model DSH cannot compact for.
  const tokens = new AccountTokenManager<AgySession>({
    provider: 'agy',
    displayName: 'Antigravity',
    makeOptions: () => ({
      preemptMs: 5 * 60_000,
      refresh: async (session: AgySession) => session,
      isPermanent: () => false,
    }),
    onAccountRemoved: () => undefined,
    io: {
      list: async () => [{ key: 'a1', session: { accessToken: 't', refreshToken: 'r', expiresAt: Date.now() + 3_600_000, projectId: 'p' } }],
      get: async () => ({ accessToken: 't', refreshToken: 'r', expiresAt: Date.now() + 3_600_000, projectId: 'p' }),
      save: async () => undefined,
      remove: async () => undefined,
    },
  })
  // The live endpoint's own shape: maxTokens is the combined window.
  const fetchFn = (() => Promise.resolve(new Response(JSON.stringify({
    models: {
      'gemini-4-hydrogen-low': { displayName: 'Gemini 4 Hydrogen (Low)', maxTokens: 1_048_576, maxOutputTokens: 262_144 },
      'gemini-4-hydrogen-high': { displayName: 'Gemini 4 Hydrogen (High)', maxTokens: 1_048_576, maxOutputTokens: 262_144 },
    },
  }), { status: 200 }))) as unknown as typeof fetch
  const adapter = new AgyAdapter({
    models: [],
    streamIdleTimeoutMs: 30_000,
    tokens,
    discovery: true,
    fetchFn,
  })
  const roster = await adapter.listOwnModels('agy', 'a1')
  const family = roster.find(row => row.id === 'gemini-4-hydrogen')
  assert.notEqual(family, undefined, 'the two tiers fold into one family row')
  assert.equal((family as { context?: { contextWindow: number } }).context?.contextWindow, 1_048_576)
  assert.equal((family as { defaultMaxTokens?: number }).defaultMaxTokens, 262_144)
})

test('agy: an unparsable legacy reset time is dropped, never a NaN instant', () => {
  const windows = parseAgyUserQuotaSummary({
    summaries: [
      { remainingFraction: 0.5, resetTime: 'not a date', displayName: 'Gemini' },
      { remainingFraction: 0.25, resetTime: '2026-12-01T00:00:00Z' },
    ],
  })
  assert.equal(windows.length, 2)
  assert.equal('resetsAt' in (windows[0] ?? {}), false, 'no NaN reaches the card')
  assert.equal(windows[1]?.resetsAt, Date.parse('2026-12-01T00:00:00Z'))
})