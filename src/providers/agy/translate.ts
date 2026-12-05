/**
 * Translate a DSH GenerateOptions into the Antigravity wrapped request.
 *
 * Envelope shape follows the actively-maintained OmniRoute wire format
 * (the archived opencode reference predates it): top-level `project`,
 * `requestId`, `model`, `userAgent`, `requestType`, with the Gemini-style
 * body under `request` (contents/systemInstruction/tools/generationConfig/
 * sessionId). `toolConfig` VALIDATED is attached when tools are present, and
 * Claude-path requests strip trailing model turns (Vertex rejects "assistant
 * message prefill").
 *
 * Thinking blocks are carried as-is (Gemini `thought` parts); nothing is
 * stripped or re-signed — that signature dance was an artifact of the
 * reference plugin's interception architecture (see docs/ARCHITECTURE.md).
 */

import { createHash, randomBytes } from 'node:crypto'
import type { GenerateOptions, ToolSchema } from '@deepseek-ai/dsh-llm'
import type { CompatibleContentBlock as ContentBlock, CompatibleMessage as Message } from '../../compat.js'
import { pairedToolCalls, toolResultOf } from '../../translate/resolved.js'
import type { ToolResultView } from '../../translate/resolved.js'
import { catalogModel, isLevelThinkingModel } from './catalog.js'
import { getToolSignature } from './signature-cache.js'

function generateAntigravityRequestId(): string {
  return `agent/${Date.now()}/${randomBytes(4).toString('hex')}`
}

const SKIP_THOUGHT_SIGNATURE_VALIDATOR = 'skip_thought_signature_validator'

/**
 * Whether this model validates thought signatures on replayed function calls.
 *
 * Gemini 3 introduced the requirement and Gemini 4 enforces it identically: a
 * session that replays tool calls made by ANOTHER model (so there is no
 * provider signature to reuse) is rejected with
 *
 *   HTTP 400 "Function call is missing a thought_signature in functionCall
 *   parts" … function call `default_api:bash`, position 186
 *
 * unless the first call of the step carries the placeholder
 * ({@link SKIP_THOUGHT_SIGNATURE_VALIDATOR}). The upstream reproduced this on
 * `gemini-4-argon-low` with a direct v1internal call: `thoughtSignature` omitted
 * → HTTP 400, placeholder → HTTP 200, i.e. Gemini 4 runs the same validation as
 * Gemini 3. Widening is the safe direction — an unnecessary placeholder is
 * accepted, a missing signature is not — so this matches Gemini 3 and every
 * later major version. Gemini 1.x/2.x and unversioned `gemini-<name>` never
 * asked for one and must not match.
 *
 * Upstream evidence (ref-dsh-plugin-subscriptions, 090d964..7639ed9): 0b8631a
 * "fix(antigravity): Gemini 4 也要 thought_signature, 重放外部工具调用不再 400
 * （issue #148）" widened src/translate/antigravity.ts `requiresThoughtSignatures`
 * from `/^gemini-3(?:[.-]|$)/i` to the pattern below.
 *
 * Latent in this plugin for two reasons, both recorded here rather than hidden:
 * the pinned catalog (agy/catalog.ts) has no Gemini 4 row, and the replay path
 * ({@link blockToParts}) currently degrades an uncached signature to an unsigned
 * functionCall instead of emitting the placeholder. This predicate is the seam a
 * placeholder emission would use; it is exported so the widened boundary is
 * pinned by a test instead of drifting back.
 * @param model - the request's model id, when known.
 * @returns whether the model validates replayed function calls.
 */
export function requiresThoughtSignatures(model?: string): boolean {
  return model !== undefined && /^gemini-(?:[3-9]|[1-9]\d+)(?:[.-]|$)/i.test(model)
}

function toolResultValue(result: ToolResultView): Record<string, unknown> {
  const text = result.content
    .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
    .map(b => b.text)
    .join('\n')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { result: text, ...result.isError === true ? { is_error: true } : {} }
  }
  if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>
  }
  return { output: parsed, ...result.isError === true ? { is_error: true } : {} }
}

