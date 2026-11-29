/**
 * Trae CN wire protocol: the shared header set, the `llm_utils_chat` body
 * builder, and the named-SSE decoder.
 *
 * Trae's chat endpoint is NOT OpenAI-compatible: it takes a small fixed
 * envelope (`messages` / `model` / `config_name` / `function` / `stream`) and
 * answers with named SSE events (`output`, `token_usage`, `done`, `error`)
 * rather than OpenAI chunks. Reverse-engineered from the Trae CN desktop client
 * and cross-checked against dingminhua/dsh-connect-trae (MIT) `protocol.ts` /
 * `sse.ts` / `solo.ts` and Wang-JQ77/dsh-trae-api (MIT) `trae-client.js`.
 */

import { randomUUID } from 'node:crypto'
import { release } from 'node:os'

/** CN chat gateway (shared by the Trae CN IDE and TRAE SOLO CN channels). */
export const TRAE_CHAT_BASE = 'https://trae-api-cn.mchost.guru'
/** CN SOLO remote model directory base. */
export const TRAE_REMOTE_BASE = 'https://solo.trae.cn/api/remote/v1'
/** CN pay/entitlement base (read-only usage + check-in). */
export const TRAE_PAY_BASE = 'https://api.trae.cn'

/** Chat endpoint: one request = one turn. */
export const TRAE_CHAT_PATH = '/api/agent/v3/llm_utils_chat'
/** Model directory endpoint (returns the callable `config_info_list`). */
export const TRAE_MODELS_PATH = '/api/ide/v1/get_detail_param'

/** The app id every Trae client sends. */
export const TRAE_APP_ID = '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8'
/** Plugin channel marker. */
export const TRAE_PLUGIN_CHANNEL = 'icube-ai'
/**
 * Numeric version code fallback. The upstream binds `x-*-version-code` as a
 * NUMBER, so a dotted build string (`2.3.76922`) is rejected; keep it digits.
 */
export const TRAE_VERSION_CODE = '20260716'
/** Client version reported in `User-Agent` / `x-app-version`. */
export const TRAE_CLIENT_VERSION = '3.3.67'

/** Directory functions whose rosters are unioned for the SOLO channel, in precedence order. */
export const TRAE_SOLO_DIRECTORY_FUNCTIONS: readonly string[] = ['solo_work_remote', 'solo_work_lite']
/** The default SOLO function when a model's own listing function is unknown. */
export const TRAE_SOLO_FUNCTION = 'solo_work_lite'
/** Directory functions probed for the IDE channel. */
export const TRAE_IDE_DIRECTORY_FUNCTIONS: readonly string[] = ['inline_chat', 'chat']

/**
 * Device identity the headers carry. Resolved from the installed app when one is
 * present (see `identity.ts`), and derived per account otherwise.
 */
export interface TraeDeviceIdentity {
  machineId: string
  deviceId: string
  /** The app version the real client reports; falls back to the pinned constant. */
  appVersion?: string
  /** `Windows 10.0.26100`, not `win32 <hostname>`. */
  osVersion?: string
  /** `mac` / `windows` / `linux`. */
  deviceType?: string
}

/**
 * The `reasoning_effort` values Trae's client sends on the wire.
 *
 * Trae's own vocabulary is five levels — `low / medium / high / extra_high /
 * max`, evidenced in its client bundle's `reasoning_effort` i18n keys and
 * published per model from a remote config — so all five are named here.
 * Leaving `medium` and `max` out meant a level upstream could disclose was
 * either filtered at parse time or, worse, shipped back under a name the
 * vocabulary never bound.
 *
 * A level this table does not name has NO wire spelling and is therefore
 * dropped rather than guessed: see {@link traeWireEffort}. Ported from
 * LaoDing/dsh-connect-trae (MIT) `src/catalog.ts` `WIRE_EFFORT_MAP` at commit
 * `d0ea14c` (`fix(reasoning): 思考档位词表配平，未知档位不再静默降档成 high`).
 */
export const TRAE_WIRE_EFFORTS: Readonly<Record<string, string>> = Object.freeze({
  low: 'light',
  medium: 'medium',
  high: 'high',
  xhigh: 'extra_high',
  max: 'max',
})

