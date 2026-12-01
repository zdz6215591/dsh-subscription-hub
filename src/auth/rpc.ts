/**
 * The `/subscriptions-auth` host RPC channel the web Settings page drives. The
 * channel is registered only when a host `connection` service exists (the web
 * profile); headless compositions load the plugin without it. All business
 * outcomes are returned as RpcResult values; handlers never throw.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import type { RpcResult } from '../compat.js'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { LAB_SLUG_PATTERN } from '../lab-logo.js'
import { PROVIDER_IDS, type ProviderId } from './store.js'
import type { ModelListNotFetched, ProviderUsage } from '../providers/common.js'
import type { ProxyConfigView, ProxyDraft, ProxyInput, ProxyTestResult } from '../http.js'
import type { PoolModeController, PoolModeInput } from '../providers/pool-mode.js'
import type { CodeBuddyCheckinStatusView } from '../providers/codebuddy.js'
import { getTokenSavingsSummary } from '../stats/token-savings.js'

/**
 * Endpoint-name prefix under the shared `/api` channel: endpoint `status`
 * is served at `/api/subscriptions-auth.status`. The browser half calls
 * `rpc.call('/api', 'subscriptions-auth.status', payload)`.
 */
export const SUBSCRIPTIONS_AUTH_PREFIX = 'subscriptions-auth.'

/**
 * Every endpoint {@link dispatch} answers; each gets one exact Fetch route.
 * Kept in one place so the route table and the switch cannot drift apart.
 */
export const SUBSCRIPTIONS_AUTH_ENDPOINTS = [
  'status', 'login', 'manual', 'cancel', 'logout', 'setDefault', 'usage',
  'image', 'video', 'prepareReset', 'consumeReset',
  'speed', 'setSpeed',
  'proxyGet', 'proxySet', 'proxyTest',
  'modelDefaults', 'setModelDefault',
  'checkin', 'checkinStatus', 'visibility', 'setVisible', 'refreshModels', 'markModelsRead',
  'labBadges',
  'poolGet', 'poolSet',
  'clinePins', 'setClinePin', 'probeClineChannels', 'validateClineChannels', 'clineAutoConfigure',
  'tokenStats',
] as const

/** The legacy RPC channel, kept for backward compatibility. */
export const SUBSCRIPTIONS_AUTH_CHANNEL = '/subscriptions-auth'

/** Media types the attachment store accepts (ImageMediaType). */
const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const

/**
 * Most lab slugs one `labBadges` call may ask for. The hub attributes models to
 * at most a couple of dozen labs, so this only ever bites a malformed client —
 * and it bounds the third-party traffic one call can cause.
 */
const LAB_BADGE_LIMIT = 64

/** Decoded image bytes returned by the `image` endpoint. */
export interface ImageBytesResult {
  mediaType: string
  dataBase64: string
}

/** Decoded video bytes returned by the `video` endpoint. */
export interface VideoBytesResult {
  mediaType: string
  dataBase64: string
}

/** Bare MP4 file names the `video` endpoint accepts (no path separators). */
const VIDEO_NAME_PATTERN = /^[\w.-]+\.mp4$/

/** One session's speed choice: standard routing or the fast (priority) tier. */
export type SpeedTier = 'standard' | 'fast'

/** `speed` endpoint value: the session's choice plus the visibility list. */
export interface SpeedState {
  /** The session's current speed tier (default `standard`). */
  tier: SpeedTier
  /** Codex model ids whose catalog advertises a fast tier. */
  fastModels: string[]
}

/** Speed state the RPC handler delegates to (in-memory, per session). */
export interface SpeedController {
  /** Current speed state: the session's tier and the fast-capable codex models. */
  speed(sessionId: string): Promise<SpeedState>
  /** Set one session's speed tier. */
  setSpeed(sessionId: string, tier: SpeedTier): Promise<void>
}

/** One logged-in account, as rendered by the Settings page. */
export interface AccountStatus {
  /** Stable account key (store identity). */
  key: string
  /** Display identity (email / login), when known. */
  account?: string
  /** Epoch milliseconds at which the stored access token expires. */
  expiresAt?: number
  /** Plan name the session carries (codex planType / claude subscriptionType), when known. */
  plan?: string
  /** Whether direct (non-pool) routes serve this account. */
  isDefault: boolean
}

/** Login state of one provider, as rendered by the Settings page. */
export interface ProviderStatus {
  /** Whether a login attempt is currently waiting for its code. */
  busy: boolean
  /** Logged-in accounts, default first. */
  accounts: AccountStatus[]
  /** The last login error, shown until the next success. */
  detail?: string
}

/** How a Claude login should acquire credentials (other providers ignore it). */
export type LoginMethod = 'oauth' | 'keychain' | 'import'

/** Proxy config operations behind the `proxyGet/proxySet/proxyTest` endpoints. */
export interface ProxyConfigController {
  /** Current proxy configuration (secrets omitted). */
  get(): Promise<ProxyConfigView>
  /** Validate, persist, and apply one config. */
  set(input: ProxyInput): Promise<ProxyConfigView>
  /** Probe one destination through the draft (unsaved) or stored proxy. */
  test(payload: { url?: string; proxy?: ProxyDraft; providers?: Partial<Record<ProviderId, boolean>> }): Promise<ProxyTestResult>
}