export type AgyPart =
  | { text: string }
  | { thought: true; text: string }
  // thoughtSignature optional: a replayed functionCall may lack one when the
  // process-local cache lost it (e.g. after a DSH restart). The upstream then
  // rejects the call itself; the adapter must not abort the whole turn.
  | { thoughtSignature?: string; functionCall: { id: string; name: string; args: unknown } }
  | { functionResponse: { name: string; response: unknown } }
  | { inlineData: { mimeType: string; data: string } }

/** Image bytes pre-resolved from the durable attachment store, keyed by attachment id. */
export interface AgyResolvedImage {
  mediaType: string
  /** Pure base64 (no data: prefix). */
  data: string
}

export interface AgyContent {
  role: 'user' | 'model'
  parts: AgyPart[]
}

export interface AgyRequestBody {
  project?: string
  requestId?: string
  model: string
  userAgent?: string
  requestType?: 'agent'
  request: {
    contents: AgyContent[]
    systemInstruction?: { parts: Array<{ text: string }> }
    tools?: Array<{ functionDeclarations: Array<{ name: string; description: string; parameters: unknown }> }>
    toolConfig?: { functionCallingConfig: { mode: 'VALIDATED' } }
    generationConfig?: {
      temperature?: number
      maxOutputTokens?: number
      stopSequences?: string[]
      thinkingConfig?: { thinkingLevel: string; includeThoughts: boolean }
    }
    sessionId?: string
  }
}

/** Whether a model id belongs to a Claude-branded model (Vertex-hosted). */
export function isClaudeModel(model: string): boolean {
  return model.startsWith('claude-') || model.includes('/claude')
}

/**
 * Vertex (the Antigravity Claude backend) rejects conversations ending on an
 * assistant/model turn ("assistant message prefill"); never strip to empty.
 */
export function stripTrailingModelTurn(contents: AgyContent[]): AgyContent[] {
  while (contents.length > 1 && contents[contents.length - 1]?.role === 'model') {
    contents.pop()
  }
  return contents
}

/**
 * The Antigravity backend parses tool `parameters` as a strict protobuf
 * schema and rejects ANY unknown keyword with 400 (verified empirically:
 * `$schema`, `propertyNames`, `pattern`, `minLength`, ... each fail in turn).
 * Denylisting is whack-a-mole, so keep only the keywords the upstream
 * accepts. Container shapes are handled distinctly: `properties` is a
 * name->schema map (keys preserved), `items`/`additionalProperties` are
 * nested schemas (additionalProperties also accepts a boolean — live-verified
 * against the Antigravity upstream), `required`/`enum` are plain arrays.
 *
 * Keyword VALUES are also constrained by the protobuf shape (verified
 * empirically): `type` must be a single enum string (union arrays like
 * `["string","number"]` are rejected) and every `enum` item must be a
 * string (booleans/numbers are rejected). Values are normalized to the
 * nearest valid form instead of being dropped wholesale.
 */
// Exported for the contract invariant test (tests/adapter.test.ts); not part of
// the package public API (translate.ts is an internal module).
export const AGY_SCHEMA_ALLOWLIST = new Set([
  'type', 'format', 'title', 'description', 'nullable',
  'items', 'enum', 'default', 'properties', 'required', 'additionalProperties',
])
const AGY_SCHEMA_MAP_KEYS = new Set(['properties'])
const AGY_SCHEMA_NESTED_KEYS = new Set(['items', 'additionalProperties'])
const AGY_SCHEMA_LIST_KEYS = new Set(['required', 'enum'])

/** Numeric types widen to `number`: every integer is also a number. */
const NUMERIC_TYPES = new Set(['integer', 'number'])

function schemaObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** The strings one alternative is limited to (`enum` or `const`), or undefined when unconstrained. */
function stringChoices(schema: Record<string, unknown>): string[] | undefined {
  if (typeof schema.const === 'string') return [schema.const]
  const candidates = schema.enum
  return Array.isArray(candidates) && candidates.every(entry => typeof entry === 'string') ? candidates : undefined
}