/**
 * The wire `reasoning_effort` name -> the level this plugin shows and stores.
 *
 * The exact INVERSE of {@link TRAE_WIRE_EFFORTS}, for the same reason the
 * reference keeps `EFFORT_MAP` beside `WIRE_EFFORT_MAP`: both halves must name
 * the same levels, or a level survives one direction and vanishes in the other.
 * An unknown wire name is deliberately ABSENT — the catalog drops it, so a name
 * the vendor never said can never be shown as a selectable level, and the
 * reverse map can never have something to mis-send.
 */
export const TRAE_EFFORT_LEVELS: Readonly<Record<string, string>> = Object.freeze({
  light: 'low',
  medium: 'medium',
  high: 'high',
  extra_high: 'xhigh',
  max: 'max',
})

/**
 * Map one DSH thinking level to the `reasoning_effort` name Trae accepts.
 *
 * A level this provider cannot name returns `undefined` — it must be OMITTED
 * from the request body, never passed through verbatim. The reference's
 * previous reverse map ended in a bare `'high'`, which silently downgraded
 * every unnamed level; shipping it verbatim instead is not better, because it
 * asks the upstream for a level by a name the vocabulary never bound (issue #60
 * in the reference). A dropped field lets the upstream apply its own default,
 * which is the model's real behaviour rather than a wrong claim about it.
 *
 * `none` / `off` are spells for "no reasoning": Trae's wire has no such level,
 * so they omit the field too rather than naming one.
 * @param level - the harness thinking level, when the caller selected one.
 * @returns the wire name, or undefined when the field must be omitted.
 */
export function traeWireEffort(level: string | undefined): string | undefined {
  if (level === undefined || level === 'none' || level === 'off') return undefined
  const wire: string | undefined = TRAE_WIRE_EFFORTS[level]
  return wire
}

/**
 * Map one advertised wire name to the level shown in the picker.
 * @param wire - the `reasoning_effort` name an upstream option carried.
 * @returns the level, or undefined when this provider cannot name it.
 */
export function traeEffortLevel(wire: string): string | undefined {
  const level: string | undefined = TRAE_EFFORT_LEVELS[wire]
  return level
}

/**
 * Build the header set every authenticated Trae endpoint shares.
 *
 * `identity` carries the device values read from the installed app. It is
 * required rather than defaulted: the previous module-level constants were one
 * `randomUUID()` per process whose first 32 characters served as BOTH
 * `x-machine-id` and `x-device-id`, so the plugin presented a brand-new device
 * on every restart and sent two headers that no real client ever sends equal.
 * @param accessToken - the account's access token.
 * @param userId - the Trae user id.
 * @param identity - the resolved device identity.
 */
export function traeHeaders(
  accessToken: string,
  userId: string,
  identity: TraeDeviceIdentity,
): Record<string, string> {
  const requestId = randomUUID()
  const traceId = requestId.replace(/-/g, '')
  const clientVersion = identity.appVersion ?? TRAE_CLIENT_VERSION
  return {
    Authorization: `Cloud-IDE-JWT ${accessToken}`,
    'X-Ide-Token': accessToken,
    'X-Cloudide-Token': accessToken,
    'x-uid': userId,
    'x-app-id': TRAE_APP_ID,
    'x-plugin-channel': TRAE_PLUGIN_CHANNEL,
    'User-Agent': `Trae/${clientVersion}`,
    'x-app-version': clientVersion,
    'x-ide-version': clientVersion,
    'x-app-version-code': TRAE_VERSION_CODE,
    'x-ide-version-code': TRAE_VERSION_CODE,
    'x-ide-version-type': 'stable',
    'x-machine-id': identity.machineId,
    'x-device-id': identity.deviceId,
    'x-device-type': identity.deviceType ?? (process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux'),
    'x-os-version': identity.osVersion ?? `${process.platform} ${release()}`,
    'x-request-id': requestId,
    'x-trae-request-id': requestId,
    'x-custom-trace-id': traceId.slice(0, 32),
    'x-flow-traceparent': `04-${traceId.slice(0, 32)}-${traceId.slice(0, 16)}-01`,
    'request-traffic-type': 'prod',
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  }
}

/** One tool call as Trae emits/accepts it. */
export interface TraeToolCall {
  id: string
  name: string
  /** Raw JSON argument string, passed through verbatim. */
  arguments: string
}

/** One message in the Trae request envelope. */
export interface TraeMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  text: string
  toolCalls?: TraeToolCall[]
  toolCallId?: string
}

/** Options for {@link buildTraeChatBody}. */
export interface TraeChatBodyOptions {
  model: string
  /** The directory function that listed this model (replayed so the call routes correctly). */
  functionName: string
  messages: readonly TraeMessage[]
  tools?: readonly { name: string; description: string; parameters: unknown }[]
  reasoningEffort?: string
}