/** One model's default-effort picker state, as rendered by the Settings page. */
export interface ModelDefaultView {
  /** Wire model id. */
  id: string
  /** Human-readable display name. */
  name: string
  /** Advertised effort levels, in catalog order (empty when the model has no reasoning). */
  efforts: { id: string; name: string }[]
  /** The user-configured default effort, when set. */
  configured?: string
}

/** One provider's default-effort picker state. */
export interface ModelDefaultsCatalog {
  /** The subscription provider route. */
  provider: ProviderId
  /** Models the picker can configure, in catalog order. */
  models: ModelDefaultView[]
}

/**
 * What the `labBadges` endpoint answers: the models.dev logo for each lab it
 * could produce one for.
 *
 * A lab models.dev has no logo for is ABSENT from `badges` rather than mapped to
 * a substitute, and the row then draws nothing. Nothing here is ever a
 * placeholder: the host compares against what models.dev serves for a logo it
 * does not have (see `lab-badge-store.ts`).
 */
export interface LabBadgesView {
  /** Lab slug → the logo markup models.dev serves for it. */
  badges: Record<string, string>
}

/** One model's upstream pin as the panel reads it. */
export interface ClinePinView {
  /** Wire model id this row configures. */
  model: string
  /** Upstream channel slugs known for this model. */
  channels: string[]
  /** Currently pinned channels, in try order. */
  upstreams: string[]
  /** Channels the user excluded. */
  exclude: string[]
  /** `strict` pins one channel; `preferred` fails over between them. */
  pinMode: 'strict' | 'preferred'
  /** Sort metric, or `''` for none. */
  sort: string
  /** Which gateway pipeline last served this model, when observed. */
  pipeline?: 'direct' | 'planner'
  /** Per-channel availability, for the panel's dots. */
  verdicts: Record<string, { status: string; note: string; ms: number; checkedAt: number }>
}

/** Model visibility + check-in + Cline pin extras. */
export interface ExtraOps {
  /** Claim the daily check-in for a provider that offers one. */
  /**
   * Run one manual check-in. `status: 'none'` means the provider had nothing to
   * grant today — not a failure, so the card must not colour it as one.
   */
  checkin(provider: ProviderId, account: string): Promise<{ ok: boolean; message: string; status?: 'none' }>
  /** Today's check-in state for one provider (CodeBuddy and Trae both have one). */
  checkinStatus?(provider?: ProviderId): Promise<CodeBuddyCheckinStatusView>
  /**
   * Every model of one route, with the display facts the list renders beside its
   * name: the owning vendor and the accepted input modalities. Both are resolved
   * host-side, so the browser carries no vendor table of its own.
   *
   * `notFetched` is present EXACTLY when the route's roster could not be
   * retrieved, so the list is empty for THAT reason rather than because the
   * account has no models. It exists so an absent roster renders as absent: an
   * empty array alone cannot be told from "nothing to show", and a substituted
   * default roster — what this used to be masked by — is worse still.
   */
  visibility(provider: ProviderId): Promise<{
    models: {
      id: string
      name: string
      visible: boolean
      unread?: boolean
      /** Owning vendor, or absent when the id names none this build knows. */
      vendor?: { id: string; label: string; lab?: string }
      /** Accepted input modalities, or absent when the route never declared them. */
      inputModalities?: string[]
    }[]
    /** Why the roster is empty, present only when the read failed. */
    notFetched?: ModelListNotFetched
  }>
  setVisible(provider: ProviderId, model: string, visible: boolean): Promise<void>
  /**
   * The models.dev logos for the labs the model list is currently showing, so a
   * lab this build has no vendored mark for still gets one without a rebuild.
   * A lab with no logo is absent from the answer rather than substituted.
   */
  labBadges?(labs: readonly string[]): Promise<LabBadgesView>
  refreshModels?(provider?: ProviderId): Promise<{ ok: boolean }>
  markModelsRead?(provider: ProviderId): Promise<{ ok: boolean }>
  /** Cline's per-model upstream pins, merged with discovery state. */
  clinePins?(): Promise<ClinePinView[]>
  /** Save one model's pin. */
  setClinePin?(model: string, pin: {
    upstreams: string[]
    exclude: string[]
    pinMode: 'strict' | 'preferred'
    sort: string
  }): Promise<void>
  /** Discover the upstream channels available to one Cline model. */
  probeClineChannels?(model: string): Promise<{ channels: string[]; pipeline?: 'direct' | 'planner' }>
  /**
   * Pin each of one model's channels in turn with a minimal REAL request and
   * record whether it can serve the model. Unlike the probe this spends a tiny
   * amount of quota, so it is user-initiated only.
   */
  validateClineChannels?(model: string): Promise<{ verdicts: Record<string, { status: string; note: string; ms: number; checkedAt: number }> }>
  /**
   * The one-click path: probe, measure every channel, pin the working ones in
   * measured-latency order, exclude the broken ones, then verify with a real
   * request. Nothing usable leaves the model on automatic routing rather than
   * pinned to a dead channel.
   */
  clineAutoConfigure?(model: string): Promise<ClineAutoConfigureView>
}

