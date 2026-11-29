/**
 * Test entry so `node --test lib-test/test/` (a directory argument resolves
 * to `lib-test/test/index.js`) picks up every compiled spec.
 */
import './keep-alive.js'
import './translate.spec.js'
import './chat-completions.spec.js'
import './models.spec.js'
import './catalog-store.spec.js'
import './device-flow.spec.js'
import './copilot.spec.js'
import './tools.spec.js'
import './rpc.spec.js'
import './usage.spec.js'
import './rate-limit.spec.js'
import './detect-cli.spec.js'
import './login.spec.js'
import './store.spec.js'
import './accounts.spec.js'
import './pool.spec.js'
import './pool-health.spec.js'
import './pool-usage.spec.js'
import './grok.spec.js'
// Qoder: appended here so the group sits at its alphabetical position between
// `grok` and `request-body` among the existing imports.
import './qoder-adapter.spec.js'
import './qoder-auth.spec.js'
import './qoder-cosy.spec.js'
import './qoder-encoding.spec.js'
import './qoder-endpoints.spec.js'
import './qoder-models.spec.js'
import './qoder-sse.spec.js'
import './qoder-translate.spec.js'
import './qoder-usage.spec.js'
import './qoder-checkin.spec.js'
import './qoder-session.spec.js'
import './request-body.spec.js'
import './model-defaults.spec.js'
import './model-defaults-rpc.spec.js'
import './model-defaults-view.spec.js'
import './visibility.test.js'
import './tool-registration.spec.js'
import './token-savings.spec.js'
import './trae.spec.js'
import './cline.spec.js'
// JoyCode: its own protocol module (three wire paths behind one route), so its
// coverage lives in one file rather than folded into the shared specs.
import './joycode.spec.js'
// Registered late: this file existed but was never listed here, so its four
// agy thoughtSignature tests silently never ran in the directory run.
import './agy-signature.spec.js'
import './image-request.spec.js'
import './agy-efforts.spec.js'
import './agy-schema.spec.js'
import './agy-fallback.spec.js'
import './zed-allowance.spec.js'
import './price-display.spec.js'
// The coverage guard: every model the Command Code vendor's own table lists must
// have a price row, so a model shipped after a snapshot fails the suite instead of
// rendering an empty price cell (the reported symptom this file exists for).
import './price-coverage.spec.js'
import './rate-display.spec.js'
// A name the upstream copies from the id must read as a name, without the id
// (which is what travels to the API) ever changing.
import './model-names.spec.js'
import './config-providers.spec.js'
import './commandcode-catalog-cache.spec.js'
import './commandcode.spec.js'
import './commandcode-errors.spec.js'
import './commandcode-plan.spec.js'
import './trae-identity.spec.js'
import './trae-refresh.spec.js'
import './trae-region.spec.js'
import './model-vendor.spec.js'
import './lab-badges.spec.js'
import './cline-auto-configure.spec.js'
import './command.spec.js'
import './modality.spec.js'
import './reset-redemption.spec.js'
import './codebuddy.spec.js'
// The governing rule ("an absent fact renders as ABSENT, never a plausible
// default") pinned in one place, including the route-with-no-discovery,
// unread-capability and unpriced-model cases.
import './no-fabricated-fallbacks.spec.js'
// Kiro: the AWS event-stream frame format, the conversation body Kiro accepts,
// the reply translation, the roster and the credit allowance.
import './kiro.spec.js'
import './mistral.spec.js'
import './mistral-wallets.spec.js'
import './mistral-keyring.spec.js'
import './mistral-signin.spec.js'
import './mistral-oauth.spec.js'
import './kiro-login.spec.js'
import './kiro-pairing.spec.js'
