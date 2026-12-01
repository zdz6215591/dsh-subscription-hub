/**
 * dsh-subscription-hub: register OAuth-subscription LLM providers
 * (Codex, Claude, Grok, Copilot, Antigravity, Command Code, CodeBuddy, Zed)
 * on `ctx.llm`, and expose the `/subscriptions-auth` RPC channel the web
 * Settings page uses to run the logins. The token store lives at
 * `~/.dsh/plugins/subscriptions/auth.json`; the channel registers only when
 * a host `connection` service exists, so headless compositions load fine.
 * @module dsh-subscription-hub
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { errorChain } from '@deepseek-ai/dsh-llm'
import type {
  AdapterRegistrationHandle,
  GenerateOptions,
  LlmAdapter,
  LlmModelInfo,
  LlmResolvedModelInfo,
} from '@deepseek-ai/dsh-llm'
// Type-only: activates the `ctx.tools` Context merge for the inject block.
import type {} from '@deepseek-ai/dsh-tools'
import type { AttachmentStore, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { OAuthFlowManager, type OAuthAttempt } from './auth/oauth-flow.js'
import { DeviceFlowManager, type DeviceAttempt } from './auth/device-flow.js'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * A Kiro sign-in's account label. It keys the stored account, so it must stay
 * the same across sign-ins of one account: the access token changes every
 * time, and a label cut from it made each re-sign-in a duplicate account that
 * orphaned the old one's refused-model records. The profile ARN names the
 * account; the refresh token is the fallback when Kiro sent no profile.
 * @param source - the sign-in method, for a readable prefix.
 * @param profileArn - the profile the sign-in belongs to, when known.
 * @param refreshToken - the sign-in's refresh token.
 * @returns a stable, non-secret label.
 */
function kiroAccountLabel(source: string, profileArn: string | undefined, refreshToken: string): string {
  const identity = profileArn !== undefined && profileArn !== '' ? profileArn : refreshToken
  return `kiro-${source.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${createHash('sha256').update(identity).digest('hex').slice(0, 10)}`
}
import { readClaudeCodeCredentials, refreshClaudeSynced } from './auth/claude-code-creds.js'
import { BadRequest, registerAuthRpc } from './auth/rpc.js'
import { CodexClientVersionCache } from './providers/codex-client-version.js'
import { ImageAccountPool } from './providers/image-pool.js'
import { recordStreamTokenUsage } from './stats/token-savings.js'
import type {
  AuthController,
  ClineAutoConfigureView,
  ImageBytesResult,
  LoginMethod,
  ModelDefaultsCatalog,
  ModelDefaultsController,
  ModelDefaultView,
  ProviderStatus,
  SpeedController,
  SpeedTier,
  VideoBytesResult,
} from './auth/rpc.js'
import {
  defaultEffortOf,
  loadModelDefaults,
  setDefaultEffort,
} from './model-defaults.js'
import {
  accountKeyOf,
  deleteAccountSession,
  listAccounts,
  saveAccountSession,
  setDefaultAccount,
  PROVIDER_IDS,
} from './auth/store.js'
import type {
  AgySession,
  ClaudeSession,
  ClineSession,
  CodexSession,
  CodeBuddySession,
  QoderSession,
  CommandCodeSession,
  CopilotSession,
  GrokSession,
  ProviderId,
  StoredSession,
  TraeSession,
  JoyCodeSession,
  ZedSession,
  KiroSession,
  MistralSession,
} from './auth/store.js'
import { DISCOVERY_TIMEOUT_MS, validateModels, withTimeout } from './providers/common.js'
import type { ModelEntry, ModelListNotFetched, ProviderUsage } from './providers/common.js'
import { AccountTokenManager } from './providers/accounts.js'
import type { AccountAwareAdapter } from './providers/accounts.js'
import { DEFAULT_RATE_LIMIT_MAX_WAIT_MS, resolveRateLimitWait } from './providers/rate-limit.js'
import type { RateLimitConfig } from './providers/rate-limit.js'
import { catalogStore } from './providers/catalog-store.js'
import { PoolAdapter } from './providers/pool.js'
import { registerWithAlias } from './tools/registration.js'
import { buildAccountPools, poolKey } from './providers/pool-family.js'
import type { PoolDefinition, PoolMemberRef } from './providers/pool-family.js'
import { PoolHealthRegistry } from './providers/pool-health.js'
import { PoolUsageTracker } from './providers/pool-usage.js'
import { createPoolModeController } from './providers/pool-mode.js'
import {
  CodexAdapter,
  codexFlow,
  CODEX_PREEMPT_MS,
  codexProfileClaims,
  exchangeCodexCode,
  fetchCodexUsage,
  fetchCodexResetCredits,
  consumeCodexResetCredit,
  isCodexPermanentRefreshError,
  refreshCodex,
} from './providers/codex.js'
import { ResetRedemption } from './providers/reset-redemption.js'
import {
  ClaudeAdapter,
  claudeFlow,
  CLAUDE_PREEMPT_MS,
  exchangeClaudeCode,
  fetchClaudeUsage,
  isClaudePermanentRefreshError,
  refreshClaude,
} from './providers/claude.js'
import {
  GrokAdapter,
  grokFlow,
  GROK_PREEMPT_MS,
  exchangeGrokCode,
  fetchGrokUsage,
  isGrokPermanentRefreshError,
  refreshGrok,
} from './providers/grok.js'
import {
  CopilotAdapter,
  COPILOT_PREEMPT_MS,
  completeCopilotLogin,
  copilotDeviceFlow,
  isCopilotPermanentRefreshError,
  refreshCopilot,
} from './providers/copilot.js'
import {
  AgyAdapter,
  AGY_PREEMPT_MS,
  agyFlow,
  exchangeAgyCode,
  fetchAgyUsage,
  isAgyPermanentRefreshError,
  refreshAgy,
  setAgyIdentity,
} from './providers/agy.js'
import {
  CommandCodeAdapter,
  COMMANDCODE_PREEMPT_MS,
  fetchCommandCodeUsage,
  importCommandCodeCli,
  isCommandCodePermanentRefreshError,
  refreshCommandCode,
  sessionFromCommandCodePaste,
  startCommandCodeLogin,
  setCommandCodeCliVersion,
} from './providers/commandcode.js'
import {
  CodeBuddyAdapter,
  CODEBUDDY_PREEMPT_MS,
  checkinCodeBuddy,
  completeCodeBuddyLogin,
  fetchCodeBuddyUsage,
  isCodeBuddyPermanentRefreshError,
  refreshCodeBuddy,
  startCodeBuddyLogin,
  autoCheckinCodeBuddy,
  getCodeBuddyCheckinStatus,
  recordManualCheckin,
} from './providers/codebuddy.js'
import {
  ClineAdapter,
  CLINE_BASE_URL,
  CLINE_PREEMPT_MS,
  ClinePinStore,
  assertUsableClineKey,
  extractAvailableProviders,
  parseRouting,
  fetchClineUsage,
  isClinePermanentRefreshError,
  maskClineKey,
  mergeUpstreams,
  refreshCline,
  sessionFromClineKey,
  validateChannelBody,
  classifyUpstreamError,
} from './providers/cline/index.js'
import type { ClineUpstreamStatus, ClineUpstreamVerdict } from './providers/cline/index.js'
import type { ClineChannelVerdicts } from './providers/cline/pins.js'
import { planClinePin } from './providers/cline/auto-configure.js'
import {
  TraeAdapter,
  TRAE_PREEMPT_MS,
  claimTraeCheckin,
  fetchTraeUsage,
  getTraeCheckinStatusView,
  autoCheckinTrae,
  importTraeAccounts,
  isTraePermanentRefreshError,
  recordTraeCheckin,
  refreshTrae,
  traeImportFailureMessage,
  traeNotSignedInError,
} from './providers/trae/index.js'
import type { TraeImportFailure } from './providers/trae/index.js'
import { JoyCodeAdapter } from './providers/joycode.js'
import type { JoyCodeBrowserLogin } from './providers/joycode/login.js'
import { startJoyCodeBrowserLogin } from './providers/joycode/login.js'
import {
  importJoyCodeIde,
  isJoyCodePermanentRefreshError,
  joyCodeImportFailureMessage,
  joyCodeNotSignedInError,
  joyCodeSessionFromCallback,
  joyCodeSessionFromPaste,
  refreshJoyCodeSession,
} from './providers/joycode-session.js'
import {
  ZedAdapter,
  ZED_PREEMPT_MS,
  fetchZedUsage,
  importZedDesktop,
  isZedPermanentRefreshError,
  refreshZed,
  sessionFromZedPaste,
} from './providers/zed.js'
import {
  KIRO_KEY_PREFIX,
  KiroAdapter,
  assertUsableKiroKey,
  fetchKiroUsage,
  readKiroCliSignIn,
  readKiroIdeSignIn,
  sessionFromKiroSignIn,
  startKiroSignIn,
  isKiroPermanentRefreshError,
  maskKiroKey,
  refreshKiro,
  sessionFromKiroKey,
} from './providers/kiro/index.js'
import type { KiroSignIn } from './providers/kiro/index.js'
import { importLocalMistralKey } from './providers/mistral-keyring.js'
import { VIBE_INSTALL_HINT, runVibeSignIn } from './providers/mistral-signin.js'
import { exchangeMistralSignIn, pollMistralSignIn, startMistralSignIn, verifyMistralKey, writeSignInDiagnostic } from './providers/mistral-oauth.js'
import {
  MistralAdapter,
  assertUsableMistralKey,
  fetchMistralUsage,
  isMistralPermanentRefreshError,
  maskMistralKey,
  refreshMistral,
  sessionFromMistralKey,
} from './providers/mistral.js'
import {
  filterVisible,
  hiddenIds,
  markProviderModelsRead,
  setModelVisible,
  syncDiscoveredModels,
} from './model-visibility.js'
import { registerSubCommand } from './command.js'
import type { SubCommandDeps } from './command.js'
import { QoderAdapter, isQoderPermanentRefreshError, probeQoderPat } from './providers/qoder/index.js'
import { QODER_PREEMPT_MS } from './providers/qoder/index.js'
import { qoderSessionFromPaste } from './providers/qoder-session.js'
import { writeRegisteredProviders } from './startup-diagnostics.js'
import { autoCheckinQoder, claimQoderCheckin, getQoderCheckinStatusView, recordQoderCheckin } from './providers/qoder/checkin.js'
import type { QoderRegion } from './providers/qoder/index.js'
import { modelVendorFor } from './model-vendor.js'
import { createLabBadgeStore } from './lab-badge-store.js'
import { createXSearchTool } from './tools/x-search.js'
import { createImageGenerateTool } from './tools/image-generate.js'
import { createVideoGenerateTool, videosDirectory } from './tools/video-generate.js'
import { proxiedFetch, proxyGetConfig, proxySetConfig, proxyTestConnection } from './http.js'

export type { ModelEntry, ProviderUsage, UsageWindow } from './providers/common.js'
export type { RateLimitConfig, RateLimitWait } from './providers/rate-limit.js'
export type { ProviderStatus } from './auth/rpc.js'
export type {
  AgySession,
  ClaudeSession,
  CodexSession,
  CodeBuddySession,
  QoderSession,
  CommandCodeSession,
  CopilotSession,
  GrokSession,
  ProviderId,
  JoyCodeSession,
  ZedSession,
  KiroSession,
  MistralSession,
} from './auth/store.js'

export const name = 'dsh-subscription-hub'
export const inject = ['llm']

/** Default maximum provider idle time while one stream read is outstanding. */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000

/** Bound on one pool quota poll — member selection must not hang on a usage endpoint. */
export const POOL_USAGE_TIMEOUT_MS = DISCOVERY_TIMEOUT_MS
export { withTimeout } from './providers/common.js'

/** Plugin config, validated by the same-named schemastery schema. */
export interface Config {
  /** Provider routes to register; defaults to all eight. */
  providers?: ProviderId[]
  /** Maximum provider idle time while one stream read is outstanding (default five minutes). */
  streamIdleTimeoutMs?: number
  /**
   * Antigravity client version to present, when the release has moved past the
   * baked-in default and Antigravity refuses it ('no longer supported').
   */
  agyVersion?: string
  /** Whole Antigravity User-Agent override, when the version alone is not enough. */
  agyUserAgent?: string
  /**
   * CLI version Command Code is told this route presents, when its gate demands a
   * newer one than the baked-in default.
   */
  commandCodeCliVersion?: string
  /**
   * Send Mistral's Vibe attribution metadata. Default on: it is what charges the
   * plan allowance instead of the pay-as-you-go wallet.
   */
  mistralVibeAttribution?: boolean
  /** Whether and how long a route waits out a closed rate-limit window. */
  rateLimit?: RateLimitConfig
  /** Advisory model catalogs for providers whose discovery you want to override, per provider. */
  models?: {
    codex?: ModelEntry[]
    claude?: ModelEntry[]
    grok?: ModelEntry[]
    copilot?: ModelEntry[]
    agy?: ModelEntry[]
    commandcode?: ModelEntry[]
    cline?: ModelEntry[]
    codebuddy?: ModelEntry[]
    qoder?: ModelEntry[]
    trae?: ModelEntry[]
    joycode?: ModelEntry[]
    zed?: ModelEntry[]
    kiro?: ModelEntry[]
    mistral?: ModelEntry[]
  }
  /** Same-subscription account pools (and optional extra tier models). */
  pool?: {
    /** Enable account pooling (default true; needs ≥2 accounts of one provider). */
    enabled?: boolean
    /** Member selection: plain priority failover, or quota-aware urgency scheduling. */
    strategy?: 'priority' | 'quota_aware'
    /** A challenger must out-score the sticky member by this factor to take over (default 2). */
    switchMargin?: number
    /** Auto-pool every catalog model across a provider's logged-in accounts (default true). */
    autoAccounts?: boolean
    /** @deprecated Use {@link autoAccounts}. */
    autoFamilies?: boolean
    /** Explicit account lists for one catalog model (same provider); replaces the auto pool. */
    families?: Record<string, PoolMemberRef[]>
    /** Extra picker entries with heterogeneous fallbacks, listed under the first member's provider. */
    tiers?: Record<string, PoolMemberRef[]>
  }
}