/** What {@link ExtrasApi.clineAutoConfigure} reports back to the panel. */
export interface ClineAutoConfigureView {
  model: string
  /** Whether a usable pin was saved AND verified. */
  ok: boolean
  /** Which step produced the outcome, so a failure says where it stopped. */
  stage: 'probe' | 'discover' | 'pin' | 'verify' | 'done'
  /** Empty on success. */
  error: string
  pipeline: string
  /** Every channel the gateway disclosed. */
  channels: string[]
  /** The saved pin, in try order. */
  pinned: string[]
  /** The saved exclusion list. */
  excluded: string[]
  /** Channels whose measured verdict was `ok`, fastest first. */
  available: string[]
  /** Channels measured `limited`; usable but possibly throttled. */
  rateLimited: string[]
  /** Channels that cannot serve the model. */
  unusable: string[]
  /** Whether the verification request after pinning succeeded. */
  verified: boolean
  /** Which upstream actually served the verification request. */
  actual: string
  /** Verdict counts, so the panel can state what it found without re-counting. */
  summary: { ok: number; limited: number; bad: number; auth: number; unknown: number }
}

/** Default-effort picker operations behind the `modelDefaults/setModelDefault` endpoints. */
export interface ModelDefaultsController {
  /** Per-provider picker state for the Settings page. */
  catalog(): Promise<ModelDefaultsCatalog[]>
  /** Set one model's configured default effort; undefined clears the override. */
  set(provider: ProviderId, model: string, effort: string | undefined): Promise<void>
}

/** Provider-agnostic auth operations the RPC handler delegates to. */
export interface AuthController {
  prepareReset?(account: string, signal: AbortSignal): Promise<unknown>
  consumeReset?(account: string, ticket: string, signal: AbortSignal): Promise<void>
  /** Current status of one provider. */
  status(provider: ProviderId): Promise<ProviderStatus>
  /**
   * Start a background login attempt.
   * @param provider - the provider route.
   * @param method - Claude only: force the OAuth browser flow or the Claude
   *   Code credential import; omitted keeps the auto behavior (import when
   *   available, else OAuth).
   * @returns the authorize URL for the user's browser; device-flow providers
   *   (copilot) also return the `userCode` the user types at that URL.
   * @throws when an attempt is already running for this provider.
   */
  login(provider: ProviderId, method?: LoginMethod): Promise<{ authorizeUrl: string; userCode?: string }>
  /**
   * Feed a pasted callback URL or bare code into the pending attempt.
   * @throws when no attempt is pending or the input is unusable.
   */
  manual(provider: ProviderId, input: string): Promise<void>
  /** Abort the pending attempt; a no-op when none is pending. */
  cancel(provider: ProviderId): Promise<void>
  /** Delete one account's stored session. */
  logout(provider: ProviderId, account: string): Promise<void>
  /** Pin the account direct (non-pool) routes serve. */
  setDefault(provider: ProviderId, account: string): Promise<void>
  /**
   * Current subscription usage of one account.
   * @param signal - caller cancellation from the RPC transport.
   * @param force - bypass a fresh cached snapshot for an honest re-check
   *   (the manual Refresh button); a live failure cooldown still applies.
   * @returns `{ supported: false }` when the provider has no usage endpoint.
   * @throws when logged out or the usage lookup fails.
   */
  usage(provider: ProviderId, account: string, signal: AbortSignal, force?: boolean): Promise<ProviderUsage>
  /**
   * Read one image attachment's bytes for inline display.
   * @param ref - the full durable reference (`readImage` verifies against it).
   * @param signal - caller cancellation from the RPC transport.
   * @returns the media type and base64-encoded bytes.
   * @throws when no attachment service is mounted or the read fails.
   */
  readImage(ref: ImageAttachmentRef, signal: AbortSignal): Promise<ImageBytesResult>
  /**
   * Read one generated video's bytes for inline playback.
   * @param name - bare MP4 file name inside the plugin's videos directory
   *   (validated against {@link VIDEO_NAME_PATTERN}; never a path).
   * @param signal - caller cancellation from the RPC transport.
   * @returns the media type and base64-encoded bytes.
   * @throws when the file does not exist or cannot be read.
   */
  readVideo(name: string, signal: AbortSignal): Promise<VideoBytesResult>
}

/** Payload carried no usable provider id — an RPC client bug, not a server failure. */
export class BadRequest extends Error {}

/**
 * `rpc.handle` across both dsh lines: rc.2 requires a third `{ authority }`
 * options argument (`loopback` empties the trusted-host list, pinning the
 * channel to local callers); 0.1.2-alpha dropped the parameter after the
 * trust fence moved into the connection plugin's own deployment config.
 * Passing the option unconditionally serves both — rc.2 reads it, the alpha
 * ignores the extra argument.
 */