/**
 * Build the `llm_utils_chat` request body. Only the fields the upstream
 * actually binds are emitted — optional OpenAI fields (temperature, top_p,
 * tool_choice, response_format, …) make every model fail validation.
 */
export function buildTraeChatBody(options: TraeChatBodyOptions): Record<string, unknown> {
  const messages = options.messages.map(message => {
    if (message.role === 'tool') {
      return {
        role: 'tool',
        content: [{ type: 'text', text: message.text }],
        tool_call_id: message.toolCallId ?? '',
      }
    }
    if (message.role === 'assistant' && message.toolCalls !== undefined && message.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: message.text === '' ? [] : [{ type: 'text', text: message.text }],
        tool_calls: message.toolCalls.map(call => ({
          id: call.id,
          type: 'function',
          // Trae expects `function_call` here, not OpenAI's `function`.
          function_call: { name: call.name, arguments: call.arguments },
        })),
      }
    }
    return { role: message.role, content: [{ type: 'text', text: message.text }] }
  })

  // A level this provider cannot name is OMITTED, not forwarded: an unmapped id
  // used to travel to the wire verbatim (so `minimal`, a DSH level Trae never
  // advertises, became a `reasoning_effort` the upstream had never heard of).
  const wireEffort = traeWireEffort(options.reasoningEffort)

  return {
    messages,
    model: options.model,
    config_name: options.model,
    function: options.functionName,
    stream: true,
    ...wireEffort === undefined ? {} : { reasoning_effort: wireEffort },
    ...options.tools === undefined || options.tools.length === 0 ? {} : {
      tools: options.tools.map(tool => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          // The upstream binds parameters as a JSON STRING, not an object.
          parameters: JSON.stringify(tool.parameters),
        },
      })),
    },
  }
}

// ---------------------------------------------------------------------------
// SSE decoding
// ---------------------------------------------------------------------------

/** One decoded SSE frame. */
export interface TraeSseEvent {
  event?: string
  data: string
}

/** Incremental SSE decoder: handles CRLF, chunk splits and multi-line data. */
export class TraeSseDecoder {
  private buffer = ''
  private event: string | undefined
  private data: string[] = []

  push(chunk: string): TraeSseEvent[] {
    this.buffer += chunk
    const events: TraeSseEvent[] = []
    for (;;) {
      const match = /\r?\n/.exec(this.buffer)
      if (match === null || match.index === undefined) break
      const line = this.buffer.slice(0, match.index)
      this.buffer = this.buffer.slice(match.index + match[0].length)
      const emitted = this.consumeLine(line)
      if (emitted !== undefined) events.push(emitted)
    }
    return events
  }

  finish(): TraeSseEvent[] {
    const events: TraeSseEvent[] = []
    if (this.buffer !== '') {
      const emitted = this.consumeLine(this.buffer)
      this.buffer = ''
      if (emitted !== undefined) events.push(emitted)
    }
    const final = this.dispatch()
    if (final !== undefined) events.push(final)
    return events
  }

  private consumeLine(line: string): TraeSseEvent | undefined {
    if (line === '') return this.dispatch()
    if (line.startsWith(':')) return undefined
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') this.event = value
    else if (field === 'data') this.data.push(value)
    return undefined
  }

  private dispatch(): TraeSseEvent | undefined {
    if (this.data.length === 0) {
      this.event = undefined
      return undefined
    }
    const result: TraeSseEvent = {
      ...this.event === undefined || this.event === '' ? {} : { event: this.event },
      data: this.data.join('\n'),
    }
    this.event = undefined
    this.data = []
    return result
  }
}

/** One decoded Trae stream event. */
export type TraeStreamEvent =
  | { type: 'delta'; text: string; reasoning?: string; toolCalls?: unknown }
  | { type: 'usage'; inputTokens?: number; outputTokens?: number; reasoningTokens?: number }
  | { type: 'done'; finishReason: string }
  | { type: 'queue'; position?: number }
  | { type: 'error'; code?: number; message: string; plan?: number }
  | { type: 'ignore' }