/**
 * Fold schema alternatives into one shape this bridge can express, never narrower
 * than any alternative.
 *
 * Picking one branch would make the tool uncallable with the other branches'
 * values — worse than a looser contract the tool itself still validates. Objects
 * keep the union of their properties and only the fields EVERY alternative
 * requires; scalars of one type keep it (plus a union of the string choices);
 * anything heterogeneous becomes unconstrained.
 *
 * Ported from the reference (`c621ce2 fix(antigravity): widen tool-schema
 * alternatives instead of rejecting`), which replaced a hard rejection: this
 * route used to DROP `anyOf`/`oneOf` entirely through the allowlist below, so a
 * union-typed parameter arrived at the model with no type at all.
 *
 * @param variants - the alternatives to fold.
 * @returns the widest schema covering them all.
 */
function widenSchema(variants: readonly unknown[]): Record<string, unknown> {
  const members = variants.map(schemaObject)
  if (members.some(member => member === undefined) || members.length === 0) return {}
  const present = members as Record<string, unknown>[]
  const types = new Set(present.map(member => member.type))
  const type = types.size === 1
    ? present[0]?.type
    : [...types].every(entry => typeof entry === 'string' && NUMERIC_TYPES.has(entry)) ? 'number' : undefined
  if (typeof type !== 'string') return {}
  if (type === 'object') {
    const properties: Record<string, unknown> = {}
    for (const member of present) {
      const memberProperties = schemaObject(member.properties)
      if (memberProperties === undefined) continue
      for (const [name, property] of Object.entries(memberProperties)) {
        properties[name] = !Object.hasOwn(properties, name) || JSON.stringify(properties[name]) === JSON.stringify(property)
          ? property
          : widenSchema([properties[name], property])
      }
    }
    const required = present
      .map(member => Array.isArray(member.required) ? member.required.filter(entry => typeof entry === 'string') : [])
      .reduce((shared, next) => shared.filter(name => next.includes(name)))
    return {
      type,
      ...Object.keys(properties).length === 0 ? {} : { properties },
      ...required.length === 0 ? {} : { required },
    }
  }
  if (type === 'array') return { type, items: widenSchema(present.map(member => member.items ?? {})) }
  const choices = present.map(stringChoices)
  return choices.every(entry => entry !== undefined)
    ? { type, enum: [...new Set(choices.flat())] }
    : { type }
}

/** Merge `extra` into `schema`: properties and required accumulate, other keywords override. */
function absorbSchema(schema: Record<string, unknown>, extra: Record<string, unknown>): void {
  const { properties, required, ...rest } = extra
  Object.assign(schema, rest)
  const extraProperties = schemaObject(properties)
  if (extraProperties !== undefined) {
    schema.properties = { ...schemaObject(schema.properties) ?? {}, ...extraProperties }
  }
  if (Array.isArray(required)) {
    schema.required = [...new Set([...Array.isArray(schema.required) ? schema.required : [], ...required])]
  }
}