/**
 * Structural face of `connection.fetch.register` shared by both dsh lines.
 * The 0.1.2-alpha typings list only `GET`/`HEAD` methods and no
 * `requestBody`, while the 0.1.5 line adds `POST` plus the body mode; the
 * runtime on both lines dispatches any declared method to the exact route,
 * so the route is typed here rather than against either line's declaration.
 */
interface FetchRouteCompat {
  readonly path: string
  readonly methods: readonly ('GET' | 'HEAD' | 'POST')[]
  /** Buffered: the bridge aggregates the JSON body before `fetch` runs (0.1.5+; ignored earlier). */
  readonly requestBody: 'buffered'
  readonly fetch: (request: Request) => Promise<Response>
}

type FetchRegisterCompat = (route: FetchRouteCompat) => () => Promise<void>

/**
 * This channel's handler. DSH 0.2.2 added a fourth `peer` argument to
 * `ConnectionRpcHandler`; the endpoints here do not read it, and the exact
 * Fetch route has no peer to pass, so the handler is typed on the three
 * arguments every host line supplies.
 */
type SubscriptionsRpcHandler = (endpoint: string, payload: unknown, signal: AbortSignal) => Promise<RpcResult<unknown>>

/** Connection `client-request` envelope, as the browser rpc caller sends it. */
interface ClientRequestEnvelope {
  type: 'client-request'
  rpcId: string
  method: string
  payload: unknown
}

function readEnvelope(body: unknown): ClientRequestEnvelope | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const record = body as Record<string, unknown>
  if (record.type !== 'client-request' || typeof record.rpcId !== 'string' || typeof record.method !== 'string') return undefined
  return { type: 'client-request', rpcId: record.rpcId, method: record.method, payload: record.payload }
}

function serverResponse(rpcId: string, result: RpcResult<unknown>): Response {
  return Response.json({ type: 'server-response', rpcId, result })
}

/**
 * Wrap one endpoint's RPC handler as an exact Fetch route: decode the
 * `client-request` envelope the browser rpc caller posts, run the handler,
 * and answer with the matching `server-response` envelope — the same wire
 * contract the dedicated-channel bridge used to apply, reproduced here so
 * `rpc.call('/api', 'subscriptions-auth.<endpoint>', payload)` keeps working
 * unchanged on the browser side.
 */
function fetchRouteFor(endpoint: string, handler: SubscriptionsRpcHandler): FetchRouteCompat {
  const method = `${SUBSCRIPTIONS_AUTH_PREFIX}${endpoint}`
  return {
    path: `/api/${method}`,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
        return new Response('content type must be application/json', { status: 415 })
      }
      let body: unknown
      try {
        body = await request.json()
      } catch {
        return new Response('body is not JSON', { status: 400 })
      }
      const envelope = readEnvelope(body)
      if (envelope === undefined) {
        const rawId = (body as Record<string, unknown> | null)?.rpcId
        return serverResponse(typeof rawId === 'string' ? rawId : 'invalid-request', {
          ok: false,
          error: { code: 'gateway/bad-request', message: 'invalid client-request message', details: { issues: [] } },
        })
      }
      if (envelope.method !== method) {
        return serverResponse(envelope.rpcId, {
          ok: false,
          error: {
            code: 'gateway/bad-request',
            message: `method ${JSON.stringify(envelope.method)} does not match endpoint ${JSON.stringify(method)}`,
            details: { issues: [] },
          },
        })
      }
      return serverResponse(envelope.rpcId, await handler(endpoint, envelope.payload, request.signal))
    },
  }
}

type RpcHandleCompat = (
  channel: string,
  handler: SubscriptionsRpcHandler,
  options?: { readonly authority: 'loopback' },
) => () => Promise<void>

function ok(value: unknown): RpcResult<unknown> {
  return { ok: true, value }
}

function failure(error: unknown): RpcResult<unknown> {
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof BadRequest) {
    // The issues array is zod-shaped upstream; this channel validates by hand.
    return { ok: false, error: { code: 'bad-request', message, details: { issues: [] } } }
  }
  return { ok: false, error: { code: 'internal', message, details: {} } }
}

function readProvider(payload: unknown): ProviderId {
  if (typeof payload !== 'object' || payload === null) throw new BadRequest('payload must be an object')
  const provider = (payload as Record<string, unknown>).provider
  if (typeof provider !== 'string' || !(PROVIDER_IDS as readonly string[]).includes(provider)) {
    throw new BadRequest(`payload.provider must be one of ${PROVIDER_IDS.join(', ')}`)
  }
  return provider as ProviderId
}

function readString(payload: unknown, field: string): string {
  const value = (payload as Record<string, unknown>)[field]
  if (typeof value !== 'string' || value.length === 0) {
    throw new BadRequest(`payload.${field} must be a non-empty string`)
  }
  return value
}