const providerIdSchema = z.union(['codex', 'claude', 'grok', 'copilot', 'agy', 'commandcode', 'cline', 'codebuddy', 'qoder', 'trae', 'joycode', 'zed', 'kiro', 'mistral'])
const modelEntrySchema: z<ModelEntry> = z.object({
  id: z.string().required(),
  name: z.string(),
  contextWindow: z.number().step(1).min(1),
  maxTokens: z.number().step(1).min(1),
  // The full vocabulary, so a config can describe a video- or audio-accepting
  // model. Accepting the value does not make the request path able to send it —
  // declaring a capability is honest, pretending to use it would not be.
  inputModalities: z.array(z.union(['text', 'image', 'video', 'audio', 'file'])),
  wire: z.union(['chat-completions', 'responses']),
})

const poolMemberSchema: z<PoolMemberRef> = z.object({
  provider: providerIdSchema.required(),
  account: z.string(),
  model: z.string().required(),
})

export const Config: z<Config> = z.object({
  /**
   * DERIVED from {@link PROVIDER_IDS}, never a literal.
   *
   * This was a hardcoded array of the provider ids, and schemastery INJECTS a
   * declared default whenever the field is omitted — so the literal silently
   * became the route list for every user who never set `providers` explicitly,
   * and the `?? [...PROVIDER_IDS]` fallback at the use site never fired at all.
   * Adding a route therefore meant editing the id union, the schema, the switch,
   * the catalogs, the client tables AND this array; forgetting the last one
   * produced a route that was fully implemented and never registered, with the
   * only symptom being an empty model list and no error anywhere.
   */
  providers: z.array(providerIdSchema).default([...PROVIDER_IDS]),
  streamIdleTimeoutMs: z.number().min(1).default(DEFAULT_STREAM_IDLE_TIMEOUT_MS),
  agyVersion: z.string(),
  agyUserAgent: z.string(),
  commandCodeCliVersion: z.string(),
  mistralVibeAttribution: z.boolean().default(true),
  rateLimit: z.object({
    wait: z.boolean().default(true),
    maxWaitMs: z.number().min(1).default(DEFAULT_RATE_LIMIT_MAX_WAIT_MS),
  }),
  models: z.object({
    codex: z.array(modelEntrySchema),
    claude: z.array(modelEntrySchema),
    grok: z.array(modelEntrySchema),
    copilot: z.array(modelEntrySchema),
    agy: z.array(modelEntrySchema),
    commandcode: z.array(modelEntrySchema),
    cline: z.array(modelEntrySchema),
    codebuddy: z.array(modelEntrySchema),
    qoder: z.array(modelEntrySchema),
    trae: z.array(modelEntrySchema),
    zed: z.array(modelEntrySchema),
    kiro: z.array(modelEntrySchema),
    mistral: z.array(modelEntrySchema),
  }),
  pool: z.object({
    enabled: z.boolean().default(true),
    strategy: z.union(['priority', 'quota_aware']).default('quota_aware'),
    switchMargin: z.number().min(1).default(2),
    autoAccounts: z.boolean().default(true),
    autoFamilies: z.boolean(),
    families: z.dict(z.array(poolMemberSchema)),
    tiers: z.dict(z.array(poolMemberSchema)),
  }),
})

/**
 * Validate and detach the model catalog for every provider.
 *
 * The configured list is the ONLY source. There used to be a built-in
 * `DEFAULT_MODELS` table here, substituted whenever a provider's config list was
 * empty, and it was the single largest source of fabricated model data in this
 * plugin: because `resolveCatalog` always returned a non-empty list, every
 * adapter's "discovery failed" branch silently served that table as the
 * account's roster — a full-looking picker of ids and context windows that
 * upstream had never supplied. A reader could not tell a healthy route from a
 * broken one, which is the failure this change exists to remove.
 *
 * A provider with nothing configured now resolves an EMPTY catalog, and a route
 * whose discovery returns nothing lists nothing and says so (see the adapter's
 * `notFetchedReason` and the `visibility` endpoint).
 */
function resolveCatalog(models: Config['models']): Record<ProviderId, ModelEntry[]> {
  const resolve = (provider: ProviderId): ModelEntry[] => {
    // Schemastery injects `[]` for omitted array fields, so an empty list and an
    // absent one both mean "nothing configured".
    return validateModels(models?.[provider] ?? [], `${name}: models.${provider}`)
  }
  return {
    codex: resolve('codex'),
    claude: resolve('claude'),
    grok: resolve('grok'),
    copilot: resolve('copilot'),
    agy: resolve('agy'),
    commandcode: resolve('commandcode'),
    cline: resolve('cline'),
    codebuddy: resolve('codebuddy'),
    qoder: resolve('qoder'),
    trae: resolve('trae'),
    joycode: resolve('joycode'),
    zed: resolve('zed'),
    kiro: resolve('kiro'),
    mistral: resolve('mistral'),
  }
}

/** The display account of a stored session, for the status endpoint. */
function accountOf(provider: ProviderId, session: StoredSession | undefined): string | undefined {
  if (session === undefined) return undefined
  switch (provider) {
    case 'codex': {
      const codex = session as CodexSession
      // Sessions stored before identity claims were persisted still carry the
      // id token: decode the email on the fly instead of forcing a re-login.
      return codex.emailAddress ?? codexProfileClaims(codex.idToken).emailAddress ?? codex.accountId
    }
    case 'claude': return (session as ClaudeSession).emailAddress
    case 'grok': return (session as GrokSession).account
    case 'copilot': return (session as CopilotSession).account
    case 'agy': return (session as AgySession).account
    case 'commandcode': return (session as CommandCodeSession).account
    case 'cline': return (session as ClineSession).account
    case 'codebuddy': return (session as CodeBuddySession).account
    // ccount is the upstream display name (iqoog), which is what a reader
    // recognizes; falling back to the id keeps an account row labeled anyway.
    case 'qoder': return (session as QoderSession).account ?? (session as QoderSession).userId
    case 'trae': return (session as TraeSession).account ?? (session as TraeSession).userId
    case 'joycode': return (session as JoyCodeSession).account ?? (session as JoyCodeSession).userId
    case 'zed': return (session as ZedSession).account ?? (session as ZedSession).userId
    case 'kiro': return (session as KiroSession).account
    case 'mistral': return (session as MistralSession).account
  }
}

/** The plan name a stored session carries, when the provider told us. */
function planOf(provider: ProviderId, session: StoredSession): string | undefined {
  switch (provider) {
    case 'codex': return (session as CodexSession).planType
    case 'claude': return (session as ClaudeSession).subscriptionType
    case 'grok': return undefined
    case 'copilot': return undefined
    case 'agy': return undefined
    case 'commandcode': return undefined
    case 'cline': return undefined
    case 'codebuddy': return undefined
    // The upstream reports the plan (Pro Trial), and it is a real signal: it is
    // what tells a reader whether the daily credits are on trial or paid.
    case 'qoder': return undefined
    // The channel IS the plan distinction for Trae: the two CN surfaces are
    // separate products with their own rosters.
    case 'trae': return (session as TraeSession).channel === 'solo' ? 'TRAE SOLO CN' : 'Trae CN IDE'
    // JoyCode's `userInfo` states no plan of its own, so the account row shows
    // nothing rather than a tier this route cannot read.
    case 'joycode': return undefined
    case 'zed': return undefined
    // Kiro states a plan in Get-Usage-Limits only, which the card's quota view shows.
    case 'kiro': return undefined
    // Mistral states its plan in the billing answer, which the usage view shows.
    case 'mistral': return undefined
  }
}

/** Per-provider per-account usage lookup; providers without a usage endpoint are absent. */
type UsageFetchers = Partial<Record<ProviderId, (account: string, signal: AbortSignal, force?: boolean) => Promise<ProviderUsage>>>

/**
 * Auth operations behind the `/subscriptions-auth` RPC channel: start/complete
 * OAuth attempts in the background, feed pasted codes, cancel, log out, and
 * answer usage lookups.
 *
 * @internal Exported for tests only; not part of the plugin's public surface.
 */
export class SubscriptionsAuthController implements AuthController {
  /** Last login failure per provider, surfaced as `detail` until the next success. */
  private lastError = new Map<ProviderId, string>()
  /**
   * Device-flow logins whose poll already settled but whose token exchange +
   * persist is still running. Between those two moments the attempt is gone
   * from the flow manager (busy=false) while no session exists yet
   * (loggedIn=false) — counting this window as busy keeps the Settings page
   * polling until the card can show the real outcome.
   */
  private finalizing = new Set<ProviderId>()

  /** In-flight OAuth completions, one per provider at most. */
  private completions = new Map<ProviderId, Promise<void>>()

  /**
   * Per-provider claim counter. Everything that takes ownership of a
   * provider's session — starting a login, importing Claude Code credentials,
   * cancelling, logging out — bumps it, and a session write carrying an older
   * number has been superseded and is dropped.
   *
   * The counter is what makes a late OAuth completion safe: an attempt leaves
   * `OAuthFlowManager`'s pending map the moment its callback delivers the
   * code, while the token exchange that follows can still run for seconds. For
   * that whole window `pending(provider)?.cancel()` is a no-op, so ownership
   * cannot be read off the flow manager.
   */
  private claims = new Map<ProviderId, number>()

  /**
   * JoyCode's browser-login attempts, keyed by provider.
   *
   * The flow is a local callback listener rather than a code the user pastes, so
   * the controller has to hold the attempt to close it: cancelling, logging out,
   * or starting a second attempt must free the bound port first.
   */
  private readonly joyCodeLogins = new Map<ProviderId, JoyCodeBrowserLogin>()
  /** In-flight Kiro browser sign-ins, one per route. */
  private readonly kiroSignIns = new Map<ProviderId, KiroSignIn>()

  constructor(
    private readonly flows: OAuthFlowManager,
    /** Device-flow attempts (copilot); polled in the background like the loopback flows. */
    private readonly deviceFlows: DeviceFlowManager,
    /** Announces an auth-state change so catalog readers re-query (fires `llm/adapters-updated`). */
    private readonly onAuthChanged: (provider: ProviderId, account?: string) => void,
    /** Lazy attachment-store lookup for the `image` endpoint. */
    private readonly resolveAttachments: () => AttachmentStore | undefined,
    /** Usage lookups for providers that expose a usage endpoint. */
    private readonly usageFetchers: UsageFetchers = {},
    /**
     * Reads the Claude Code session from its own store. Constructor-injected so
     * tests can drive both login paths without a real credential store; the
     * plugin itself always uses the default.
     */
    private readonly readClaudeCreds: () => ClaudeSession | undefined = readClaudeCodeCredentials,
    /**
     * The pool's usage cache, when the pool is enabled. Routing `usage`
     * through it (instead of the raw fetcher) means the Settings page shares
     * the same negative cache as `quota_aware` selection — reopening the
     * page can no longer re-hit an endpoint that is still cooling down from
     * a 429.
     */
    private readonly poolUsage: PoolUsageTracker | undefined = undefined,
    private readonly resetRedemption?: ResetRedemption,
  ) {}

  prepareReset(account: string, signal: AbortSignal) {
    if (!this.resetRedemption) throw new BadRequest('Reset redemption unavailable')
    return this.resetRedemption.prepare(account, AbortSignal.any([signal, AbortSignal.timeout(20_000)]))
  }

  async consumeReset(account: string, ticket: string, signal: AbortSignal): Promise<void> {
    if (!this.resetRedemption) throw new BadRequest('Reset redemption unavailable')
    await this.resetRedemption.redeem(account, ticket, AbortSignal.any([signal, AbortSignal.timeout(20_000)]))
  }

  usage(provider: ProviderId, account: string, signal: AbortSignal, force = false): Promise<ProviderUsage> {
    const fetcher = this.usageFetchers[provider]
    if (fetcher === undefined) return Promise.resolve({ supported: false })
    // `force` is the caller's "read the source, not a snapshot" and has to reach
    // the fetcher too: a route with its own reader cache (Qoder, 60s) would
    // otherwise answer an explicit refresh from that cache and the card would
    // show the balance from before whatever the user just did.
    if (this.poolUsage === undefined) return fetcher(account, signal, force)
    return this.poolUsage.snapshotFor(provider, account, force)
  }

  async readImage(ref: ImageAttachmentRef, signal: AbortSignal): Promise<ImageBytesResult> {
    const attachments = this.resolveAttachments()
    if (attachments === undefined) {
      throw new Error('no attachment service is mounted; generated-image bytes are unavailable')
    }
    const stored = await attachments.readImage(ref, signal)
    return { mediaType: stored.ref.mediaType, dataBase64: Buffer.from(stored.data).toString('base64') }
  }

  async readVideo(name: string, signal: AbortSignal): Promise<VideoBytesResult> {
    // The RPC layer validated `name` down to a bare file name, so this join
    // cannot escape the videos directory.
    const data = await readFile(join(videosDirectory(), name), { signal })
    return { mediaType: 'video/mp4', dataBase64: data.toString('base64') }
  }