/** Read the required plan out of Trae's JSON-or-object `extra` field. */
function traeRequiredPlan(extra: unknown): number | undefined {
  let value = extra
  if (typeof value === 'string') {
    try { value = JSON.parse(value) as unknown } catch { return undefined }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const plan = (value as Record<string, unknown>).plan
  return typeof plan === 'number' && Number.isFinite(plan) ? plan : undefined
}

/** Decode one SSE frame into a semantic event. */
export function decodeTraeEvent(event: TraeSseEvent): TraeStreamEvent {
  if (event.data === '[DONE]') return { type: 'done', finishReason: 'stop' }
  let payload: unknown
  try {
    payload = JSON.parse(event.data) as unknown
  } catch {
    return { type: 'ignore' }
  }
  const record = typeof payload === 'object' && payload !== null && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {}
  if (event.event === 'request_wait_in_queue') {
    return { type: 'queue', ...typeof record.position === 'number' ? { position: record.position } : {} }
  }
  if (event.event === 'error' || record.code === 1005 || (typeof record.code === 'number' && record.code >= 4000)) {
    const code = typeof record.code === 'number' ? record.code : undefined
    const plan = traeRequiredPlan(record.extra)
    const original = typeof record.message === 'string' && record.message !== ''
      ? record.message
      : typeof record.msg === 'string' && record.msg !== ''
        ? record.msg
        : ''
    // Measured by the reference: 1005 is a plan gate, usually with an EMPTY
    // message and the required tier only in extra.plan. Naming that fact turns
    // a mysterious PROVIDER_HTTP_ERROR into something the user can act on.
    const message = code === 1005
      ? `Trae requires a paid plan for this model; the current account's plan does not cover it`
        + `${plan === undefined ? '' : ` · plan ${String(plan)}`} · Trae code 1005${original === '' ? '' : ` · ${original}`}`
      : original !== '' ? original : `Trae upstream error${code === undefined ? '' : ` (code ${String(code)})`}`
    return {
      type: 'error',
      ...code === undefined ? {} : { code },
      message,
      ...plan === undefined ? {} : { plan },
    }
  }
  if (event.event === 'token_usage') {
    return {
      type: 'usage',
      ...typeof record.prompt_tokens === 'number' ? { inputTokens: record.prompt_tokens } : {},
      ...typeof record.completion_tokens === 'number' ? { outputTokens: record.completion_tokens } : {},
      ...typeof record.reasoning_tokens === 'number' ? { reasoningTokens: record.reasoning_tokens } : {},
    }
  }
  if (event.event === 'done' || (typeof record.finish_reason === 'string' && record.response === undefined)) {
    return { type: 'done', finishReason: typeof record.finish_reason === 'string' ? record.finish_reason : 'stop' }
  }
  if (event.event === 'output' || record.response !== undefined || record.reasoning_content !== undefined) {
    return {
      type: 'delta',
      text: typeof record.response === 'string' ? record.response : '',
      ...typeof record.reasoning_content === 'string' ? { reasoning: record.reasoning_content } : {},
      ...record.tool_calls === undefined || record.tool_calls === null ? {} : { toolCalls: record.tool_calls },
    }
  }
  // progress_notice / metadata / timing_cost / extra_info carry no model output.
  return { type: 'ignore' }
}

/** One tool-call delta normalized out of a Trae `output` event. */
export interface TraeToolCallDelta {
  index: number
  id?: string
  name?: string
  arguments?: string
}

/** Normalize Trae's `tool_calls` array (which uses `function_call`, not `function`). */
export function normalizeTraeToolCalls(value: unknown): TraeToolCallDelta[] {
  if (!Array.isArray(value)) return []
  const calls: TraeToolCallDelta[] = []
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) continue
    const record = raw as Record<string, unknown>
    const rawFunction = typeof record.function_call === 'object' && record.function_call !== null
      ? record.function_call as Record<string, unknown>
      : typeof record.function === 'object' && record.function !== null
        ? record.function as Record<string, unknown>
        : {}
    const id = typeof record.id === 'string' && record.id.trim() !== '' ? record.id : undefined
    const name = typeof rawFunction.name === 'string' && rawFunction.name.trim() !== '' ? rawFunction.name : undefined
    const args = typeof rawFunction.arguments === 'string' ? rawFunction.arguments : undefined
    calls.push({
      index: typeof record.index === 'number' ? record.index : calls.length,
      ...id === undefined ? {} : { id },
      ...name === undefined ? {} : { name },
      ...args === undefined ? {} : { arguments: args },
    })
  }
  return calls
}

/** Join a gateway base and a path without doubling or dropping the slash. */
export function traeEndpoint(base: string, path: string): string {
  return `${base.replace(/\/$/, '')}/${path.replace(/^\//, '')}`
}