/** Validate the `setModelDefault` endpoint's payload. */
function readModelDefaultInput(payload: unknown): { provider: ProviderId; model: string; effort?: string } {
  const provider = readProvider(payload)
  const model = readString(payload, 'model')
  const record = payload as Record<string, unknown>
  let effort: string | undefined
  if (record.effort !== undefined) {
    if (typeof record.effort !== 'string' || record.effort.length === 0) {
      throw new BadRequest('payload.effort must be a non-empty string when present')
    }
    effort = record.effort
  }
  return {
    provider,
    model,
    ...(effort === undefined ? {} : { effort }),
  }
}

/** Validate the optional Claude login method. */
function readLoginMethod(payload: unknown, provider: ProviderId): LoginMethod | undefined {
  const method = (payload as Record<string, unknown>).method
  if (method === undefined) return undefined
  if (method !== 'oauth' && method !== 'keychain' && method !== 'import') {
    throw new BadRequest('payload.method must be "oauth", "keychain", or "import"')
  }
  if (method === 'keychain' && provider !== 'claude') {
    throw new BadRequest('payload.method "keychain" is only valid for claude')
  }
  return method
}

/**
 * Validate the `labBadges` endpoint's lab list.
 *
 * The slugs are checked rather than trusted: they are interpolated into a
 * models.dev URL, so anything that is not a lab slug is a client bug worth
 * failing loudly on. The cap keeps one call from turning into an unbounded
 * amount of third-party traffic.
 */
function readLabSlugs(payload: unknown): string[] {
  const labs = (payload as Record<string, unknown> | null)?.labs
  if (!Array.isArray(labs)) throw new BadRequest('payload.labs must be an array of lab slugs')
  if (labs.length > LAB_BADGE_LIMIT) {
    throw new BadRequest(`payload.labs must carry at most ${String(LAB_BADGE_LIMIT)} slugs`)
  }
  for (const lab of labs) {
    if (typeof lab !== 'string' || !LAB_SLUG_PATTERN.test(lab)) {
      throw new BadRequest('payload.labs must contain only models.dev lab slugs')
    }
  }
  return labs as string[]
}

/** Validate the `setSpeed` endpoint's tier. */
function readSpeedTier(payload: unknown): SpeedTier {
  const tier = (payload as Record<string, unknown>).tier
  if (tier !== 'standard' && tier !== 'fast') {
    throw new BadRequest('payload.tier must be "standard" or "fast"')
  }
  return tier
}

/** Validate the `image` endpoint's payload into a full attachment reference. */
function readImageRef(payload: unknown): ImageAttachmentRef {
  if (typeof payload !== 'object' || payload === null) throw new BadRequest('payload must be an object')
  const record = payload as Record<string, unknown>
  const attachmentId = record.attachmentId
  if (typeof attachmentId !== 'string' || attachmentId.length === 0) {
    throw new BadRequest('payload.attachmentId must be a non-empty string')
  }
  const mediaType = record.mediaType
  if (typeof mediaType !== 'string' || !(IMAGE_MEDIA_TYPES as readonly string[]).includes(mediaType)) {
    throw new BadRequest(`payload.mediaType must be one of ${IMAGE_MEDIA_TYPES.join(', ')}`)
  }
  for (const field of ['bytes', 'width', 'height'] as const) {
    const value = record[field]
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      throw new BadRequest(`payload.${field} must be a positive integer`)
    }
  }
  const name = record.name
  if (name !== undefined && typeof name !== 'string') {
    throw new BadRequest('payload.name must be a string when present')
  }
  return {
    attachmentId: AttachmentId(attachmentId),
    mediaType: mediaType as ImageAttachmentRef['mediaType'],
    bytes: record.bytes as number,
    width: record.width as number,
    height: record.height as number,
    ...name === undefined ? {} : { name: name as string },
  }
}

/**
 * Validate the `video` endpoint's payload into a bare file name. Rejecting
 * anything with a path separator (the pattern allows none) pins every read
 * inside the plugin's videos directory.
 */
function readVideoName(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null) throw new BadRequest('payload must be an object')
  const name = (payload as Record<string, unknown>).name
  if (typeof name !== 'string' || !VIDEO_NAME_PATTERN.test(name)) {
    throw new BadRequest('payload.name must be a bare .mp4 file name')
  }
  return name
}

/** Validate the `usage` endpoint's optional force flag. */
function readForce(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null) return false
  const force = (payload as Record<string, unknown>).force
  if (force === undefined) return false
  if (typeof force !== 'boolean') throw new BadRequest('payload.force must be a boolean when present')
  return force
}

/** Validate the session id both speed endpoints carry. */
function readSessionId(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null) throw new BadRequest('payload must be an object')
  return readString(payload, 'sessionId')
}

