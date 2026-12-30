/**
 * Safe, provider-neutral facts for diagnosing one failed provider request.
 *
 * Callers pass the raw failure only to this module. Its summaries never retain
 * the failure message, so a provider response body or prompt cannot reach a
 * log line or a model-visible diagnostic through these helpers. Cloudflare
 * facts come only from a complete block-page signature, so an echoed prompt or
 * other message text that merely contains a marker is not treated as a block.
 *
 * @module @deepseek-ai/dsh-llm/provider-failure
 */

import type { LlmFailure } from './types.ts'

/** Provider/model route a failure is attributed to. */
interface ProviderFailureRoute {
  /** Registered provider route, when known. */
  readonly provider?: string
  /** Exact model id, when known. */
  readonly model?: string
}

/** Detached facts one provider failure contributes to diagnostics and logs. */
interface ProviderFailureSummary {
  /** Sanitized provider route, when known. */
  readonly provider?: string
  /** Sanitized model id, when known. */
  readonly model?: string
  /** Valid provider HTTP status, when available. */
  readonly status?: number
  /** Sanitized provider-neutral failure code. */
  readonly code: string
  /** Whether the raw failure carries a Cloudflare block-page marker. */
  readonly cloudflare: boolean
  /** Parsed Cloudflare Ray ID, when the raw failure carries one. */
  readonly rayId?: string
}

const CLOUDFLARE_BLOCK_HTML = /<(?:!DOCTYPE\s+html|html)\b/i
const CLOUDFLARE_BLOCK_TITLE = /<title[^>]*>\s*Attention Required!\s*\|\s*Cloudflare\s*<\/title>/i
const CLOUDFLARE_BLOCK_BODY = /(?:Sorry,\s+you have been blocked|cf-error-details)/i
const CLOUDFLARE_RAY_ID = /\bCloudflare\s+Ray\s+ID\s*[:=]?\s*(?:<[^>]{0,120}>\s*)*([0-9a-f]{8,32})\b/i

/** Keep a provider- or config-owned label on one bounded printable line. */
function safeLabel(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const cleaned = value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 128)
  return cleaned.length === 0 ? undefined : cleaned
}

/** Read a Cloudflare Ray ID from a block page without retaining the message. */
function parseRayId(message: string): string | undefined {
  const match = CLOUDFLARE_RAY_ID.exec(message)
  return match?.[1]?.toLowerCase()
}

/**
 * Recognize the complete Cloudflare block-page signature without retaining the
 * message. A title or Ray ID mentioned in echoed prompt or body text alone is
 * not a block page.
 */
function isCloudflareBlockPage(message: string): boolean {
  return CLOUDFLARE_BLOCK_HTML.test(message)
    && CLOUDFLARE_BLOCK_TITLE.test(message)
    && CLOUDFLARE_BLOCK_BODY.test(message)
}

/**
 * Detach the safe diagnostic and logging facts from one failed provider request.
 * @param failure - recorded provider failure whose message may contain a raw body or prompt;
 *   Cloudflare facts require the block-page signature, not echoed markers.
 * @param route - provider/model route attributed to the failure.
 * @returns the sanitized facts; the message is never copied.
 */
export function summarizeProviderFailure(
  failure: LlmFailure,
  route: ProviderFailureRoute = {},
): ProviderFailureSummary {
  const message = failure.message
  const provider = safeLabel(route.provider)
  const model = safeLabel(route.model)
  const code = safeLabel(failure.code) ?? 'UNKNOWN'
  const status = failure.status !== undefined
    && Number.isInteger(failure.status)
    && failure.status >= 100
    && failure.status <= 599
    ? failure.status
    : undefined
  const cloudflare = isCloudflareBlockPage(message)
  const rayId = cloudflare ? parseRayId(message) : undefined
  return {
    ...provider === undefined ? {} : { provider },
    ...model === undefined ? {} : { model },
    ...status === undefined ? {} : { status },
    code,
    cloudflare,
    ...rayId === undefined ? {} : { rayId },
  }
}