function sanitizeToolSchema(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema
  if (Array.isArray(schema)) return schema.map((entry) => sanitizeToolSchema(entry))

  let normalized = { ...(schema as Record<string, unknown>) }

  // An intersection holds every member's constraints at once.
  if (Array.isArray(normalized.allOf)) {
    const members = normalized.allOf.map(schemaObject).filter((member): member is Record<string, unknown> => member !== undefined)
    delete normalized.allOf
    for (const member of members) absorbSchema(normalized, member)
  }

  // Alternatives are folded, never dropped: see widenSchema.
  for (const keyword of ['anyOf', 'oneOf'] as const) {
    const alternatives = normalized[keyword]
    if (!Array.isArray(alternatives)) continue
    const variants = alternatives.filter(item => {
      const candidate = schemaObject(item)
      return candidate === undefined || candidate.type !== 'null'
    })
    delete normalized[keyword]
    const single = variants.length === 1 ? schemaObject(variants[0]) : undefined
    absorbSchema(normalized, single ?? widenSchema(variants))
  }

  // Normalize union types: upstream `type` is a single enum string (`"null"`
  // becomes the `nullable` keyword). A numeric union widens to `number`; a union
  // mixing unrelated types is left unconstrained rather than narrowed to the
  // first entry, which would silently reject the others' values.
  if (Array.isArray(normalized.type)) {
    const types = normalized.type.filter((entry): entry is string => typeof entry === 'string' && entry !== 'null')
    const widened = types.length === 1 ? types[0]
      : types.length > 1 && types.every(entry => NUMERIC_TYPES.has(entry)) ? 'number' : undefined
    if (widened === undefined) delete normalized.type
    else normalized.type = widened
  }

  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(normalized)) {
    if (!AGY_SCHEMA_ALLOWLIST.has(key)) continue
    if (AGY_SCHEMA_MAP_KEYS.has(key)) {
      const map: Record<string, unknown> = {}
      for (const [name, child] of Object.entries(value as Record<string, unknown>)) {
        map[name] = sanitizeToolSchema(child)
      }
      result[key] = map
      continue
    }
    if (AGY_SCHEMA_NESTED_KEYS.has(key)) {
      result[key] = sanitizeToolSchema(value)
      continue
    }
    if (AGY_SCHEMA_LIST_KEYS.has(key)) {
      // Upstream `enum` items must be strings; filter the rest and omit an
      // empty enum entirely (an empty array would be rejected too).
      if (key === 'enum' && Array.isArray(value)) {
        const filtered = value.filter((v): v is string => typeof v === 'string')
        if (filtered.length > 0) result[key] = filtered
      } else {
        result[key] = value
      }
      continue
    }
    result[key] = value
  }
  return result
}

/** Collect tool-call names by id so tool-result blocks can name their function. */
function buildToolNameIndex(messages: readonly Message[]): Map<string, string> {
  const index = new Map<string, string>()
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === 'tool-call') {
        index.set(block.id, block.name)
      }
    }
  }
  return index
}

function blockToParts(
  block: ContentBlock,
  toolNames: Map<string, string>,
  images: Map<string, AgyResolvedImage>,
  model?: string,
): AgyPart[] {
  switch (block.type) {
    case 'text':
      return [{ text: block.text }]
    case 'reasoning':
      return [{ thought: true, text: block.text }]
    case 'tool-call': {
      if (!block.name || block.name.trim() === '') return []
      // Upstream parses functionCall.args as google.protobuf.Struct and
      // rejects a raw string with 400. Guarantee an object: parse the string
      // form, fall back to {} when it is truncated/malformed (the failure
      // mode for long multi-turn histories).
      let args: unknown = {}
      if (typeof block.arguments === 'object' && block.arguments !== null && !Array.isArray(block.arguments)) {
        args = block.arguments
      } else if (typeof block.arguments === 'string') {
        try {
          const parsed: unknown = JSON.parse(block.arguments)
          if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
            args = parsed
          }
        } catch {
          // truncated/malformed JSON -> empty object
        }
      }
      // Antigravity requires functionCall parts without a thoughtSignature
      // (400, "missing a thought_signature"). Replay the signature captured
      // for this tool call id on the PREVIOUS turn (signature-cache.ts). The
      // cache is process-local and evaporates on a DSH restart, so a historical
      // turn re-sent after a reload has no entry — degrade to an unsigned
      // functionCall rather than failing the whole turn. The request still goes
      // out (the caller surfaces any upstream error) instead of aborting here.
      const signature = getToolSignature(block.id)
      const functionCall = { id: block.id, name: block.name, args }
      return signature !== undefined && signature.length > 0
        ? [{ thoughtSignature: signature, functionCall }]
        : [{ functionCall }]
    }
    case 'tool-result': {
      const name = toolNames.get(block.toolCallId) ?? block.toolCallId
      if (!name || name.trim() === '') return []
      return [{
        functionResponse: {
          name,
          response: toolResultValue({
            toolCallId: block.toolCallId,
            ...block.isError === undefined ? {} : { isError: block.isError },
            content: block.content,
          }),
        },
      }]
    }
    case 'image': {
      // Bytes are pre-resolved by the adapter before translation; a missing
      // entry breaks that invariant and must fail loudly, never silently drop.
      const resolved = images.get(block.attachment.attachmentId)
      if (!resolved) {
        throw new Error(`agy translate: unresolved image attachment "${block.attachment.attachmentId}"`)
      }
      return [{ inlineData: { mimeType: resolved.mediaType, data: resolved.data } }]
    }
    default:
      return [] // unknown block types (merge-extensible) are skipped
  }
}