/** Validate a `proxySet` payload into a shape `ProxyInput` accepts. */
function readProxyInput(payload: unknown): ProxyInput {
  if (typeof payload !== 'object' || payload === null) throw new BadRequest('payload must be an object')
  const record = payload as Record<string, unknown>
  if (typeof record.enabled !== 'boolean') throw new BadRequest('payload.enabled must be a boolean')
  if (typeof record.url !== 'string') throw new BadRequest('payload.url must be a string')
  let username: string | undefined
  if (record.username !== undefined) {
    if (typeof record.username !== 'string') throw new BadRequest('payload.username must be a string when present')
    username = record.username
  }
  let password: string | null | undefined
  if (record.password !== undefined) {
    if (record.password !== null && typeof record.password !== 'string') {
      throw new BadRequest('payload.password must be a string or null when present')
    }
    password = record.password
  }
  let bypass: string[] | undefined
  if (record.bypass !== undefined) {
    if (!Array.isArray(record.bypass) || record.bypass.some(entry => typeof entry !== 'string')) {
      throw new BadRequest('payload.bypass must be an array of strings when present')
    }
    bypass = record.bypass
  }
  let providers: ProxyInput['providers']
  if (record.providers !== undefined) {
    if (typeof record.providers !== 'object' || record.providers === null || Array.isArray(record.providers)) {
      throw new BadRequest('payload.providers must be an object when present')
    }
    const raw = record.providers as Record<string, unknown>
    const next: NonNullable<ProxyInput['providers']> = {}
    for (const id of PROVIDER_IDS) {
      if (raw[id] === undefined) continue
      if (typeof raw[id] !== 'boolean') throw new BadRequest(`payload.providers.${id} must be a boolean`)
      next[id] = raw[id]
    }
    providers = next
  }
  return {
    enabled: record.enabled,
    url: record.url,
    ...username === undefined ? {} : { username },
    ...password === undefined ? {} : { password },
    ...bypass === undefined ? {} : { bypass },
    ...providers === undefined ? {} : { providers },
  }
}

/** Validate a `proxyTest` payload (the destination URL and an optional draft). */
function readProxyTestPayload(payload: unknown): { url?: string; proxy?: ProxyDraft; providers?: Partial<Record<ProviderId, boolean>> } {
  if (typeof payload !== 'object' || payload === null) return {}
  const record = payload as Record<string, unknown>
  const url = record.url
  if (url === undefined && record.proxy === undefined && record.providers === undefined) return {}
  if (url !== undefined && (typeof url !== 'string' || url.length === 0)) {
    throw new BadRequest('payload.url must be a non-empty string when present')
  }
  let providers: Partial<Record<ProviderId, boolean>> | undefined
  if (record.providers !== undefined) {
    if (typeof record.providers !== 'object' || record.providers === null) {
      throw new BadRequest('payload.providers must be an object when present')
    }
    providers = {}
    for (const [key, value] of Object.entries(record.providers)) {
      if (typeof value === 'boolean') {
        providers[key as ProviderId] = value
      }
    }
  }
  let proxy: ProxyDraft | undefined
  if (record.proxy !== undefined) {
    if (typeof record.proxy !== 'object' || record.proxy === null) {
      throw new BadRequest('payload.proxy must be an object when present')
    }
    const draftRecord = record.proxy as Record<string, unknown>
    if (typeof draftRecord.url !== 'string' || draftRecord.url.length === 0) {
      throw new BadRequest('payload.proxy.url must be a non-empty string')
    }
    let username: string | undefined
    if (draftRecord.username !== undefined) {
      if (typeof draftRecord.username !== 'string') {
        throw new BadRequest('payload.proxy.username must be a string when present')
      }
      username = draftRecord.username
    }
    let password: string | undefined
    if (draftRecord.password !== undefined) {
      if (typeof draftRecord.password !== 'string') {
        throw new BadRequest('payload.proxy.password must be a string when present')
      }
      password = draftRecord.password
    }
    proxy = {
      url: draftRecord.url,
      ...username === undefined ? {} : { username },
      ...password === undefined ? {} : { password },
    }
  }
  return {
    ...url === undefined ? {} : { url },
    ...proxy === undefined ? {} : { proxy },
    ...providers === undefined ? {} : { providers },
  }
}

/** Validate one `poolSet` payload into a global multi-account call mode. */
function readPoolModeInput(payload: unknown): PoolModeInput {
  if (typeof payload !== 'object' || payload === null) {
    throw new BadRequest('payload must be an object')
  }
  const mode = (payload as Record<string, unknown>).mode
  if (mode !== 'priority' && mode !== 'quota_aware') {
    throw new BadRequest('payload.mode must be "priority" or "quota_aware"')
  }
  return { mode }
}