  async status(provider: ProviderId): Promise<ProviderStatus> {
    const entries = await listAccounts(provider)
    // The plan name is shown by the usage section, so `detail` only carries errors.
    const detail = this.lastError.get(provider)
    return {
      busy: this.flows.isBusy(provider) || this.deviceFlows.isBusy(provider) || this.finalizing.has(provider),
      accounts: entries.map(({ key, session }, index) => {
        const account = accountOf(provider, session)
        const plan = planOf(provider, session)
        return {
          key,
          isDefault: index === 0,
          expiresAt: session.expiresAt,
          ...account === undefined ? {} : { account },
          ...plan === undefined ? {} : { plan },
        }
      }),
      ...detail === undefined ? {} : { detail },
    }
  }

  async login(provider: ProviderId, method?: LoginMethod): Promise<{ authorizeUrl: string; userCode?: string }> {
    if (provider === 'claude' && method !== 'oauth') {
      const imported = this.readClaudeCreds()
      if (imported !== undefined) {
        // An OAuth attempt may be in flight from an earlier click — the user
        // logged in through the CLI meanwhile. Claiming supersedes it whether
        // it is still waiting for its code or already exchanging one; the
        // cancel on top of that frees the listener, so `busy` clears and the
        // still-open browser tab cannot finish the flow.
        this.claim('claude')
        this.flows.pending('claude')?.cancel()
        // Keychain imports are bound: only they sync refreshes back to
        // Claude Code's credential store.
        const session: ClaudeSession = { ...imported, keychainBound: true }
        await this.persist('claude', session)
        this.lastError.delete('claude')
        this.onAuthChanged('claude', accountKeyOf('claude', session))
        return { authorizeUrl: '' }
      }
      if (method === 'keychain') {
        throw new Error('no Claude Code credentials found; run `claude` and log in first, or choose the browser flow')
      }
      // No Claude Code CLI / credential store — fall back to interactive OAuth.
      const attempt = await this.flows.start('claude', claudeFlow)
      this.completions.set('claude', this.complete('claude', attempt, this.claim('claude')))
      return { authorizeUrl: attempt.authorizeUrl }
    }
    if (provider === 'claude') {
      // Explicit browser flow: skip the credential import entirely.
      const attempt = await this.flows.start('claude', claudeFlow)
      this.completions.set('claude', this.complete('claude', attempt, this.claim('claude')))
      return { authorizeUrl: attempt.authorizeUrl }
    }
    if (provider === 'copilot') {
      // Device flow: no redirect URI — the UI shows the user code while the
      // background task polls GitHub for the token.
      const attempt = await this.deviceFlows.start(provider, copilotDeviceFlow())
      this.finalizing.add(provider)
      void this.completeDevice(provider, attempt)
      return { authorizeUrl: attempt.verificationUrl, userCode: attempt.userCode }
    }
    if (provider === 'codebuddy') {
      const started = await startCodeBuddyLogin()
      this.finalizing.add(provider)
      const claim = this.claim(provider)
      this.completions.set(provider, this.completeCodeBuddy(started.state, claim))
      return { authorizeUrl: started.authorizeUrl }
    }
    if (provider === 'commandcode') {
      if (method === 'oauth') {
        const started = await startCommandCodeLogin()
        this.finalizing.add(provider)
        const claim = this.claim(provider)
        this.completions.set(provider, this.completeCommandCode(started.wait, claim))
        return { authorizeUrl: started.authorizeUrl }
      }
      const session = await importCommandCodeCli()
      await this.persist('commandcode', session)
      this.lastError.delete('commandcode')
      this.onAuthChanged('commandcode', accountKeyOf('commandcode', session))
      return { authorizeUrl: '' }
    }
    if (provider === 'zed') {
      const session = await importZedDesktop()
      await this.persist('zed', session)
      this.lastError.delete('zed')
      this.onAuthChanged('zed', accountKeyOf('zed', session))
      return { authorizeUrl: '' }
    }
    if (provider === 'trae') {
      // Trae accounts are imported from the local Trae installs (TRAE SOLO CN
      // and the Trae CN IDE), not an OAuth flow this plugin drives. Import every
      // channel found in one pass so one button connects both.
      const { imported, failures } = await importTraeAccounts()
      if (imported.length === 0) {
        this.lastError.set('trae', traeImportFailureMessage(failures))
        throw traeNotSignedInError()
      }
      for (const entry of imported) {
        await this.persist('trae', entry.session)
        this.onAuthChanged('trae', accountKeyOf('trae', entry.session))
      }
      this.lastError.delete('trae')
      return { authorizeUrl: '' }
    }
    if (provider === 'joycode') {
      // Two ways in, and the method decides which. The default is the product's
      // own browser/QR login: the JoyCode page (which shows the JD-app QR)
      // authorizes and then calls back a local port with a ptKey, so one click
      // and one scan is the whole flow. `import` reads the credential a local
      // JoyCode IDE already stored, for a desktop that is signed in.
      //
      // The raw JD QR endpoint is deliberately NOT implemented: the reference's
      // own postmortem records that JD stopped returning pt_key through
      // Set-Cookie on that flow (14 cookies, no pt_key), which is why that
      // project replaced it with exactly this page-driven login.
      if (method === 'import') {
        const imported = await importJoyCodeIde({ fetchFn: proxiedFetch })
        if (imported.session === undefined) {
          this.lastError.set('joycode', joyCodeImportFailureMessage(imported.probed))
          throw joyCodeNotSignedInError(imported.probed)
        }
        await this.persist('joycode', imported.session)
        this.lastError.delete('joycode')
        this.onAuthChanged('joycode', accountKeyOf('joycode', imported.session))
        return { authorizeUrl: '' }
      }
      // One attempt per provider: a second click must not leave the first
      // listener bound and waiting, and the older attempt's callback would
      // otherwise be indistinguishable from the newer one's.
      this.joyCodeLogins.get(provider)?.close()
      const login = await startJoyCodeBrowserLogin()
      this.joyCodeLogins.set(provider, login)
      this.completions.set(provider, this.completeJoyCode(login, this.claim(provider)))
      return { authorizeUrl: login.authorizeUrl }
    }
    if (provider === 'mistral') {
      // Mistral's own browser sign-in exists only inside the closed-source Vibe
      // CLI, which stores the credential it provisions in the OS keyring or
      // ~/.vibe/.env. So import reads that (keyring first, as the CLI prefers),
      // and a pasted key remains the fallback.
      if (method === 'import') {
        const imported = await importLocalMistralKey({
          run: async script => {
            const scriptPath = join(tmpdir(), `dsh-mistral-cred-${process.pid}-${Date.now()}.ps1`)
            try {
              await writeFile(scriptPath, script, 'utf8')
              const { stdout } = await execFileAsync(
                'powershell.exe',
                ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
                { timeout: 20_000, windowsHide: true, encoding: 'utf8' },
              )
              return stdout
            } finally {
              await rm(scriptPath, { force: true })
            }
          },
        })
        if (imported === undefined) {
          throw new Error('mistral: no Vibe CLI credential found (system keyring or ~/.vibe/.env). Run the Vibe CLI once and complete its browser sign-in, or paste an API key.')
        }
        const key = assertUsableMistralKey(imported.key, 'mistral')
        if (!await verifyMistralKey(proxiedFetch, key)) {
          throw new Error('mistral: the local Vibe CLI credential was rejected by the API; sign in again or paste an API key.')
        }
        const session = sessionFromMistralKey(key, `mistral-vibe-${maskMistralKey(key)}`)
        await this.persist('mistral', session)
        this.lastError.delete('mistral')
        this.onAuthChanged('mistral', accountKeyOf('mistral', session))
        return { authorizeUrl: '' }
      }
      // Zero-dependency sign-in, reverse-engineered from the vendor CLI: this route
      // starts a PKCE sign-in, the browser approves it, and the poll returns what
      // the page provisioned. The card opens the returned URL for us.
      try {
        const started = await startMistralSignIn(proxiedFetch)
        // A second click starts a new sign-in; the claim makes the older poller's
        // outcome stale, so it can neither store a key nor overwrite the newer
        // attempt's status when it finally times out.
        const claim = this.claim('mistral')
        const current = (): boolean => this.claims.get('mistral') === claim
        void pollMistralSignIn(proxiedFetch, started).then(async result => {
          if (!current()) return
          const fields = result.kind === 'ready' ? result.fields : []
          if (result.kind === 'failed') {
            await writeSignInDiagnostic({ fields, status: result.reason, adopted: 'none' })
            this.lastError.set('mistral', `mistral: sign-in did not complete (${result.reason})`)
            return
          }
          const resultKey = result.kind === 'ready' ? result.key : undefined
          const resultExchange = result.kind === 'ready' ? result.exchangeToken : undefined
          const resultCode = result.kind === 'ready' ? result.code : undefined
          // The poll may hand back a key outright, or an `exchange_token` that must be
          // exchanged. Only a credential the inference API ACCEPTS is stored: a token
          // that is not an API key would list an account that can never answer.
          // Every exchange shape tried is recorded, so a refusal names itself.
          const exchangeAttempts: { shape: string; status: number }[] = []
          let candidate: string | undefined = resultKey
          try {
            if (candidate === undefined && resultExchange !== undefined) {
              candidate = await exchangeMistralSignIn(proxiedFetch, resultExchange, {
                codeVerifier: started.verifier,
                processId: started.processId,
                attempts: exchangeAttempts,
                ...started.csrf === undefined ? {} : { csrf: started.csrf },
              })
            }
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error)
            await writeSignInDiagnostic({ fields, adopted: 'code', status: reason, attempts: exchangeAttempts })
            this.lastError.set('mistral', reason)
            return
          }
          if (candidate === undefined) {
            await writeSignInDiagnostic({ fields, adopted: resultCode === undefined ? 'none' : 'code' })
            this.lastError.set('mistral', 'mistral: the sign-in finished without a usable key; paste an API key')
            return
          }
          if (!await verifyMistralKey(proxiedFetch, candidate)) {
            await writeSignInDiagnostic({ fields, adopted: 'none' })
            this.lastError.set('mistral', 'mistral: the sign-in returned a credential the API rejects; paste an API key')
            return
          }
          const session = sessionFromMistralKey(assertUsableMistralKey(candidate, 'mistral'), `mistral-vibe-${maskMistralKey(candidate)}`)
          if (!current()) return
          await this.persist('mistral', session)
          this.lastError.delete('mistral')
          this.onAuthChanged('mistral', accountKeyOf('mistral', session))
        }).catch(error => {
          if (!current()) return
          this.lastError.set('mistral', `mistral: sign-in failed (${error instanceof Error ? error.message : String(error)})`)
        })
        return { authorizeUrl: started.signInUrl }
      } catch (error) {
        // Fall back to the vendor CLI when the console refuses (an older account, a
        // blocked network): its own setup still provisions a credential we import.
        this.lastError.set('mistral', `mistral: could not start the browser sign-in (${error instanceof Error ? error.message : String(error)}); trying the Vibe CLI`)
        void runVibeSignIn().then(async outcome => {
          if (outcome.kind !== 'found') return
          // The keyring match is by name, so verify the key against the inference
          // API before storing it, the same gate the browser sign-in uses.
          if (!await verifyMistralKey(proxiedFetch, outcome.key)) {
            this.lastError.set('mistral', 'mistral: the Vibe CLI credential was rejected by the API; paste an API key')
            return
          }
          const session = sessionFromMistralKey(assertUsableMistralKey(outcome.key, 'mistral'), `mistral-vibe-${maskMistralKey(outcome.key)}`)
          await this.persist('mistral', session)
          this.lastError.delete('mistral')
          this.onAuthChanged('mistral', accountKeyOf('mistral', session))
        }).catch(() => undefined)
        return { authorizeUrl: 'https://chat.mistral.ai/code/extensions' }
      }
    }
    if (provider === 'cline') {
      // Cline has no OAuth grant and no device flow: its only login is a pasted
      // API key, which the panel collects through the manual-input field. This
      // branch exists so the shared "login" button opens that field instead of
      // trying to start an authorization-code flow that cannot exist.
      return { authorizeUrl: '' }
    }
    if (provider === 'kiro') {
      // Three ways in, and the method decides which:
      //   - default: Kiro's own sign-in page, which offers Google, GitHub, AWS
      //     Builder ID and IAM Identity Center and reports the choice back, so
      //     the panel asks for nothing;
      //   - `oauth`: the AWS ways directly (Builder ID unless a Start URL is
      //     supplied), skipping Kiro's page;
      //   - `import`: the sign-in this machine's Kiro IDE already holds.
      if (method === 'import') {
        // kiro-cli's sign-in first (it refreshes its own token), then the IDE's.
        // Both are read where they live; nothing is copied.
        const local = await readKiroCliSignIn() ?? await readKiroIdeSignIn()
        if (local === undefined) {
          throw new Error('kiro: no kiro-cli or Kiro IDE sign-in found on this machine. Sign in to one of them, or paste an API key instead.')
        }
        const session = await sessionFromKiroSignIn({
          accessToken: local.accessToken,
          refreshToken: local.refreshToken,
          expiresAt: local.expiresAt,
          method: local.method ?? 'social',
          loginProvider: local.loginProvider ?? 'Kiro IDE',
          region: local.region ?? 'us-east-1',
          ...local.profileArn === undefined ? {} : { profileArn: local.profileArn },
          ...local.clientId === undefined ? {} : { clientId: local.clientId },
          ...local.clientSecret === undefined ? {} : { clientSecret: local.clientSecret },
        }, kiroAccountLabel('local', local.profileArn, local.refreshToken), proxiedFetch)
        await this.persist('kiro', session)
        this.lastError.delete('kiro')
        this.onAuthChanged('kiro', accountKeyOf('kiro', session))
        return { authorizeUrl: '' }
      }
      // One sign-in at a time: a second click must not leave the first loopback
      // listener bound and waiting for a callback the newer attempt owns.
      this.kiroSignIns.get(provider)?.cancel()
      const signIn = await startKiroSignIn({
        fetchFn: proxiedFetch,
        ...method === 'oauth' ? { direct: { method: 'builderid' as const, region: 'us-east-1' } } : {},
      })
      this.kiroSignIns.set(provider, signIn)
      this.completions.set(provider, this.completeKiro(signIn, this.claim(provider)))
      return { authorizeUrl: signIn.authorizeUrl }
    }
    const spec = provider === 'grok' ? await grokFlow() : provider === 'agy' ? agyFlow : codexFlow
    const attempt = await this.flows.start(provider, spec)
    // Claimed only once the attempt exists: a rejected `start()` (one attempt
    // per provider) must not supersede the attempt already running.
    this.completions.set(provider, this.complete(provider, attempt, this.claim(provider)))
    return { authorizeUrl: attempt.authorizeUrl }
  }

  /**
   * Take ownership of a provider's session, superseding every older claim.
   * @param provider - the provider route.
   * @returns the claim number a later write checks itself against.
   */
  private claim(provider: ProviderId): number {
    const next = (this.claims.get(provider) ?? 0) + 1
    this.claims.set(provider, next)
    return next
  }

  /**
   * Drive one attempt to a stored session; records failures for the status
   * endpoint. The exchange runs unsupervised — the attempt is gone from the
   * flow manager as soon as its code arrives — so the result is stored only
   * while `claim` still owns the provider's session.
   */
  private async complete(provider: ProviderId, attempt: OAuthAttempt, claim: number): Promise<void> {
    try {
      const code = await attempt.waitCode()
      const session = await this.exchange(provider, code, attempt)
      // Whoever claimed the session while the exchange ran owns it now, and
      // this result is stale. The check and the store call sit in one
      // synchronous stretch, and the store queues a write the moment it is
      // called, so a claim arriving after the check is ordered after this
      // write too.
      if (this.claims.get(provider) !== claim) return
      await this.persist(provider, session)
      this.lastError.delete(provider)
      this.onAuthChanged(provider, accountKeyOf(provider, session))
    } catch (error) {
      // A failure is as stale as a success would have been: whoever claimed
      // the session while the exchange ran owns what the card shows, so a
      // superseded attempt must not put an error on a provider that has since
      // been imported, logged in again, or logged out.
      if (this.claims.get(provider) !== claim) return
      // A user-cancelled attempt is not a failure worth surfacing. Every
      // in-tree canceller claims first, so the guard above already covers
      // this; the check stands on its own so the invariant does not depend on
      // callers ordering the two.
      if (!(error instanceof Error && error.message === 'login cancelled')) {
        this.lastError.set(provider, errorChain(error))
      }
    }
  }

  /** Drive one device-flow attempt to a stored session (the copilot path of {@link complete}). */
  private async completeDevice(provider: ProviderId, attempt: DeviceAttempt): Promise<void> {
    try {
      const githubToken = await attempt.waitToken()
      const session = await completeCopilotLogin(githubToken)
      await this.persist(provider, session)
      this.lastError.delete(provider)
      this.onAuthChanged(provider, accountKeyOf(provider, session))
    } catch (error) {
      // A user-cancelled attempt is not a failure worth surfacing.
      if (!(error instanceof Error && error.message === 'login cancelled')) {
        this.lastError.set(provider, errorChain(error))
      }
    } finally {
      this.finalizing.delete(provider)
    }
  }

  private async completeKiro(signIn: KiroSignIn, claim: number): Promise<void> {
    try {
      const outcome = await signIn.wait
      if (this.claims.get('kiro') !== claim) return
      if (!outcome.ok) throw new Error(outcome.error)
      const session = await sessionFromKiroSignIn(
        outcome.result,
        kiroAccountLabel(outcome.result.loginProvider, outcome.result.profileArn, outcome.result.refreshToken),
        proxiedFetch,
      )
      if (this.claims.get('kiro') !== claim) return
      await this.persist('kiro', session)
      this.lastError.delete('kiro')
      this.onAuthChanged('kiro', accountKeyOf('kiro', session))
    } catch (error) {
      if (this.claims.get('kiro') !== claim) return
      this.lastError.set('kiro', errorChain(error))
    } finally {
      this.kiroSignIns.delete('kiro')
    }
  }

  private async completeJoyCode(login: JoyCodeBrowserLogin, claim: number): Promise<void> {
    try {
      const session = await joyCodeSessionFromCallback(await login.callback, proxiedFetch)
      if (this.claims.get('joycode') !== claim) return
      await this.persist('joycode', session)
      this.lastError.delete('joycode')
      this.onAuthChanged('joycode', accountKeyOf('joycode', session))
    } catch (error) {
      // The claim check keeps an abandoned attempt from reporting an error over
      // a login that has since succeeded — including the close() that a second
      // click performs on this attempt.
      if (this.claims.get('joycode') !== claim) return
      this.lastError.set('joycode', errorChain(error))
    } finally {
      this.joyCodeLogins.delete('joycode')
      login.close()
    }
  }

  private async completeCodeBuddy(state: string, claim: number): Promise<void> {
    try {
      const session = await completeCodeBuddyLogin(state)
      if (this.claims.get('codebuddy') !== claim) return
      await this.persist('codebuddy', session)
      this.lastError.delete('codebuddy')
      this.onAuthChanged('codebuddy', accountKeyOf('codebuddy', session))
    } catch (error) {
      if (this.claims.get('codebuddy') !== claim) return
      if (!(error instanceof Error && error.message === 'login cancelled')) {
        this.lastError.set('codebuddy', errorChain(error))
      }
    } finally {
      this.finalizing.delete('codebuddy')
    }
  }

  private async completeCommandCode(wait: () => Promise<CommandCodeSession>, claim: number): Promise<void> {
    try {
      const session = await wait()
      if (this.claims.get('commandcode') !== claim) return
      await this.persist('commandcode', session)
      this.lastError.delete('commandcode')
      this.onAuthChanged('commandcode', accountKeyOf('commandcode', session))
    } catch (error) {
      if (this.claims.get('commandcode') !== claim) return
      if (!(error instanceof Error && error.message === 'login cancelled')) {
        this.lastError.set('commandcode', errorChain(error))
      }
    } finally {
      this.finalizing.delete('commandcode')
    }
  }

  private exchange(provider: ProviderId, code: string, attempt: OAuthAttempt): Promise<StoredSession> {
    switch (provider) {
      case 'codex':
        return exchangeCodexCode(code, attempt.pkce.verifier, attempt.redirectUri)
      case 'claude':
        return exchangeClaudeCode(code, attempt.pkce.verifier, attempt.redirectUri, attempt.state)
      case 'grok':
        return exchangeGrokCode(code, attempt.pkce.verifier, attempt.redirectUri, attempt.pkce.challenge)
      case 'copilot':
        // Device flow: exchange happens in completeDevice, never here.
        return Promise.reject(new Error('copilot uses the device flow; no authorization code to exchange'))
      case 'agy':
        return exchangeAgyCode(code, attempt.pkce.verifier, attempt.redirectUri)
      case 'commandcode':
      case 'cline':
      case 'codebuddy':
      case 'qoder':
      case 'trae':
      case 'joycode':
      case 'kiro':
      case 'mistral':
      case 'zed':
        return Promise.reject(new Error(`${provider} does not use the authorization-code exchange`))
    }
  }

  private persist(provider: ProviderId, session: StoredSession): Promise<void> {
    // Keyed by the account's stable identity: re-logging the same account
    // updates in place, a different account appends.
    return saveAccountSession(provider, accountKeyOf(provider, session), session as never)
  }

  /**
   * Settle once no OAuth completion is running for a provider.
   *
   * @internal Exported for tests only: a login's token exchange outlives the
   * `login()` call that started it, and a test asserting on what it stored
   * would otherwise have to guess at a timeout.
   */
  async settled(provider: ProviderId): Promise<void> {
    await this.completions.get(provider)
  }

  async manual(provider: ProviderId, input: string): Promise<void> {
    if (provider === 'zed') {
      const session = await sessionFromZedPaste(input)
      await this.persist('zed', session)
      this.lastError.delete('zed')
      this.onAuthChanged('zed', accountKeyOf('zed', session))
      return
    }
    if (provider === 'commandcode') {
      const session = await sessionFromCommandCodePaste(input)
      await this.persist('commandcode', session)
      this.lastError.delete('commandcode')
      this.onAuthChanged('commandcode', accountKeyOf('commandcode', session))
      return
    }
    if (provider === 'mistral') {
      // A Mistral login IS a pasted key: the API authenticates the key itself, so
      // there is nothing to exchange and no browser hop to make.
      const key = assertUsableMistralKey(input, 'mistral')
      const session = sessionFromMistralKey(key, `mistral-${maskMistralKey(key)}`)
      await this.persist('mistral', session)
      this.lastError.delete('mistral')
      this.onAuthChanged('mistral', accountKeyOf('mistral', session))
      return
    }
    if (provider === 'cline') {
      // A Cline login IS a pasted key: there is no OAuth or device flow, so the
      // paste path doubles as the login path.
      const key = assertUsableClineKey(input, 'cline')
      const session = sessionFromClineKey(key, `cline-${maskClineKey(key)}`)
      await this.persist('cline', session)
      this.lastError.delete('cline')
      this.onAuthChanged('cline', accountKeyOf('cline', session))
      return
    }
    if (provider === 'qoder') {
      const session = await qoderSessionFromPaste(input)
      await this.persist('qoder', session)
      this.lastError.delete('qoder')
      this.onAuthChanged('qoder', accountKeyOf('qoder', session))
      return
    }
    if (provider === 'joycode') {
      // JoyCode also has an import path (login), and this is the other half:
      // a ptKey + user id pasted from a machine whose JoyCode is signed in.
      const session = await joyCodeSessionFromPaste(input, proxiedFetch)
      await this.persist('joycode', session)
      this.lastError.delete('joycode')
      this.onAuthChanged('joycode', accountKeyOf('joycode', session))
      return
    }
    if (provider === 'kiro') {
      // Three pastes reach this branch:
      //   - an API key (`ksk_…`), which is a whole sign-in by itself;
      //   - the full address of the tab a browser sign-in ended on, for a browser
      //     that runs on another machine (the loopback listener cannot be reached
      //     from there, so the address is pasted back and fed to the attempt);
      //   - anything else is refused with the reason.
      const trimmed = input.trim()
      if (trimmed.startsWith(KIRO_KEY_PREFIX)) {
        const key = assertUsableKiroKey(trimmed, 'kiro')
        const session = await sessionFromKiroKey(key, `kiro-${maskKiroKey(key)}`, proxiedFetch)
        await this.persist('kiro', session)
        this.lastError.delete('kiro')
        this.onAuthChanged('kiro', accountKeyOf('kiro', session))
        return
      }
      if (/^https?:\/\//i.test(trimmed)) {
        const pending = this.kiroSignIns.get('kiro')
        if (pending === undefined) {
          throw new Error('kiro: no sign-in is in progress; start one, then paste the address of the page it ended on')
        }
        pending.manual(trimmed)
        return
      }
      throw new Error('kiro: paste either an API key (ksk_…) or the full address of the sign-in tab')
    }

    const attempt = this.flows.pending(provider)
    if (attempt === undefined) {
      throw new Error(`no ${provider} login attempt is in progress`)
    }
    attempt.manual(input)
  }

  cancel(provider: ProviderId): Promise<void> {
    // Claiming covers the attempt whose code already arrived: it is no longer
    // pending, but its token exchange may still be on its way to a store write.
    this.claim(provider)
    this.flows.pending(provider)?.cancel()
    this.deviceFlows.pending(provider)?.cancel()
    this.joyCodeLogins.get(provider)?.close()
    return Promise.resolve()
  }

  async logout(provider: ProviderId, account: string): Promise<void> {
    this.claim(provider)
    this.flows.pending(provider)?.cancel()
    this.deviceFlows.pending(provider)?.cancel()
    this.joyCodeLogins.get(provider)?.close()
    await deleteAccountSession(provider, account)
    this.lastError.delete(provider)
    this.onAuthChanged(provider, account)
  }

  async setDefault(provider: ProviderId, account: string): Promise<void> {
    await setDefaultAccount(provider, account)
    this.onAuthChanged(provider, account)
  }
}