function messageToContent(
  message: Message,
  toolNames: Map<string, string>,
  images: Map<string, AgyResolvedImage>,
  model?: string,
): AgyContent | null {
  const result = toolResultOf(message)
  if (result) {
    const name = toolNames.get(result.toolCallId) ?? result.toolCallId
    if (!name || name.trim() === '') return null
    return {
      role: 'user',
      parts: [{
        functionResponse: {
          name,
          response: toolResultValue(result as unknown as ToolResultView),
        },
      }],
    }
  }

  const parts = message.content.flatMap((block) =>
    // Non-user images are out of scope by policy (docs ANTIGRAVITY-API §3.2):
    // skip them like any other untranslatable block instead of tripping the
    // unresolved-map guard, which protects only the user-image invariant.
    block.type === 'image' && message.role !== 'user'
      ? []
      : blockToParts(block, toolNames, images, model),
  )
  if (parts.length === 0) return null
  const role = message.role === 'assistant' ? 'model' : 'user'
  return { role, parts }
}

/**
 * Builtin Gemini tools must not shadow functionDeclarations names (upstream
 * treats them as native tools; verified by OmniRoute's GEMINI_BUILTIN_TOOL_NAMES).
 */
const AGY_BUILTIN_TOOL_NAMES = new Set(['google_search', 'web_search', 'search_web', 'googleSearch'])

/** Level-thinking: single id + selectable low/medium/high via thinkingLevel (catalog thinking:'level'). */
const LEVEL_THINKING_LEVELS = new Set(['low', 'medium', 'high'])

/**
 * Output-budget headroom added for a thinking level, in tokens.
 *
 * Gemini's `maxOutputTokens` counts the THINKING tokens too (measured on one
 * account: `thinkingLevel: high` produced 2 150 characters of thoughts beside
 * 2 440 of prose, and a 1 024-token cap spent 1 420 on thoughts and emitted NO
 * prose at all). These are reserve sizes, not model limits: enough for a level's
 * typical reasoning, so the reply gets the budget the caller asked for instead
 * of whatever the think left over.
 */
const THINKING_HEADROOM: Readonly<Record<'low' | 'medium' | 'high', number>> = Object.freeze({
  low: 2_048,
  medium: 8_192,
  high: 16_384,
})

/**
 * Ceiling for the combined `maxOutputTokens`.
 *
 * The model's own published cap is 262 144, but a reservation is added on top of
 * the reply budget, so the sum is bounded here to stay inside what the endpoint
 * accepts rather than sending an out-of-range request.
 */
const AGY_MAX_OUTPUT_TOKENS = 262_144

/** Upstream functionDeclarations names are `[a-zA-Z0-9_]` and ≤64 chars (OmniRoute-verified). */
const AGY_TOOL_NAME_MAX_LENGTH = 64

/** Sanitize a tool name to the upstream charset/length; dedupe via a short hash. */
function sanitizeToolName(name: string, seen: Set<string>): string {
  let candidate = name.replace(/[^a-zA-Z0-9_]/g, '_') || 'tool'
  if (candidate.length > AGY_TOOL_NAME_MAX_LENGTH || seen.has(candidate)) {
    const hash = createHash('sha256').update(candidate).digest('hex').slice(0, 8)
    const prefix = candidate.slice(0, AGY_TOOL_NAME_MAX_LENGTH - hash.length - 1)
    candidate = `${prefix}_${hash}`
    let i = 2
    while (seen.has(candidate)) candidate = `${prefix}_${i++}_${hash}`
  }
  seen.add(candidate)
  return candidate
}