async function dispatch(
  controller: AuthController,
  speed: SpeedController,
  proxy: ProxyConfigController | undefined,
  modelDefaults: ModelDefaultsController | undefined,
  extras: ExtraOps | undefined,
  poolMode: PoolModeController | undefined,
  endpoint: string,
  payload: unknown,
  signal: AbortSignal,
): Promise<RpcResult<unknown>> {
  switch (endpoint) {
    case 'status': {
      // One provider's failure must not blank the whole page: a malformed
      // `auth.json` or an unreadable local store (zed/trae) used to reject the
      // entire Promise.all, so the Settings page rendered nothing at all. Each
      // provider is contained and degrades to its own error entry instead.
      const entries = await Promise.all(PROVIDER_IDS.map(
        async provider => {
          try {
            return [provider, await controller.status(provider)] as const
          } catch (error) {
            return [provider, {
              busy: false,
              accounts: [],
              detail: error instanceof Error ? error.message : String(error),
            }] as const
          }
        },
      ))
      return ok({ providers: Object.fromEntries(entries) })
    }
    case 'login': {
      const provider = readProvider(payload)
      return ok(await controller.login(provider, readLoginMethod(payload, provider)))
    }
    case 'manual': {
      const provider = readProvider(payload)
      await controller.manual(provider, readString(payload, 'input'))
      return ok({ ok: true })
    }
    case 'cancel':
      await controller.cancel(readProvider(payload))
      return ok({ ok: true })
    case 'logout': {
      const provider = readProvider(payload)
      await controller.logout(provider, readString(payload, 'account'))
      return ok({ ok: true })
    }
    case 'setDefault': {
      const provider = readProvider(payload)
      await controller.setDefault(provider, readString(payload, 'account'))
      return ok({ ok: true })
    }
    case 'usage': {
      const provider = readProvider(payload)
      return ok(await controller.usage(provider, readString(payload, 'account'), signal, readForce(payload)))
    }
    case 'image':
      return ok(await controller.readImage(readImageRef(payload), signal))
    case 'video':
      return ok(await controller.readVideo(readVideoName(payload), signal))
    case 'prepareReset':
      if (!controller.prepareReset) throw new BadRequest('Reset redemption unavailable')
      return ok(await controller.prepareReset(readString(payload, 'account'), signal))
    case 'consumeReset':
      if (!controller.consumeReset) throw new BadRequest('Reset redemption unavailable')
      await controller.consumeReset(readString(payload, 'account'), readString(payload, 'ticket'), signal)
      return ok({ ok: true })
    case 'speed':
      return ok(await speed.speed(readSessionId(payload)))
    case 'setSpeed':
      await speed.setSpeed(readSessionId(payload), readSpeedTier(payload))
      return ok({ ok: true })
    case 'proxyGet':
      if (proxy === undefined) throw new BadRequest('proxy configuration is unavailable')
      return ok(await proxy.get())
    case 'proxySet':
      if (proxy === undefined) throw new BadRequest('proxy configuration is unavailable')
      return ok(await proxy.set(readProxyInput(payload)))
    case 'proxyTest':
      if (proxy === undefined) throw new BadRequest('proxy configuration is unavailable')
      return ok(await proxy.test(readProxyTestPayload(payload)))
    case 'modelDefaults':
      if (modelDefaults === undefined) throw new BadRequest('model defaults are unavailable')
      return ok(await modelDefaults.catalog())
    case 'setModelDefault':
      if (modelDefaults === undefined) throw new BadRequest('model defaults are unavailable')
      {
        const input = readModelDefaultInput(payload)
        await modelDefaults.set(input.provider, input.model, input.effort)
      }
      return ok({ ok: true })
    case 'checkin': {
      if (extras === undefined) throw new BadRequest('check-in is unavailable')
      const provider = readProvider(payload)
      return ok(await extras.checkin(provider, readString(payload, 'account')))
    }    case 'checkinStatus': {
      if (extras?.checkinStatus === undefined) throw new BadRequest('check-in status is unavailable')
      // The provider is optional so an older client asking for the CodeBuddy
      // status keeps working unchanged.
      const raw = (payload as Record<string, unknown> | null)?.provider
      const provider = typeof raw === 'string' && PROVIDER_IDS.includes(raw as ProviderId)
        ? raw as ProviderId
        : undefined
      return ok(await extras.checkinStatus(provider))
    }
    case 'visibility': {
      if (extras === undefined) throw new BadRequest('visibility is unavailable')
      // The whole answer is passed through, so an empty roster travels with its
      // reason instead of arriving as a bare `[]`.
      return ok(await extras.visibility(readProvider(payload)))
    }
    case 'setVisible': {
      if (extras === undefined) throw new BadRequest('visibility is unavailable')
      const provider = readProvider(payload)
      const visible = (payload as Record<string, unknown>).visible
      if (typeof visible !== 'boolean') throw new BadRequest('payload.visible must be a boolean')
      await extras.setVisible(provider, readString(payload, 'model'), visible)
      return ok({ ok: true })
    }
    case 'labBadges': {
      if (extras?.labBadges === undefined) throw new BadRequest('lab badges are unavailable')
      return ok(await extras.labBadges(readLabSlugs(payload)))
    }
    case 'refreshModels': {
      if (extras?.refreshModels === undefined) throw new BadRequest('refresh models is unavailable')
      const pStr = (payload as Record<string, unknown>).provider
      const provider = typeof pStr === 'string' && PROVIDER_IDS.includes(pStr as ProviderId)
        ? (pStr as ProviderId)
        : undefined
      return ok(await extras.refreshModels(provider))
    }
    case 'markModelsRead': {
      if (extras?.markModelsRead === undefined) throw new BadRequest('markModelsRead is unavailable')
      return ok(await extras.markModelsRead(readProvider(payload)))
    }
    case 'clinePins': {
      if (extras?.clinePins === undefined) throw new BadRequest('Cline pinning is unavailable')
      return ok({ models: await extras.clinePins() })
    }
    case 'setClinePin': {
      if (extras?.setClinePin === undefined) throw new BadRequest('Cline pinning is unavailable')
      const record = payload as Record<string, unknown> | null
      const model = record?.model
      if (typeof model !== 'string' || model === '') throw new BadRequest('payload.model must be a non-empty string')
      const strings = (value: unknown): string[] =>
        Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
      const pinMode = record?.pinMode === 'preferred' ? 'preferred' : 'strict'
      const sort = typeof record?.sort === 'string' ? record.sort : ''
      await extras.setClinePin(model, {
        upstreams: strings(record?.upstreams),
        exclude: strings(record?.exclude),
        pinMode,
        sort,
      })
      return ok({ ok: true })
    }
    case 'probeClineChannels': {
      if (extras?.probeClineChannels === undefined) throw new BadRequest('Cline pinning is unavailable')
      return ok(await extras.probeClineChannels(readString(payload, 'model')))
    }
    case 'validateClineChannels': {
      if (extras?.validateClineChannels === undefined) throw new BadRequest('Cline pinning is unavailable')
      return ok(await extras.validateClineChannels(readString(payload, 'model')))
    }
    case 'clineAutoConfigure': {
      if (extras?.clineAutoConfigure === undefined) throw new BadRequest('Cline pinning is unavailable')
      return ok(await extras.clineAutoConfigure(readString(payload, 'model')))
    }
    case 'tokenStats': {
      // `refresh` re-walks the session history: the panel's own refresh button
      // must not hand back the cached summary under a "recalculating" label.
      const refresh = typeof payload === 'object' && payload !== null && !Array.isArray(payload)
        && (payload as Record<string, unknown>).refresh === true
      return ok(await getTokenSavingsSummary(refresh))
    }
    case 'poolGet':
      if (poolMode === undefined) throw new BadRequest('pool mode is unavailable')
      return ok(await poolMode.view())
    case 'poolSet':
      if (poolMode === undefined) throw new BadRequest('pool mode is unavailable')
      return ok(await poolMode.set(readPoolModeInput(payload)))
    default:
      throw new BadRequest(`unknown /subscriptions-auth endpoint "${endpoint}"`)
  }
}