export function apply(ctx: Context, config: Config): void {
  const providers = [...new Set(config.providers ?? [...PROVIDER_IDS])]
  const streamIdleTimeoutMs = config.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS
  if (!Number.isFinite(streamIdleTimeoutMs) || streamIdleTimeoutMs <= 0) {
    throw new Error(`${name}: streamIdleTimeoutMs must be a positive finite number`)
  }
  const rateLimit = resolveRateLimitWait(config.rateLimit, `${name}: rateLimit`)
  // Antigravity refuses an unrecognised client outright (inside a 200), so the
  // identity is configurable: the whole User-Agent, or just its version.
  setCommandCodeCliVersion(config.commandCodeCliVersion)
  setAgyIdentity({
    ...config.agyVersion === undefined ? {} : { version: config.agyVersion },
    ...config.agyUserAgent === undefined ? {} : { userAgent: config.agyUserAgent },
  })
  const catalog = resolveCatalog(config.models)
  // A non-empty configured catalog is an explicit override: it wins over live
  // discovery entirely (schemastery injects [] for omitted arrays, so only a
  // non-empty list counts as configured).
  const overridden = new Set<ProviderId>(
    PROVIDER_IDS.filter(provider => (config.models?.[provider]?.length ?? 0) > 0),
  )
  const flows = new OAuthFlowManager()
  const deviceFlows = new DeviceFlowManager()
  const onWarn = (message: string): void => {
    ctx.logger.warn(`dsh-subscription-hub: ${message}`)
  }
  // Optional: resolves ImageBlock references to bytes for vision-capable
  // models. Resolved per request — the attachments service may start after
  // this plugin's apply, so a one-time capture would stay undefined forever.
  const resolveAttachments = (): AttachmentStore | undefined =>
    ctx.get('attachments') as AttachmentStore | undefined

  // Registration handles are kept so an auth-state change can re-announce the
  // route (`replace` fires `llm/adapters-updated`), which makes the web model
  // picker re-query `listModels` and show/hide the provider.
  const handles = new Map<string, AdapterRegistrationHandle>()
  // The constructed adapters, for the pool route to fail over between.
  const adapters = new Map<ProviderId, AccountAwareAdapter>()
  // Per-provider account token managers; also the pool's account lists.
  const accountTokens = new Map<ProviderId, AccountTokenManager<StoredSession>>()
  // Pool state, assigned when the pool route registers below; read here so an
  // auth change immediately recovers the account's cooling members and
  // refreshes its quota snapshot.
  let poolHealth: PoolHealthRegistry | undefined
  let poolUsage: PoolUsageTracker | undefined
  let poolAdapter: PoolAdapter | undefined
  const codexVersionCache = new CodexClientVersionCache(proxiedFetch)
  const imagePool = new ImageAccountPool({ onWarn })
  // Per-model upstream pins for Cline. Pins persist; the routing observations
  // the store also holds are derived data any probe can rebuild.
  const clinePins = new ClinePinStore()
  const authChanged = (provider: ProviderId, account?: string): void => {
    // Login, logout, and credential death all pass through here; a copilot
    // auth transition also drops the adapter's captured reasoning replay
    // state (isolation is already account-scoped — this is memory hygiene).
    if (provider === 'copilot') copilotAdapter?.clearReplayState()
    if (provider === 'codex') codexVersionCache.invalidate()
    if (provider === 'codex' || provider === 'grok') imagePool.clear(provider, account)
    adapters.get(provider)?.clearAccountCatalog(account)
    poolHealth?.clear(provider, account)
    poolUsage?.invalidate(provider, account)
    poolAdapter?.invalidate()
    // Re-announce only this provider. Replacing every route on every auth
    // change makes the composer model picker refetch all catalogs and flicker.
    handles.get(provider)?.replace([provider])
  }
  // Per-model default effort overrides: start the load so the adapters'
  // synchronous `defaultEffortOf` callbacks see the persisted state as soon
  // as the model picker resolves; a load failure leaves the overrides empty.
  void loadModelDefaults()
  // Token managers double as the tools' credential source, so they are
  // captured beside the registrations for the inject block below.
  let codexTokens: AccountTokenManager<CodexSession> | undefined
  let claudeTokens: AccountTokenManager<ClaudeSession> | undefined
  let grokTokens: AccountTokenManager<GrokSession> | undefined
  // Usage lookups resolve the session through the refresh-aware path, so an
  // expired access token renews instead of failing the lookup.
  const usageFetchers: UsageFetchers = {}
  // The composer Speed toggle's state: per-session, in-memory (a restart
  // restores standard routing), gated per request on the model's discovered
  // fast-tier support so a stale choice cannot leak onto a plain model.
  const speedBySession = new Map<string, SpeedTier>()
  let codexAdapter: CodexAdapter | undefined
  // Dropped on every copilot auth transition so replay state (captured
  // reasoning) never survives an account switch in memory.
  let copilotAdapter: CopilotAdapter | undefined

  function registerTrackedAdapter(provider: ProviderId, adapter: AccountAwareAdapter): void {
    const originalStream = adapter.stream.bind(adapter)
    adapter.stream = async function* (options: GenerateOptions) {
      for await (const chunk of originalStream(options)) {
        if (chunk.type === 'usage' && chunk.usage) {
          recordStreamTokenUsage(provider, options.model, chunk.usage)
        }
        yield chunk
      }
    }
    adapters.set(provider, adapter)
    handles.set(provider, ctx.llm.registerAdapter([provider], adapter))
  }

  for (const provider of providers) {
    switch (provider) {
      case 'codex': {
        const tokens = new AccountTokenManager<CodexSession>({
          provider: 'codex',
          displayName: 'ChatGPT (Codex)',
          makeOptions: () => ({
            preemptMs: CODEX_PREEMPT_MS,
            refresh: refreshCodex,
            isPermanent: isCodexPermanentRefreshError,
          }),
          onAccountRemoved: account => { authChanged('codex', account) },
        })
        codexTokens = tokens
        accountTokens.set('codex', tokens as AccountTokenManager<StoredSession>)
        usageFetchers.codex = async (account, signal) => {
          const session = await tokens.session(account)
          const usage = await fetchCodexUsage(session, proxiedFetch, signal)
          try {
            const resetCredits = await fetchCodexResetCredits(session, proxiedFetch, signal)
            return { ...usage, resetCredits }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            return { ...usage, resetCreditsError: message }
          }
        }
        let adapter!: CodexAdapter
        adapter = new CodexAdapter({
          models: catalog.codex,
          streamIdleTimeoutMs,
          rateLimit,
          tokens,
          discovery: !overridden.has('codex'),
          onWarn,
          resolveAttachments,
          resolveClientVersion: () => codexVersionCache.resolve(),
          // Durable catalog: capability metadata (reasoning efforts) survives
          // restarts, so a resumed session's selected effort keeps resolving.
          catalogStore: catalogStore('codex'),
          defaultEffortOf: (model: string) => defaultEffortOf('codex', model),
          pool: () => poolAdapter,
          speedFor: (sessionId: string | undefined, model: string): boolean | Promise<boolean> =>
            sessionId !== undefined
            && speedBySession.get(sessionId) === 'fast'
            && adapter.supportsFastTier(model),
        })
        codexAdapter = adapter
        registerTrackedAdapter('codex', adapter)
        break
      }
      case 'claude': {
        const tokens = new AccountTokenManager<ClaudeSession>({
          provider: 'claude',
          displayName: 'Claude (Subscription)',
          makeOptions: () => ({
            preemptMs: CLAUDE_PREEMPT_MS,
            // Only keychain-imported accounts sync with Claude Code's own
            // credential store; OAuth accounts refresh standalone so several
            // accounts never fight over the Keychain entry.
            refresh: session =>
              session.keychainBound === true ? refreshClaudeSynced(session, refreshClaude) : refreshClaude(session),
            isPermanent: isClaudePermanentRefreshError,
          }),
          onAccountRemoved: account => { authChanged('claude', account) },
        })
        claudeTokens = tokens
        accountTokens.set('claude', tokens as AccountTokenManager<StoredSession>)
        usageFetchers.claude = async (account, signal) =>
          fetchClaudeUsage(await tokens.session(account), proxiedFetch, signal)
        const adapter = new ClaudeAdapter({
          models: catalog.claude,
          streamIdleTimeoutMs,
          rateLimit,
          tokens,
          discovery: !overridden.has('claude'),
          onWarn,
          resolveAttachments,
          catalogStore: catalogStore('claude'),
          defaultEffortOf: (model: string) => defaultEffortOf('claude', model),
          pool: () => poolAdapter,
        })
        registerTrackedAdapter('claude', adapter)
        break
      }
      case 'grok': {
        const tokens = new AccountTokenManager<GrokSession>({
          provider: 'grok',
          displayName: 'Grok (Subscription)',
          makeOptions: () => ({
            preemptMs: GROK_PREEMPT_MS,
            refresh: refreshGrok,
            isPermanent: isGrokPermanentRefreshError,
          }),
          onAccountRemoved: account => { authChanged('grok', account) },
        })
        grokTokens = tokens
        accountTokens.set('grok', tokens as AccountTokenManager<StoredSession>)
        usageFetchers.grok = async (account, signal) =>
          fetchGrokUsage(await tokens.session(account), proxiedFetch, signal)
        const adapter = new GrokAdapter({
          models: catalog.grok,
          streamIdleTimeoutMs,
          rateLimit,
          tokens,
          discovery: !overridden.has('grok'),
          onWarn,
          resolveAttachments,
          // Durable catalog: capability metadata (reasoning efforts) survives
          // restarts, so a resumed session's selected effort keeps resolving.
          catalogStore: catalogStore('grok'),
          defaultEffortOf: (model: string) => defaultEffortOf('grok', model),
          pool: () => poolAdapter,
        })
        registerTrackedAdapter('grok', adapter)
        break
      }
      case 'copilot': {
        const tokens = new AccountTokenManager<CopilotSession>({
          provider: 'copilot',
          displayName: 'GitHub Copilot',
          makeOptions: () => ({
            preemptMs: COPILOT_PREEMPT_MS,
            refresh: refreshCopilot,
            isPermanent: isCopilotPermanentRefreshError,
          }),
          onAccountRemoved: account => { authChanged('copilot', account) },
        })
        accountTokens.set('copilot', tokens as AccountTokenManager<StoredSession>)
        copilotAdapter = new CopilotAdapter({
          models: catalog.copilot,
          streamIdleTimeoutMs,
          rateLimit,
          tokens,
          discovery: !overridden.has('copilot'),
          onWarn,
          resolveAttachments,
          // Durable catalog: capability metadata (per-model vision support,
          // context windows) survives restarts and network failures.
          catalogStore: catalogStore('copilot'),
          defaultEffortOf: (model: string) => defaultEffortOf('copilot', model),
          pool: () => poolAdapter,
        })
        registerTrackedAdapter('copilot', copilotAdapter)
        break
      }
      case 'agy': {
        const tokens = new AccountTokenManager<AgySession>({
          provider: 'agy',
          displayName: 'Antigravity',
          makeOptions: () => ({
            preemptMs: AGY_PREEMPT_MS,
            refresh: refreshAgy,
            isPermanent: isAgyPermanentRefreshError,
          }),
          onAccountRemoved: account => { authChanged('agy', account) },
        })
        accountTokens.set('agy', tokens as AccountTokenManager<StoredSession>)
        usageFetchers.agy = async (account, signal) =>
          fetchAgyUsage(await tokens.session(account), proxiedFetch, signal)
        const adapter = new AgyAdapter({
          models: catalog.agy,
          streamIdleTimeoutMs,
          rateLimit,
          tokens,
          discovery: !overridden.has('agy'),
          onWarn,
          resolveAttachments,
          catalogStore: catalogStore('agy'),
          // The Settings page's per-model thinking level. Antigravity's levels come
          // from the pinned family table rather than a live disclosure, so without
          // this the picker could only ever open on the table's own `medium` hint.
          defaultEffortOf: (model: string) => defaultEffortOf('agy', model),
          pool: () => poolAdapter,
        })
        registerTrackedAdapter('agy', adapter)
        break
      }
      case 'commandcode': {
        const tokens = new AccountTokenManager<CommandCodeSession>({
          provider: 'commandcode',
          displayName: 'Command Code',
          makeOptions: () => ({
            preemptMs: COMMANDCODE_PREEMPT_MS,
            refresh: refreshCommandCode,
            isPermanent: isCommandCodePermanentRefreshError,
          }),
          onAccountRemoved: account => { authChanged('commandcode', account) },
        })
        accountTokens.set('commandcode', tokens as AccountTokenManager<StoredSession>)
        usageFetchers.commandcode = async (account, signal) =>
          fetchCommandCodeUsage(await tokens.session(account), proxiedFetch, signal)
        const adapter = new CommandCodeAdapter({
          models: catalog.commandcode,
          streamIdleTimeoutMs,
          rateLimit,
          tokens,
          discovery: !overridden.has('commandcode'),
          onWarn,
          resolveAttachments,
          pool: () => poolAdapter,
        })
        registerTrackedAdapter('commandcode', adapter)
        break
      }
      case 'cline': {
        // Cline is API-key only: a static `sk_…` credential with no OAuth grant
        // and no refresh contract, so the login path is a paste.
        const tokens = new AccountTokenManager<ClineSession>({
          provider: 'cline',
          displayName: 'Cline',
          makeOptions: () => ({
            preemptMs: CLINE_PREEMPT_MS,
            refresh: refreshCline,
            isPermanent: isClinePermanentRefreshError,
          }),
          onAccountRemoved: account => { authChanged('cline', account) },
        })
        accountTokens.set('cline', tokens as unknown as AccountTokenManager<StoredSession>)
        usageFetchers.cline = async (account, signal) => {
          const session = await tokens.session(account)
          return fetchClineUsage(session.accessToken, session.baseUrl ?? CLINE_BASE_URL, signal)
        }
        const adapter = new ClineAdapter({
          models: catalog.cline,
          streamIdleTimeoutMs,
          rateLimit,
          tokens,
          pins: clinePins,
          discovery: !overridden.has('cline'),
          onWarn,
          resolveAttachments,
          defaultEffortOf: (model: string) => defaultEffortOf('cline', model),
          pool: () => poolAdapter,
        })
        registerTrackedAdapter('cline', adapter)
        break
      }
      case 'mistral': {
        // Mistral is API-key only: pi.mistral.ai takes a bearer key with no
        // OAuth grant and no refresh contract, so the login path is a paste.
        const tokens = new AccountTokenManager<MistralSession>({
          provider: 'mistral',
          displayName: 'Mistral',
          makeOptions: () => ({ preemptMs: 0, refresh: refreshMistral, isPermanent: isMistralPermanentRefreshError }),
          onAccountRemoved: account => { authChanged('mistral', account) },
        })
        accountTokens.set('mistral', tokens as unknown as AccountTokenManager<StoredSession>)
        usageFetchers.mistral = async (account, signal) => {
          const session = await tokens.session(account)
          return fetchMistralUsage(proxiedFetch, session, signal)
        }
        const adapter = new MistralAdapter({
          models: catalog.mistral,
          vibeAttribution: config.mistralVibeAttribution !== false,
          streamIdleTimeoutMs,
          rateLimit,
          tokens,
          discovery: !overridden.has('mistral'),
          onWarn,
          resolveAttachments,
          pool: () => poolAdapter,
        })
        registerTrackedAdapter('mistral', adapter)
        break
      }      case 'codebuddy': {
        const tokens = new AccountTokenManager<CodeBuddySession>({
          provider: 'codebuddy',
          displayName: 'CodeBuddy',
          makeOptions: () => ({
            preemptMs: CODEBUDDY_PREEMPT_MS,
            refresh: refreshCodeBuddy,
            isPermanent: isCodeBuddyPermanentRefreshError,
          }),
          onAccountRemoved: account => { authChanged('codebuddy', account) },
        })
        accountTokens.set('codebuddy', tokens as AccountTokenManager<StoredSession>)
        usageFetchers.codebuddy = async (account, signal) =>
          fetchCodeBuddyUsage(await tokens.session(account), proxiedFetch, signal)
        const adapter = new CodeBuddyAdapter({
          models: catalog.codebuddy,
          streamIdleTimeoutMs,
          rateLimit,
          tokens,
          discovery: !overridden.has('codebuddy'),
          onWarn,
          resolveAttachments,
          defaultEffortOf: (model: string) => defaultEffortOf('codebuddy', model),
          pool: () => poolAdapter,
        })
        registerTrackedAdapter('codebuddy', adapter)
        break
      }
      case 'qoder': {
        // One route, two deployments: the region belongs to the CREDENTIAL, not
        // the adapter, because a PAT minted on qoder.com is refused by the China
        // gateway and vice versa. So `region` is a resolver read off the session,
        // and the adapter holds a separate token/catalog/usage service per region
        // so the two can never cross-contaminate.
        const tokens = new AccountTokenManager<QoderSession>({
          provider: 'qoder',
          displayName: 'Qoder',
          makeOptions: () => ({
            preemptMs: QODER_PREEMPT_MS,
            // The PAT is the durable secret, so a refresh re-derives a job token
            // from it. The adapter also re-derives per request through its own
            // cache, which makes this level redundant rather than load-bearing —
            // a stale stored job token cannot break a chat.
            refresh: async (session: QoderSession): Promise<QoderSession> => {
              const probe = await probeQoderPat(session.refreshToken, session.region)
              return {
                ...session,
                accessToken: probe.jobToken,
                expiresAt: probe.expiresAt,
                ...probe.userId === undefined ? {} : { userId: probe.userId },
                ...probe.name === undefined ? {} : { account: probe.name },
              }
            },
            isPermanent: isQoderPermanentRefreshError,
          }),
          onAccountRemoved: account => { authChanged('qoder', account) },
        })
        accountTokens.set('qoder', tokens as AccountTokenManager<StoredSession>)
        const adapter = new QoderAdapter({
          models: catalog.qoder,
          streamIdleTimeoutMs,
          rateLimit,
          region: async (account?: string) => (await tokens.session(account)).region,
          personalToken: async (account?: string) => (await tokens.session(account)).refreshToken,
          discovery: !overridden.has('qoder'),
          onWarn,
          resolveAttachments,
        })
        usageFetchers.qoder = async (account, signal, force) => adapter.readUsage(signal, account, force)
        registerTrackedAdapter('qoder', adapter)
        break
      }
      case 'trae': {
        // Trae is a multi-channel provider: credentials come from the local
        // Trae installs (TRAE SOLO CN and the Trae CN IDE) rather than an OAuth
        // flow, and the two channels expose different model rosters on the same
        // gateway. The adapter is channel-aware; `refreshTrae` is a no-op
        // because a desktop credential is re-read from disk on demand.
        const tokens = new AccountTokenManager<TraeSession>({
          provider: 'trae',
          displayName: 'Trae',
          makeOptions: () => ({
            preemptMs: TRAE_PREEMPT_MS,
            refresh: refreshTrae,
            isPermanent: isTraePermanentRefreshError,
          }),
          onAccountRemoved: account => { authChanged('trae', account) },
        })
        accountTokens.set('trae', tokens as unknown as AccountTokenManager<StoredSession>)
        usageFetchers.trae = async (account, signal) => {
          const session = await tokens.session(account) as TraeSession
          // The edition picks the region's PAY base. Omitting it would send an
          // international account's usage read to the CN dashboard, which cannot
          // answer for it.
          return fetchTraeUsage(session.accessToken, session.userId ?? '', signal, proxiedFetch, session.edition)
        }
        const adapter = new TraeAdapter({
          models: catalog.trae,
          streamIdleTimeoutMs,
          rateLimit,
          tokens,
          channel: 'solo',
          discovery: !overridden.has('trae'),
          onWarn,
          resolveAttachments,
          defaultEffortOf: (model: string) => defaultEffortOf('trae', model),
          pool: () => poolAdapter,
        })
        registerTrackedAdapter('trae', adapter)
        break
      }
      case 'joycode': {
        // JoyCode is IDE-first: the credential is a ptKey read from (or pasted
        // out of) the JoyCode IDE, and there is no OAuth grant to exchange. A
        // "refresh" therefore re-validates the key against `userInfo` on the
        // reference's hourly cadence, which also picks up a rotated key.
        const tokens = new AccountTokenManager<JoyCodeSession>({
          provider: 'joycode',
          displayName: 'JoyCode',
          makeOptions: () => ({
            preemptMs: 0,
            refresh: session => refreshJoyCodeSession(session, proxiedFetch),
            isPermanent: isJoyCodePermanentRefreshError,
          }),
          onAccountRemoved: account => { authChanged('joycode', account) },
        })
        accountTokens.set('joycode', tokens as unknown as AccountTokenManager<StoredSession>)
        // No usage fetcher: the JoyCode API publishes no balance or quota for
        // this route (the reference tracks spend locally instead), and this
        // plugin shows nothing rather than deriving a number nobody disclosed.
        const adapter = new JoyCodeAdapter({
          models: catalog.joycode,
          streamIdleTimeoutMs,
          rateLimit,
          tokens,
          discovery: !overridden.has('joycode'),
          onWarn,
          resolveAttachments,
          defaultEffortOf: (model: string) => defaultEffortOf('joycode', model),
          pool: () => poolAdapter,
        })
        registerTrackedAdapter('joycode', adapter)
        break
      }
      case 'zed': {
        const tokens = new AccountTokenManager<ZedSession>({
          provider: 'zed',
          displayName: 'Zed Pro',
          makeOptions: () => ({
            preemptMs: ZED_PREEMPT_MS,
            refresh: refreshZed,
            isPermanent: isZedPermanentRefreshError,
          }),
          onAccountRemoved: account => { authChanged('zed', account) },
        })
        accountTokens.set('zed', tokens as AccountTokenManager<StoredSession>)
        usageFetchers.zed = async (account, signal) =>
          fetchZedUsage(await tokens.session(account), proxiedFetch, signal)
        const adapter = new ZedAdapter({
          models: catalog.zed,
          streamIdleTimeoutMs,
          rateLimit,
          tokens,
          discovery: !overridden.has('zed'),
          onWarn,
          resolveAttachments,
          defaultEffortOf: (model: string) => defaultEffortOf('zed', model),
          pool: () => poolAdapter,
        })
        registerTrackedAdapter('zed', adapter)
        break
      }
      case 'kiro': {
        // Kiro is API-key only so far (see providers/kiro/index.ts for what the
        // browser sign-ins would still need). The key is static: no refresh
        // grant exists for one, so a "refresh" is the identity.
        const tokens = new AccountTokenManager<KiroSession>({
          provider: 'kiro',
          displayName: 'Kiro',
          makeOptions: () => ({
            preemptMs: 0,
            refresh: refreshKiro,
            isPermanent: isKiroPermanentRefreshError,
          }),
          onAccountRemoved: account => { authChanged('kiro', account) },
        })
        accountTokens.set('kiro', tokens as unknown as AccountTokenManager<StoredSession>)
        // Kiro DOES publish a quota: Get-Usage-Limits, in credits.
        usageFetchers.kiro = async (account, signal) => {
          const session = await tokens.session(account)
          return fetchKiroUsage(proxiedFetch, {
            region: session.region ?? 'us-east-1',
            token: session.accessToken,
            ...session.method === undefined ? {} : { method: session.method },
            ...session.profileArn === undefined ? {} : { profileArn: session.profileArn },
          }, signal)
        }
        const adapter = new KiroAdapter({
          models: catalog.kiro,
          streamIdleTimeoutMs,
          rateLimit,
          tokens,
          // Always discover: `models.kiro` rows are MERGED with Kiro's own
          // listing (a hand-added family must not cost the listed models), so
          // switching discovery off here would undo that.
          discovery: true,
          onWarn,
          resolveAttachments,
          pool: () => poolAdapter,
        })
        registerTrackedAdapter('kiro', adapter)
        break
      }
    }
  }

  for (const [provider, adapter] of adapters) {
    const original = adapter.listModels.bind(adapter)
    adapter.listModels = async (id: string) => filterVisible(provider, await original(id))
  }

  // Record which routes actually registered.
  //
  // This exists because a route can be present in the AUTH STORE — so the card
  // honestly says "connected" — while its adapter never reached `adapters`: the
  // credential and the adapter are registered by different code, and the failure
  // is invisible from every other surface. `visibility` answers an empty list,
  // the picker shows nothing, and nothing raises an error. Diagnosis then needs
  // the one fact no other file exposes, so it is written down. Best-effort: a
  // failure to write it must never take the plugin down.
  void writeRegisteredProviders([...adapters.keys()], providers).catch(() => undefined)

  // Same-subscription account pools: a catalog model with ≥2 accounts of
  // that provider is served through the pool (same id, same picker group).
  // Configured tiers are extra picker rows. Built whenever enabled; a
  // provider with fewer than two accounts simply has nothing to pool.
  const poolConfig = config.pool
  const autoAccounts = poolConfig?.autoAccounts ?? poolConfig?.autoFamilies ?? true
  // Global multi-account call mode (依次 / 均衡), settable from Settings →
  // Subscriptions. The file value wins over the YAML `pool.strategy`, if any.
  const poolMode = createPoolModeController(poolConfig?.strategy, (mode) => poolAdapter?.setStrategy(mode))
  // The adapter starts on the YAML value (or 均衡); bootstrap() re-tunes it to
  // any saved file value once the async load lands.
  const poolStrategy = poolConfig?.strategy ?? 'quota_aware'
  poolMode.bootstrap()
  if (poolConfig?.enabled !== false && adapters.size >= 1) {
    // Every poll gets a hard timeout: a cold usage cache AWAITS the first
    // fetch during member selection, and a hanging usage endpoint must
    // degrade the strategy (zero urgency), not stall the user's request.
    // Copilot has no usage endpoint, so its accounts resolve no fetcher and
    // score zero urgency — the natural last resort. Every other provider delegates
    // to its registered usage fetcher.
    const fetcherFor = (provider: ProviderId, account: string): ((force?: boolean) => Promise<ProviderUsage>) | undefined => {
      const fetcher = usageFetchers[provider]
      if (fetcher === undefined) return undefined
      // `force` travels all the way down: the tracker's own cache is only the
      // first snapshot in front of the endpoint, and a route that keeps one of
      // its own (Qoder) has to see the flag too.
      return (force?: boolean) => fetcher(account, AbortSignal.timeout(POOL_USAGE_TIMEOUT_MS), force)
    }
    poolHealth = new PoolHealthRegistry()
    poolUsage = new PoolUsageTracker(fetcherFor)
    const families = async (): Promise<Map<string, PoolDefinition>> => {
      const pools = new Map<string, PoolDefinition>()
      if (autoAccounts) {
        // Discover each account's catalog separately: a model only pools the
        // accounts that actually list it (Plus is not asked to serve Pro-only
        // models). A hang or discovery failure sits that account out.
        const sources: Parameters<typeof buildAccountPools>[0] = {}
        await Promise.all([...adapters].map(async ([provider, adapter]) => {
          try {
            const accounts = (await accountTokens.get(provider)?.list() ?? []).map(entry => entry.key)
            if (accounts.length < 2) return
            const catalogs = (await Promise.all(accounts.map(async account => {
              const models = await withTimeout(
                signal => adapter.listOwnModels(provider, account, signal),
                POOL_USAGE_TIMEOUT_MS,
              )
              return models === undefined ? undefined : { account, models }
            }))).filter(entry => entry !== undefined)
            if (catalogs.length >= 2) sources[provider] = { catalogs }
          } catch {
            // Discovery failures are already reported by the owning adapter.
          }
        }))
        for (const [key, definition] of buildAccountPools(sources)) pools.set(key, definition)
      }
      for (const [id, members] of Object.entries(poolConfig?.families ?? {})) {
        if (members.length === 0) continue
        const owner = members[0].provider
        const kept = members.filter(member => member.provider === owner)
        if (kept.length < members.length) {
          onWarn(`pool "${id}": cross-provider members are ignored; only ${owner} accounts are pooled`)
        }
        pools.set(poolKey(owner, id), { members: kept })
      }
      return pools
    }
    poolAdapter = new PoolAdapter({
      adapters: Object.fromEntries(adapters),
      health: poolHealth,
      usage: poolUsage,
      strategy: poolStrategy,
      switchMargin: poolConfig?.switchMargin ?? 2,
      defaultAccount: provider => accountTokens.get(provider)?.defaultAccount() ?? Promise.resolve(undefined),
      families,
      tiers: poolConfig?.tiers ?? {},
      onWarn,
    })
  }

  const speed: SpeedController = {
    async speed(sessionId) {
      return {
        tier: speedBySession.get(sessionId) ?? 'standard',
        fastModels: await codexAdapter?.fastCapableModels() ?? [],
      }
    },
    async setSpeed(sessionId, tier) {
      if (tier === 'standard') speedBySession.delete(sessionId)
      else speedBySession.set(sessionId, tier)
    },
  }
  // Per-model default effort overrides (the Settings page's model pickers).
  // The catalog re-reads the live model info per model — same source as the
  // session model picker, so the offered effort levels match the picker
  // exactly, and the configured default merges in through the adapters.
  const modelDefaults: ModelDefaultsController = {
    async catalog(): Promise<ModelDefaultsCatalog[]> {
      const visible = new Set((await ctx.llm.listProviders()).map(provider => provider.id))
      const catalog: ModelDefaultsCatalog[] = []
      for (const provider of PROVIDER_IDS) {
        if (!visible.has(provider)) continue
        let models: readonly { id: string; name: string }[] = []
        try {
          models = await ctx.llm.listModels(provider)
        } catch {
          continue // provider unregistered or catalog unavailable; leave it out
        }
        // Configured tier rows resolve through the pool, which intersects its
        // members' own capabilities and never consults defaultEffortOf for the
        // tier id — an override on one would save cleanly and do nothing. Leave
        // them out rather than offer a control that cannot take effect.
        let tierIds: ReadonlySet<string> = new Set()
        try {
          const tiers = await poolAdapter?.modelsForProvider(provider)
          if (tiers !== undefined) tierIds = new Set(tiers.map(tier => tier.id))
        } catch {
          // A pool that cannot enumerate leaves every row listed; the worst
          // case is the pre-existing behaviour, not a missing card.
        }
        const views: ModelDefaultView[] = []
        for (const model of models) {
          if (tierIds.has(model.id)) continue
          let info: LlmResolvedModelInfo | undefined
          try {
            info = await ctx.llm.resolveModelInfo(provider, model.id)
          } catch {
            continue // one broken entry must not hide the rest
          }
          if (info === undefined) continue
          // `defaultEffortOf` rather than a bare index: model ids are catalog
          // data, and an id like `toString` would otherwise inherit a function.
          const override = defaultEffortOf(provider, model.id)
          views.push({
            id: model.id,
            name: model.name,
            efforts: info.reasoning?.efforts.map(effort => ({ id: effort.id, name: effort.name })) ?? [],
            ...override === undefined ? {} : { configured: override },
          })
        }
        catalog.push({ provider, models: views })
      }
      return catalog
    },
    async set(provider, model, effort) {
      // Garbage in, garbage out: accept only levels the model's own catalog
      // actually advertises (clearing with `undefined` always passes). A value
      // from elsewhere — a hand-edited store file — would otherwise ride on
      // every request and 400. An unknown effort fails the save instead of
      // silently saving something unusable.
      if (effort !== undefined) {
        let info: LlmResolvedModelInfo | undefined
        try {
          info = await ctx.llm.resolveModelInfo(provider, model)
        } catch {
          // Fall through when the catalog is unavailable: rejecting the save
          // here would make every write fail during an outage.
        }
        const offered = info?.reasoning?.efforts ?? []
        if (offered.length > 0 && !offered.some(entry => entry.id === effort)) {
          throw new BadRequest(`model ${model} does not advertise a "${effort}" reasoning effort`)
        }
      }
      await setDefaultEffort(provider, model, effort)
      // Re-announce the route so the model picker re-queries `listModels` and
      // reflects the new default immediately (same path as auth changes).
      handles.get(provider)?.replace([provider])
    },
  }
  const resetRedemption = new ResetRedemption(
    async (account, signal) => {
      if (!usageFetchers.codex) throw new BadRequest('Codex unavailable')
      return usageFetchers.codex(account, signal)
    },
    async (account, creditId, requestId, signal) => {
      if (!codexTokens) throw new BadRequest('Codex unavailable')
      await consumeCodexResetCredit(await codexTokens.session(account), creditId, requestId, proxiedFetch, signal)
    },
    account => poolUsage?.invalidate('codex', account),
  )
  const authController = new SubscriptionsAuthController(
    flows, deviceFlows, authChanged, resolveAttachments, usageFetchers, undefined, poolUsage, resetRedemption,
  )
  // One store per plugin instance, so the in-memory half (fetched marks, and the
  // labs models.dev has no mark for at all) is shared by every call and the
  // disk cache has a single writer.
  const labBadges = createLabBadgeStore()
  registerAuthRpc(ctx, authController, speed, {
    get: () => proxyGetConfig(),
    set: input => proxySetConfig(input),
    test: payload => proxyTestConnection(payload.url, payload.proxy, payload.providers),
  }, modelDefaults, {
    async checkin(provider, account) {
      const result = await (async (): Promise<{ ok: boolean; message: string }> => {
        if (provider === 'codebuddy') {
          const tokens = accountTokens.get('codebuddy')
          if (tokens === undefined) return { ok: false, message: 'CodeBuddy is not registered' }
          const res = await checkinCodeBuddy(await tokens.session(account) as CodeBuddySession)
          if (res.ok) await recordManualCheckin(res.message).catch(() => undefined)
          return res
        }
        if (provider === 'trae') {
          const tokens = accountTokens.get('trae')
          if (tokens === undefined) return { ok: false, message: 'Trae is not registered' }
          const session = await tokens.session(account) as TraeSession
          const res = await claimTraeCheckin(session.accessToken, session.userId ?? '')
          if (res.ok) await recordTraeCheckin(res.message).catch(() => undefined)
          return { ok: res.ok, message: res.message }
        }
        if (provider === 'qoder') {
          const tokens = accountTokens.get('qoder') as AccountTokenManager<QoderSession> | undefined
          if (tokens === undefined) return { ok: false, message: 'Qoder is not registered' }
          const session = await tokens.session(account)
          const outcome = await claimQoderCheckin(session.refreshToken, session.region)
          // The ledger is only advanced on a real claim, so a manual attempt that
          // finds the day already claimed does not rewrite the recorded message.
          // Written through the SAME helper the scheduler uses, so a manual claim
          // leaves the ledger exactly as an automatic one would: same day key,
          // same next window.
          if (outcome.status === 'claimed') {
            await recordQoderCheckin(outcome.message).catch(() => undefined)
          }
          // `none` is not a failure: the account has no campaign today, so the
          // card reports a neutral note instead of a red "check-in failed".
          return {
            ok: outcome.ok,
            message: outcome.message,
            ...outcome.status === 'none' ? { status: 'none' as const } : {},
          }
        }
        return { ok: false, message: 'Check-in is only available for CodeBuddy, Trae and Qoder' }
      })()
      if (result.ok) {
        // A claim MINTS credits without touching a credential, and every cache in
        // front of the usage endpoint still holds the pre-claim balance: the
        // route's own reader snapshot (Qoder's 60s one) and the pool's usage
        // cache. Nothing else drops them on this path, so the card went on showing
        // the old number after a check-in that had already succeeded.
        await adapters.get(provider)?.clearUsageCache?.(account)
        poolUsage?.invalidate(provider, account)
      }
      return result
    },
    async checkinStatus(provider) {
      if (provider === 'trae') return getTraeCheckinStatusView()
      if (provider === 'qoder') return getQoderCheckinStatusView()
      return getCodeBuddyCheckinStatus()
    },
    async visibility(provider) {
      const adapter = adapters.get(provider)
      if (adapter === undefined) return { models: [] }
      const models = await adapter.listOwnModels(provider)
      const modelIds = models.map(m => m.id)
      // Kiro's catalogue IS the product: a model the account pays for must not
      // start hidden, or the card reads as broken. Every other route keeps the
      // default (new models hidden until the user opts in).
      const { hidden, unread } = await syncDiscoveredModels(provider, modelIds, { revealNew: provider === 'kiro' })
      const rows = models.map(model => {
        // The vendor is resolved here rather than in the browser, so the client
        // bundle carries no vendor table. The NAME is consulted too, because some
        // routes name their vendor only there: Qoder's ids are opaque pool aliases
        // (`dmodel`, `gmodel`) while its names read `DeepSeek-V4-Pro`, `GLM-5.3`, so
        // resolving the id alone left every Qoder row with no icon. Absent when
        // unknown, never guessed.
        const vendor = modelVendorFor(model.id, model.name)
        const modalities = model.inputModalities
        return {
          id: model.id,
          name: model.name,
          visible: !hidden.has(model.id),
          unread: unread.has(model.id),
          ...vendor === undefined ? {} : { vendor: { ...vendor } },
          ...modalities === undefined ? {} : { inputModalities: [...modalities] },
          // The cost label reaches the SETTINGS list only. It cannot ride the model
          // name, because that name is what the composer's model picker renders and a
          // suffix on every row there was reported as noise.
          ...model.rateLabel === undefined ? {} : { rate: model.rateLabel },
        }
      })
      // An empty roster is reported as an un-fetched one. The adapter's own
      // reason wins when it has one (Trae, Cline and Qoder record which read
      // failed); otherwise the absence itself is the fact worth stating, because
      // an empty list renders identically to "this route has no models".
      if (rows.length > 0) return { models: rows }
      const reason = (adapter as { notFetchedReason?: (id: string) => ModelListNotFetched | undefined })
        .notFetchedReason?.(provider)
      return {
        models: rows,
        notFetched: reason ?? {
          what: 'No model roster was fetched',
          detail: 'the route returned no models and reported no error; check the plugin log for this provider\'s discovery',
        },
      }
    },
    async markModelsRead(provider) {
      if (provider !== undefined) {
        await markProviderModelsRead(provider)
      }
      return { ok: true }
    },
    async labBadges(labs) {
      // Resolved host-side so the browser makes no third-party request: the
      // store fetches a lab's mark from models.dev once and then serves it from
      // its cache. A lab models.dev has no logo for is simply not in the answer,
      // and the row draws nothing — never a substitute.
      return { badges: await labBadges.badgesFor(labs) }
    },
    async clinePins() {
      const pinned = await clinePins.allPins()
      const known = new Set<string>(Object.keys(pinned))
      for (const meta of clinePins.allMeta()) known.add(meta.id)
      const adapter = adapters.get('cline') as ClineAdapter | undefined
      if (adapter !== undefined) {
        try {
          const models = await adapter.listOwnModels('cline')
          for (const m of models) known.add(m.id)
        } catch { /* the pin rows below still answer for the ids already recorded */ }
      }
      // Only ids this machine actually discovered, or that carry a recorded pin
      // or verdict, are listed. The pinned static catalog used to be added here,
      // which put rows for models the account may not even be able to call in
      // front of the user as if they were part of its roster.
      return [...known].map((model) => {
        const meta = clinePins.metaOf(model)
        const pin = pinned[model]
        return {
          model,
          channels: meta.upstreams ?? [],
          upstreams: pin?.upstreams ?? [],
          exclude: pin?.exclude ?? [],
          pinMode: pin?.pinMode ?? 'strict',
          sort: pin?.sort ?? '',
          ...meta.pipeline === undefined ? {} : { pipeline: meta.pipeline },
          verdicts: meta.upstreamStatus ?? {},
        }
      })
    },
    async setClinePin(model, pin) {
      await clinePins.setPin(model, {
        upstreams: pin.upstreams,
        exclude: pin.exclude,
        pinMode: pin.pinMode,
        sort: pin.sort === 'cost' || pin.sort === 'ttft' || pin.sort === 'tps' ? pin.sort : '',
      })
    },
    async probeClineChannels(model) {
      // Discover the available upstream channels for one model.
      // 1. Send a lightweight probe request to discover routing facts (pipeline type,
      //    final serving provider, and fallbacks list).
      // 2. Harvest all available providers using an impossible-pin probe with the
      //    matching pipeline spelling.
      const sessions = accountTokens.get('cline')
      if (sessions === undefined) return { channels: [] }
      const accounts = await sessions.list()
      if (accounts.length === 0) return { channels: [] }
      const session = await sessions.session(accounts[0]!.key) as ClineSession
      const base = (session.baseUrl ?? CLINE_BASE_URL).replace(/\/+$/, '')
      const headers = {
        authorization: `Bearer ${session.accessToken}`,
        'content-type': 'application/json',
        accept: 'application/json',
      }
      let pipeline = clinePins.metaOf(model).pipeline ?? null
      let finalProvider: string | null = null
      let fallbacks: string[] = []
      try {
        const pingResponse = await proxiedFetch(`${base}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: 'Reply with OK' }],
            max_tokens: 256,
          }),
          signal: AbortSignal.timeout(30_000),
        })
        const pingJson = await pingResponse.json().catch(() => null)
        if (pingJson !== null) {
          const r = parseRouting(pingJson)
          if (r.pipeline !== null) pipeline = r.pipeline
          if (r.finalProvider !== null) finalProvider = r.finalProvider
          if (r.fallbacks.length > 0) fallbacks = r.fallbacks
          // The provider that actually served this request is proof it exists.
          // Some models are served only by a private upstream the gateway
          // rejects an impossible `only` filter for (`openai-compatible-private`,
          // the Xiaomi/InferenceNet direct pipelines), so the real response is
          // the only place those channels are named at all.
          clinePins.learnRouting(model, r)
        }
      } catch { /* ping failed or timed out; fall back to harvest */ }

      let harvest: string[] | null = null
      try {
        const harvestBody = {
          model,
          messages: [{ role: 'user', content: 'hi' }],
          max_tokens: 16,
          stream: false,
          ...(pipeline === 'planner' || pipeline === null
            ? { providerOptions: { gateway: { only: ['__probe__'] } } }
            : { provider: { only: ['__probe__'] } }),
        }
        const harvestResponse = await proxiedFetch(`${base}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify(harvestBody),
          signal: AbortSignal.timeout(30_000),
        })
        const text = await harvestResponse.text().catch(() => '')
        harvest = extractAvailableProviders(text, pipeline)
      } catch { /* harvest failed */ }

      const observed = clinePins.metaOf(model)
      const channels = mergeUpstreams(
        harvest ?? undefined,
        fallbacks.length > 0 ? fallbacks : undefined,
        finalProvider !== null ? [finalProvider] : undefined,
        observed.upstreams,
      )
      if (channels.length > 0) {
        clinePins.learn(model, {
          upstreams: channels,
          ...pipeline === null ? {} : { pipeline },
        })
      }
      return { channels, ...pipeline === null ? {} : { pipeline } }
    },
    async validateClineChannels(model) {
      const sessions = accountTokens.get('cline')
      if (sessions === undefined) return { verdicts: {} }
      const accounts = await sessions.list()
      if (accounts.length === 0) return { verdicts: {} }
      const session = await sessions.session(accounts[0]!.key) as ClineSession
      const base = (session.baseUrl ?? CLINE_BASE_URL).replace(/\/+$/, '')
      let meta = clinePins.metaOf(model)
      // If no channels are known yet, run a zero-cost probe first to populate the list
      if (!meta.upstreams || meta.upstreams.length === 0) {
        await this.probeClineChannels?.(model)
        meta = clinePins.metaOf(model)
      }
      const list = meta.upstreams ?? []
      const pipeline = meta.pipeline ?? null
      const verdicts: Record<string, ClineUpstreamVerdict> = {}
      const batchSize = 5
      for (let i = 0; i < list.length; i += batchSize) {
        const batch = list.slice(i, i + batchSize)
        await Promise.all(batch.map(async (slug) => {
          const t0 = Date.now()
          const body = validateChannelBody(model, slug, pipeline)
          try {
            const response = await proxiedFetch(`${base}/chat/completions`, {
              method: 'POST',
              headers: {
                authorization: `Bearer ${session.accessToken}`,
                'content-type': 'application/json',
                accept: 'application/json',
              },
              body: JSON.stringify(body),
              signal: AbortSignal.timeout(60_000),
            })
            const raw = await response.text().catch(() => '')
            let status: ClineUpstreamStatus = 'unknown'
            let note = ''
            if (!response.ok) {
              status = classifyUpstreamError(raw)
              note = raw.slice(0, 160)
            } else {
              try {
                const parsed = JSON.parse(raw) as Record<string, unknown>
                if (parsed.error && !parsed.data) {
                  const msg = typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error)
                  status = classifyUpstreamError(msg)
                  note = msg.slice(0, 160)
                } else if ((parsed.data as Record<string, unknown> | undefined)?.choices || parsed.choices) {
                  status = 'ok'
                }
              } catch {
                status = 'ok'
              }
            }
            const verdict: ClineUpstreamVerdict = { status, note, ms: Date.now() - t0, checkedAt: Date.now() }
            verdicts[slug] = verdict
            clinePins.learnUpstream(model, slug, status, note, Date.now() - t0)
          } catch (e) {
            const note = e instanceof Error ? e.message : String(e)
            const verdict: ClineUpstreamVerdict = { status: 'unknown', note, ms: Date.now() - t0, checkedAt: Date.now() }
            verdicts[slug] = verdict
            clinePins.learnUpstream(model, slug, 'unknown', note, Date.now() - t0)
          }
        }))
      }
      return { verdicts }
    },
    /**
     * One-click channel setup: probe, measure, pin the working channels fastest
     * first, exclude the broken, then verify with a real request.
     *
     * Pinning a dead channel is this route's main failure mode, and doing it by
     * hand means three separate actions per model (probe, validate, then pin each
     * channel in the right order). This does all of it from measurement rather
     * than from a hand-written list, and — the part that matters most — pins
     * NOTHING when no measurement says a channel works, leaving the model on
     * automatic routing instead.
     */
    async clineAutoConfigure(model) {
      const shape: ClineAutoConfigureView = {
        model, ok: false, stage: 'probe', error: '', pipeline: '',
        channels: [], pinned: [], excluded: [], available: [], rateLimited: [], unusable: [],
        verified: false, actual: '',
        summary: { ok: 0, limited: 0, bad: 0, auth: 0, unknown: 0 },
      }

      const probe = await this.probeClineChannels?.(model)
      if (probe === undefined) return { ...shape, error: 'Cline pinning is unavailable' }
      shape.pipeline = probe.pipeline ?? ''
      shape.channels = [...probe.channels]
      shape.stage = 'discover'
      if (shape.channels.length === 0) {
        return {
          ...shape,
          error: 'the gateway disclosed no channels for this model; it stays on automatic routing',
        }
      }

      const validated = await this.validateClineChannels?.(model)
      // The ranking is a pure decision, so it lives in its own module where it
      // can be tested without any I/O.
      const plan = planClinePin(shape.channels, (validated?.verdicts ?? {}) as ClineChannelVerdicts)
      shape.available = plan.available
      shape.rateLimited = plan.rateLimited
      shape.unusable = plan.unusable
      shape.summary = plan.summary

      shape.stage = 'pin'
      await this.setClinePin?.(model, {
        upstreams: plan.upstreams,
        exclude: plan.exclude,
        pinMode: plan.pinMode,
        sort: plan.sort,
      })
      const stored = (await clinePins.allPins())[model]
      shape.pinned = [...(stored?.upstreams ?? [])]
      shape.excluded = [...(stored?.exclude ?? [])]

      if (plan.upstreams.length === 0) {
        return {
          ...shape,
          stage: 'done',
          error: 'no channel answered for this model; it stays on automatic routing',
        }
      }

      // Verification is a REAL request made AFTER the pin is saved, so it goes
      // through the config the next turn will use. Re-probing is exactly that:
      // the probe sends a plain completion request and learns which upstream
      // served it.
      shape.stage = 'verify'
      try {
        const verify = await this.probeClineChannels?.(model)
        const served = clinePins.metaOf(model).lastProvider ?? null
        shape.actual = served ?? ''
        shape.verified = verify !== undefined && verify.channels.length > 0 && served !== null
      } catch (error) {
        shape.verified = false
        shape.error = error instanceof Error ? error.message : String(error)
      }
      shape.stage = 'done'
      shape.ok = shape.verified && shape.pinned.length > 0
      if (!shape.verified && shape.error === '') {
        shape.error = 'the pin was saved but the verification request reported no serving upstream'
      }
      return shape
    },
    async setVisible(provider, model, visible) {
      await setModelVisible(provider, model, visible)
      handles.get(provider)?.replace([provider])
    },
    async refreshModels(provider) {
      if (provider === 'codex' || provider === undefined) {
        codexVersionCache.invalidate()
      }
      if (provider !== undefined) {
        adapters.get(provider)?.clearAccountCatalog()
        handles.get(provider)?.replace([provider])
      } else {
        for (const [, a] of adapters) a.clearAccountCatalog()
        for (const [id, h] of handles) h.replace([id])
      }
      return { ok: true }
    },
  }, poolMode)

  const codebuddyTokens = accountTokens.get('codebuddy') as AccountTokenManager<CodeBuddySession> | undefined
  if (codebuddyTokens !== undefined) {
    const tokens = codebuddyTokens
    const runCheckin = (): void => {
      void tokens.list().then(async accounts => {
        const sessions: CodeBuddySession[] = []
        for (const { key } of accounts) {
          try { sessions.push(await tokens.session(key)) } catch { /* skip dead accounts */ }
        }
        await autoCheckinCodeBuddy(sessions)
      }).catch(() => undefined)
    }
    runCheckin()
    // Check every minute so the morning check-in fires within 60s of the randomly chosen time before 8:00 AM
    const checkinTimer = setInterval(runCheckin, 60_000)
    ctx.effect(() => () => { clearInterval(checkinTimer) }, 'dsh-subscription-hub: codebuddy auto check-in')
  }

  // Trae's daily check-in follows the same CodeBuddy cadence: a random time
  // before 08:00, catching up on the next start if DSH was not running.
  const traeTokens = accountTokens.get('trae') as AccountTokenManager<TraeSession> | undefined
  if (traeTokens !== undefined) {
    const tokens = traeTokens
    const runTraeCheckin = (): void => {
      void tokens.list().then(async accounts => {
        const sessions: { accessToken: string; userId: string }[] = []
        for (const { key } of accounts) {
          try {
            const session = await tokens.session(key)
            sessions.push({ accessToken: session.accessToken, userId: session.userId ?? '' })
          } catch { /* skip dead accounts */ }
        }
        await autoCheckinTrae(sessions)
      }).catch(() => undefined)
    }
    runTraeCheckin()
    const traeCheckinTimer = setInterval(runTraeCheckin, 60_000)
    ctx.effect(() => () => { clearInterval(traeCheckinTimer) }, 'dsh-subscription-hub: trae auto check-in')
  }

  // Qoder's daily benefit: the upstream grants it as a CLAIM_BENEFIT campaign,
  // so claiming is a two-call flow, and the day boundary is UTC+8 — the vendor's
  // own reset clock, not this machine's zone. `autoCheckinQoder` records the
  // UTC+8 day a claim succeeded on and refuses to claim twice, which is what
  // makes a 60-second poll harmless; a FAILED day is deliberately not recorded,
  // so the next tick retries rather than silently skipping the day's credits.
  const qoderTokens = accountTokens.get('qoder') as AccountTokenManager<QoderSession> | undefined
  if (qoderTokens !== undefined) {
    const tokens = qoderTokens
    const runQoderCheckin = (): void => {
      void tokens.list().then(async (accounts) => {
        const sessions: { pat: string; region: QoderRegion }[] = []
        for (const { key } of accounts) {
          try {
            const session = await tokens.session(key)
            sessions.push({ pat: session.refreshToken, region: session.region })
          } catch { /* skip an account whose PAT cannot be read */ }
        }
        const outcome = await autoCheckinQoder(sessions)
        if (outcome !== undefined && !outcome.ok && outcome.status === 'error') {
          onWarn(`qoder check-in failed: ${outcome.message}`)
        }
        if (outcome !== undefined && outcome.ok) {
          // The scheduler mints credits exactly as the manual button does, so it
          // owes the same invalidation: the snapshot in front of the quota
          // endpoint predates the claim and nothing else drops it. Every account
          // is dropped because the aggregate outcome names only the last one.
          await adapters.get('qoder')?.clearUsageCache?.()
          poolUsage?.invalidate('qoder')
        }
      }).catch(() => undefined)
    }
    runQoderCheckin()
    const qoderCheckinTimer = setInterval(runQoderCheckin, 60_000)
    ctx.effect(() => () => { clearInterval(qoderCheckinTimer) }, 'dsh-subscription-hub: qoder auto check-in')
  }

  // Proactively keep keychain-bound Claude accounts synced with Claude Code's
  // own store (Keychain/file) every 5 minutes, so a session left idle between
  // requests does not go stale from a token rotation that happened outside
  // this plugin (the `claude` CLI refreshing on its own, or another
  // consumer). OAuth-only accounts refresh on demand and are not touched.
  if (claudeTokens !== undefined) {
    const tokens = claudeTokens
    const syncTimer = setInterval(() => {
      void tokens.list().then((accounts) => {
        for (const { key, session } of accounts) {
          if (session.keychainBound !== true) continue
          tokens.session(key).catch(() => {
            // Best-effort: TokenManager already surfaces failures via onRemoved.
          })
        }
      }, () => undefined)
    }, 5 * 60_000)
    ctx.effect(() => () => { clearInterval(syncTimer) }, 'dsh-subscription-hub: claude background sync timer')
  }

  // `tools` is optional (headless/minimal compositions may not mount it), so
  // registration waits for the service instead of injecting it at load.
  // x_search and video_generate follow the grok provider; image_generate
  // prefers the codex provider and falls back to grok.
  ctx.inject(['tools'], (toolsCtx) => {
    if (grokTokens !== undefined) {
      registerWithAlias(toolsCtx.tools, createXSearchTool({ tokens: grokTokens }))
      registerWithAlias(toolsCtx.tools, createVideoGenerateTool({ tokens: grokTokens }))
    }
    if (codexTokens !== undefined || grokTokens !== undefined) {
      registerWithAlias(toolsCtx.tools, createImageGenerateTool({
        imagePool,
        ...codexTokens === undefined ? {} : { codexTokens },
        ...grokTokens === undefined ? {} : { grokTokens },
        resolveAttachments,
        resolveLlm: () => ctx.get('llm'),
      }))
    }
  })

  registerSubCommand(ctx, {
    providerIds: [...adapters.keys()],
    // The adapter owns its own display name, so the report names routes exactly
    // as the picker does.
    providerName: id => adapters.get(id)?.providerInfo(id).name ?? String(id),
    status: async id => ({
      accounts: (await authController.status(id)).accounts.map(account => ({
        key: account.key,
        ...account.account === undefined ? {} : { label: account.account },
        active: account.isDefault,
      })),
    }),
    // No signal: the command is a one-shot read, and the usage endpoint's own
    // timeout governs it.
    usage: async (id, account, force) =>
      await authController.usage(id, account, new AbortController().signal, force),
  })
}