function toolsToDeclarations(tools: ToolSchema[] | undefined): AgyRequestBody['request']['tools'] {
  if (!tools || tools.length === 0) return undefined
  const seenNames = new Set<string>()
  const declarations = []
  for (const tool of tools) {
    if (AGY_BUILTIN_TOOL_NAMES.has(tool.name)) continue
    declarations.push({
      name: sanitizeToolName(tool.name, seenNames),
      description: tool.description,
      parameters: sanitizeToolSchema(tool.parameters),
    })
  }
  if (declarations.length === 0) return undefined
  return [{ functionDeclarations: declarations }]
}

/** Build the wrapped Antigravity request body for one call. */
export function toAgyRequestBody(
  options: GenerateOptions,
  context: { projectId?: string; sessionId?: string; images?: Map<string, AgyResolvedImage> },
): AgyRequestBody {
  const { names: toolNames } = pairedToolCalls(options.messages)
  const images = context.images ?? new Map<string, AgyResolvedImage>()
  let contents = options.messages
    .map((message) => messageToContent(message, toolNames, images, options.model))
    .filter((c): c is AgyContent => c !== null)
  if (isClaudeModel(options.model)) {
    contents = stripTrailingModelTurn(contents)
  }

  const tools = toolsToDeclarations(options.tools)
  const generationConfig: NonNullable<AgyRequestBody['request']['generationConfig']> = {}
  if (options.temperature !== undefined) generationConfig.temperature = options.temperature
  // Level-thinking: map the DSH reasoning effort to thinkingConfig.
  const effort = options.reasoningEffort?.toLowerCase()
  const thinks = effort !== undefined && LEVEL_THINKING_LEVELS.has(effort)
  if (options.maxTokens !== undefined) {
    const isClaude = isClaudeModel(options.model)
    // GEMINI COUNTS THINKING INSIDE `maxOutputTokens`. DSH's `maxTokens` is the
    // REPLY budget, so sending it verbatim let a long think eat the whole
    // allowance and the prose stopped after a few hundred characters (measured:
    // maxTokens 1024 produced 1420 characters of thoughts and ZERO text, ending
    // `max-tokens`; the same prompt with no cap wrote 2440 characters).
    // Reserve headroom for the think, scaled by the level the caller chose.
    const replyBudget = isClaude ? Math.min(options.maxTokens, 64000) : options.maxTokens
    generationConfig.maxOutputTokens = thinks
      ? Math.min(replyBudget + THINKING_HEADROOM[effort as keyof typeof THINKING_HEADROOM], AGY_MAX_OUTPUT_TOKENS)
      : replyBudget
  }
  if (options.stop !== undefined && options.stop.length > 0) generationConfig.stopSequences = options.stop
  let wireModel = options.model
  if (wireModel === 'gemini-3.5-flash-low' || wireModel === 'gemini-3.5-flash') {
    if (effort === 'low') wireModel = 'gemini-3.5-flash-extra-low'
    else if (effort === 'high') wireModel = 'gemini-3-flash-agent'
    else wireModel = 'gemini-3.5-flash-low'
  } else if (wireModel === 'gemini-pro-agent' || wireModel === 'gemini-3.1-pro') {
    if (effort === 'low') wireModel = 'gemini-3.1-pro-low'
    else wireModel = 'gemini-pro-agent'
  }

  if (effort && LEVEL_THINKING_LEVELS.has(effort)) {
    generationConfig.thinkingConfig = { thinkingLevel: effort, includeThoughts: true }
  }
  return {
    ...context.projectId ? { project: context.projectId } : {},
    requestId: generateAntigravityRequestId(),
    model: wireModel,
    userAgent: 'antigravity',
    requestType: 'agent',
    request: {
      contents,
      ...(options.system ? { systemInstruction: { parts: [{ text: options.system }] } } : {}),
      ...(tools ? { tools } : {}),
      ...(tools ? { toolConfig: { functionCallingConfig: { mode: 'VALIDATED' } } } : {}),
      ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
      ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    },
  }
}