/**
 * Register the `/subscriptions-auth` RPC channel when a host connection exists.
 * @param ctx - the plugin context (headless profiles have no `connection`).
 * @param controller - the auth operations backing the endpoints.
 * @param speed - the per-session speed-tier state backing the Speed toggle.
 * @param proxy - optional proxy-config controller backing `proxyGet`/`proxySet`/`proxyTest`.
 * @param modelDefaults - optional per-model default-effort state backing `modelDefaults`/`setModelDefault`.
 */
export function registerAuthRpc(
  ctx: Context,
  controller: AuthController,
  speed: SpeedController,
  proxy: ProxyConfigController | undefined = undefined,
  modelDefaults: ModelDefaultsController | undefined = undefined,
  extras: ExtraOps | undefined = undefined,
  poolMode: PoolModeController | undefined = undefined,
): void {
  // `connection` is not in this plugin's inject list (headless compositions
  // lack it), so its startup order is unconstrained: defer registration until
  // the service exists instead of probing once at apply time.
  //
  // Exact Fetch routes under `/api` rather than a dedicated `rpc.handle`
  // channel: since dsh 0.1.5 the connection plugin no longer injects
  // `webServer` itself, and `rpc.handle` resolves `webServer` through the
  // connection plugin's own fiber, so every dedicated channel registration
  // throws `cannot get property "webServer" without inject`. The `/api`
  // route is mounted by the connection plugin (with its own webServer scope)
  // and applies the same trust fence and browser authentication, so exact
  // routes below it work on both dsh lines.
  ctx.inject(['connection'], (ctx) => {
    const connection = ctx.get('connection') as HostConnectionHandle
    const handler: SubscriptionsRpcHandler = async (endpoint, payload, signal) => {
      try {
        return await dispatch(controller, speed, proxy, modelDefaults, extras, poolMode, endpoint, payload, signal)
      } catch (error) {
        return failure(error)
      }
    }
    const register = connection.fetch?.register as unknown as FetchRegisterCompat | undefined
    if (typeof register === 'function') {
      for (const endpoint of SUBSCRIPTIONS_AUTH_ENDPOINTS) {
        ctx.effect(
          () => register(fetchRouteFor(endpoint, handler)),
          `dsh-subscription-hub: /api/${SUBSCRIPTIONS_AUTH_PREFIX}${endpoint} route`,
        )
      }
    } else if (typeof connection.rpc?.handle === 'function') {
      ctx.effect(
        () => (connection.rpc.handle as RpcHandleCompat)(
          SUBSCRIPTIONS_AUTH_CHANNEL,
          handler,
          { authority: 'loopback' },
        ),
        'dsh-subscription-hub: /subscriptions-auth rpc channel',
      )
    }
  })
}