/**
 * Describe the likely cause of one failure in one safe phrase.
 * @param summary - sanitized failure facts.
 * @returns one actionable line derived only from the sanitized fields.
 */
export function providerFailureHint(summary: ProviderFailureSummary): string {
  if (summary.status === 403 && summary.cloudflare) {
    return 'provider edge blocked the request; not a credential rejection, retry later or switch route'
  }
  switch (summary.code) {
    case 'AUTH':
      return summary.status === 401
        ? 'credential rejected; check or replace the provider credential'
        : 'access was refused; check the provider credential and any route or edge policy'
    case 'ACCOUNT_SIGN_IN_REQUIRED':
      return 'account sign-in is required for this route; sign in and retry'
    case 'ACCOUNT_TOKEN_INVALID':
      return 'the account token was rejected; sign in again'
    case 'ACCOUNT_QUOTA':
      return 'the account quota is exhausted; check the account balance or credits'
    case 'MISSING_CREDENTIAL':
      return 'no credential is configured for this route; configure it and retry'
    case 'INVALID_CREDENTIAL':
      return 'the configured credential is malformed; replace it'
    case 'QUOTA':
      return 'quota or balance exhausted; check billing or credits'
    case 'RATE_LIMIT':
      return 'provider rate limited the request; wait and retry'
    case 'TIMEOUT':
      return 'provider request timed out; retry later'
    case 'TRANSPORT':
      return 'network transport failed before the provider answered; retry later'
    case 'SERVER':
      return 'provider server error; retry later'
    case 'EMPTY_RESPONSE':
      return 'provider returned an empty response; retry later'
    case 'CONTEXT_WINDOW_EXCEEDED':
      return 'request exceeds the model context window; shorten the input'
    case 'INVALID_REQUEST':
      return 'provider rejected the request; check the model and request parameters'
    case 'MODEL_UNSUPPORTED':
    case 'UNKNOWN_MODEL':
      return 'the selected model is unavailable or unsupported on this route'
    case 'UNSUPPORTED_REASONING_EFFORT':
      return 'the selected reasoning effort is not supported by this model'
    case 'NO_ADAPTER':
    case 'NO_DISCOVERY':
    case 'INVALID_CONFIG':
      return 'the provider route is not configured or unavailable'
    case 'UNKNOWN':
      return 'unexpected failure; inspect the session log for details'
    default:
      if (summary.status === 401) return 'credential rejected; check or replace the provider credential'
      if (summary.status === 402) return 'quota or balance exhausted; check billing or credits'
      if (summary.status === 403) return 'access was refused; check the provider credential and any route or edge policy'
      if (summary.status === 429) return 'provider rate limited the request; wait and retry'
      if (summary.status !== undefined && summary.status >= 500) return 'provider server error; retry later'
      if (summary.status !== undefined && summary.status >= 400) {
        return 'provider rejected the request; check the model and request parameters'
      }
      return 'provider request failed; check the route and retry later'
  }
}

/**
 * Build the stable counter key for one sanitized failure. A Ray ID is unique
 * per request and therefore does not split the recurrence counter.
 * @param summary - sanitized failure facts.
 * @returns a key that changes only with the route, status, code, or Cloudflare marker.
 */
export function providerFailureKey(summary: ProviderFailureSummary): string {
  return JSON.stringify([
    summary.provider ?? '',
    summary.model ?? '',
    summary.status ?? 0,
    summary.code,
    summary.cloudflare,
  ])
}

/**
 * Render the sanitized, one-line provider-failure log entry.
 * @param summary - sanitized failure facts.
 * @param count - occurrences of this exact failure signature, including this one.
 * @returns JSON carrying only route, status, code, Cloudflare marker, Ray ID, and count.
 */
export function formatProviderFailureLog(summary: ProviderFailureSummary, count: number): string {
  const route = summary.provider === undefined
    ? 'unknown'
    : summary.model === undefined ? summary.provider : `${summary.provider}/${summary.model}`
  return JSON.stringify({
    route,
    status: summary.status ?? null,
    code: summary.code,
    cloudflare: summary.cloudflare,
    rayId: summary.rayId ?? null,
    count,
  })
}
