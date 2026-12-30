import { describe, expect, it } from 'vitest'
import type { LlmFailure } from '../src/types.ts'
import {
  formatProviderFailureLog,
  providerFailureHint,
  providerFailureKey,
  summarizeProviderFailure,
} from '../src/provider-failure.ts'

const route = { provider: 'opendesign', model: 'kimi-k3.2-flash-eco' }
const EDGE_BLOCK_HINT = 'provider edge blocked the request; not a credential rejection, retry later or switch route'
const REFUSED_HINT = 'access was refused; check the provider credential and any route or edge policy'
const BLOCK_PAGE = '<!DOCTYPE html><html><head><title>Attention Required! | Cloudflare</title></head>'
  + '<body><div class="cf-error-details"><p>Sorry, you have been blocked</p>'
  + '<p>secret prompt text inside the response</p>'
  + '<span>Cloudflare Ray ID: <strong class="font-semibold">a7220355ca204a43</strong></span></div></body></html>'

function cloudflareFailure(message: string): LlmFailure {
  return { message, code: 'AUTH', status: 403 }
}

describe('provider failure summary', () => {
  it('keeps only route, status, code, Cloudflare marker, and Ray ID', () => {
    const summary = summarizeProviderFailure(cloudflareFailure(BLOCK_PAGE), route)

    expect(summary).toEqual({
      provider: 'opendesign',
      model: 'kimi-k3.2-flash-eco',
      code: 'AUTH',
      status: 403,
      cloudflare: true,
      rayId: 'a7220355ca204a43',
    })
    expect(JSON.stringify(summary)).not.toContain('secret prompt')
    expect(JSON.stringify(summary)).not.toContain('Attention Required')
    expect(providerFailureHint(summary)).toBe(EDGE_BLOCK_HINT)
  })

  it('requires the complete Cloudflare block-page signature', () => {
    const cases: ReadonlyArray<[label: string, message: string, cloudflare: boolean]> = [
      ['a plain echoed marker', 'The provider echoed: Cloudflare Ray ID: a7220355ca204a43', false],
      ['an HTML document without the block title', '<html><body>Cloudflare Ray ID: a7220355ca204a43</body></html>', false],
      [
        'a title without the block body',
        '<html><head><title>Attention Required! | Cloudflare</title></head>'
          + '<body>Cloudflare Ray ID: a7220355ca204a43</body></html>',
        false,
      ],
      [
        'a block page without a Ray ID',
        '<html><head><title>Attention Required! | Cloudflare</title></head>'
          + '<body>Sorry, you have been blocked</body></html>',
        true,
      ],
    ]
    for (const [label, message, cloudflare] of cases) {
      const summary = summarizeProviderFailure(cloudflareFailure(message), route)
      expect(summary.cloudflare, label).toBe(cloudflare)
      expect(summary.rayId, label).toBeUndefined()
      expect(providerFailureHint(summary), label).toBe(cloudflare ? EDGE_BLOCK_HINT : REFUSED_HINT)
    }
  })

  it('leaves a genuine JSON 403 without a Cloudflare marker as an access refusal', () => {
    const summary = summarizeProviderFailure(
      cloudflareFailure('{"error":{"message":"permission denied"}}'),
      { provider: 'alpha', model: 'child-model' },
    )

    expect(summary).toMatchObject({ cloudflare: false })
    expect(summary.rayId).toBeUndefined()
    expect(providerFailureHint(summary)).toBe(REFUSED_HINT)
  })

  it('does not treat echoed prompt text or a cf-ray header as a Cloudflare block page', () => {
    for (const message of [
      'The provider echoed: Cloudflare Ray ID: a7220355ca204a43 and Attention Required! | Cloudflare',
      'cf-ray: A7220355CA204A43',
    ]) {
      const summary = summarizeProviderFailure(cloudflareFailure(message), route)
      expect(summary.cloudflare).toBe(false)
      expect(summary.rayId).toBeUndefined()
      expect(providerFailureHint(summary)).toBe(REFUSED_HINT)
    }
  })

  it('sanitizes labels and drops invalid optional fields', () => {
    const summary = summarizeProviderFailure(
      { message: 'line one\nline two', code: 'UNKNOWN\nAUTH', status: 9999 },
      { provider: '\nbad\u0007provider\u0000', model: '  ' },
    )

    expect(summary.provider).toBe('bad provider')
    expect(summary.model).toBeUndefined()
    expect(summary.status).toBeUndefined()
    expect(summary.code).toBe('UNKNOWN AUTH')
    expect(summary.cloudflare).toBe(false)
  })

  it.each([99, 600, 403.5])('omits invalid HTTP status %s', (status) => {
    const summary = summarizeProviderFailure(
      { message: 'provider rejected the request', code: 'AUTH', status },
      route,
    )

    expect(summary.status).toBeUndefined()
  })

  it('falls back to UNKNOWN for a blank failure code', () => {
    const summary = summarizeProviderFailure({ message: 'failed', code: '   ' }, route)

    expect(summary.code).toBe('UNKNOWN')
  })
})

const HINTS: ReadonlyArray<{ label: string; failure: LlmFailure; hint: string }> = [
  {
    label: 'AUTH 401',
    failure: { message: 'denied', code: 'AUTH', status: 401 },
    hint: 'credential rejected; check or replace the provider credential',
  },
  {
    label: 'AUTH 403',
    failure: { message: 'denied', code: 'AUTH', status: 403 },
    hint: REFUSED_HINT,
  },
  {
    label: 'ACCOUNT_SIGN_IN_REQUIRED',
    failure: { message: 'signed out', code: 'ACCOUNT_SIGN_IN_REQUIRED' },
    hint: 'account sign-in is required for this route; sign in and retry',
  },
  {
    label: 'ACCOUNT_TOKEN_INVALID',
    failure: { message: 'token rejected', code: 'ACCOUNT_TOKEN_INVALID' },
    hint: 'the account token was rejected; sign in again',
  },
  {
    label: 'ACCOUNT_QUOTA',
    failure: { message: 'quota', code: 'ACCOUNT_QUOTA' },
    hint: 'the account quota is exhausted; check the account balance or credits',
  },
  {
    label: 'MISSING_CREDENTIAL',
    failure: { message: 'missing', code: 'MISSING_CREDENTIAL' },
    hint: 'no credential is configured for this route; configure it and retry',
  },
  {
    label: 'INVALID_CREDENTIAL',
    failure: { message: 'malformed', code: 'INVALID_CREDENTIAL' },
    hint: 'the configured credential is malformed; replace it',
  },
  {
    label: 'QUOTA',
    failure: { message: 'quota', code: 'QUOTA' },
    hint: 'quota or balance exhausted; check billing or credits',
  },
  {
    label: 'RATE_LIMIT',
    failure: { message: 'limited', code: 'RATE_LIMIT' },
    hint: 'provider rate limited the request; wait and retry',
  },
  {
    label: 'TIMEOUT',
    failure: { message: 'timed out', code: 'TIMEOUT' },
    hint: 'provider request timed out; retry later',
  },
  {
    label: 'TRANSPORT',
    failure: { message: 'closed', code: 'TRANSPORT' },
    hint: 'network transport failed before the provider answered; retry later',
  },
  {
    label: 'SERVER',
    failure: { message: 'failed', code: 'SERVER' },
    hint: 'provider server error; retry later',
  },
  {
    label: 'EMPTY_RESPONSE',
    failure: { message: 'empty', code: 'EMPTY_RESPONSE' },
    hint: 'provider returned an empty response; retry later',
  },
  {
    label: 'CONTEXT_WINDOW_EXCEEDED',
    failure: { message: 'too long', code: 'CONTEXT_WINDOW_EXCEEDED' },
    hint: 'request exceeds the model context window; shorten the input',
  },
  {
    label: 'INVALID_REQUEST',
    failure: { message: 'invalid', code: 'INVALID_REQUEST' },
    hint: 'provider rejected the request; check the model and request parameters',
  },
  {
    label: 'MODEL_UNSUPPORTED',
    failure: { message: 'unsupported', code: 'MODEL_UNSUPPORTED' },
    hint: 'the selected model is unavailable or unsupported on this route',
  },
  {
    label: 'UNKNOWN_MODEL',
    failure: { message: 'unknown', code: 'UNKNOWN_MODEL' },
    hint: 'the selected model is unavailable or unsupported on this route',
  },
  {
    label: 'UNSUPPORTED_REASONING_EFFORT',
    failure: { message: 'effort', code: 'UNSUPPORTED_REASONING_EFFORT' },
    hint: 'the selected reasoning effort is not supported by this model',
  },
  {
    label: 'NO_ADAPTER',
    failure: { message: 'missing adapter', code: 'NO_ADAPTER' },
    hint: 'the provider route is not configured or unavailable',
  },
  {
    label: 'NO_DISCOVERY',
    failure: { message: 'no discovery', code: 'NO_DISCOVERY' },
    hint: 'the provider route is not configured or unavailable',
  },
  {
    label: 'INVALID_CONFIG',
    failure: { message: 'bad config', code: 'INVALID_CONFIG' },
    hint: 'the provider route is not configured or unavailable',
  },
  {
    label: 'UNKNOWN',
    failure: { message: 'unexpected', code: 'UNKNOWN' },
    hint: 'unexpected failure; inspect the session log for details',
  },
  {
    label: 'HTTP 401',
    failure: { message: 'denied', code: 'HTTP_401', status: 401 },
    hint: 'credential rejected; check or replace the provider credential',
  },
  {
    label: 'HTTP 402',
    failure: { message: 'denied', code: 'HTTP_402', status: 402 },
    hint: 'quota or balance exhausted; check billing or credits',
  },
  {
    label: 'HTTP 403',
    failure: { message: 'denied', code: 'HTTP_403', status: 403 },
    hint: REFUSED_HINT,
  },
  {
    label: 'HTTP 429',
    failure: { message: 'denied', code: 'HTTP_429', status: 429 },
    hint: 'provider rate limited the request; wait and retry',
  },
  {
    label: 'HTTP 503',
    failure: { message: 'denied', code: 'HTTP_503', status: 503 },
    hint: 'provider server error; retry later',
  },
  {
    label: 'HTTP 400',
    failure: { message: 'denied', code: 'HTTP_400', status: 400 },
    hint: 'provider rejected the request; check the model and request parameters',
  },
  {
    label: 'unknown code without status',
    failure: { message: 'denied', code: 'HTTP_418' },
    hint: 'provider request failed; check the route and retry later',
  },
]

describe('provider failure hints', () => {
  it.each(HINTS)('hints $label', ({ failure, hint }) => {
    expect(providerFailureHint(summarizeProviderFailure(failure, route))).toBe(hint)
  })
})

describe('provider failure logging', () => {
  it('writes only the safe fields and the occurrence count', () => {
    const message = '<html><head><title>Attention Required! | Cloudflare</title></head>'
      + '<body><div class="cf-error-details">Sorry, you have been blocked'
      + ' secret prompt Cloudflare Ray ID: a7220355ca204a43</div></body></html>'
    const summary = summarizeProviderFailure(cloudflareFailure(message), route)

    const line = formatProviderFailureLog(summary, 3)
    expect(JSON.parse(line)).toEqual({
      route: 'opendesign/kimi-k3.2-flash-eco',
      status: 403,
      code: 'AUTH',
      cloudflare: true,
      rayId: 'a7220355ca204a43',
      count: 3,
    })
    expect(line).not.toContain('secret prompt')
    expect(line).not.toContain('Attention Required')
    expect(line).not.toContain('\n')
  })

  it('uses null for an absent status and Ray ID', () => {
    const summary = summarizeProviderFailure(
      { message: 'transport closed', code: 'TRANSPORT' },
      { provider: 'alpha' },
    )

    expect(JSON.parse(formatProviderFailureLog(summary, 1))).toEqual({
      route: 'alpha',
      status: null,
      code: 'TRANSPORT',
      cloudflare: false,
      rayId: null,
      count: 1,
    })
  })

  it('keys counters by route, status, code, and Cloudflare marker, not the per-request Ray ID', () => {
    const summary = summarizeProviderFailure(
      { message: 'denied', code: 'AUTH', status: 403 },
      route,
    )
    const same = summarizeProviderFailure(
      { message: 'denied', code: 'AUTH', status: 403 },
      route,
    )

    expect(providerFailureKey(summary)).toBe(providerFailureKey(same))
    expect(providerFailureKey({ ...summary, rayId: 'bbbbbbbbbbbbbbbb' })).toBe(providerFailureKey(summary))
    expect(providerFailureKey({ ...summary, status: 429 })).not.toBe(providerFailureKey(summary))
  })

  it('keys and logs a summary with no route or status', () => {
    const summary = summarizeProviderFailure({ message: 'failed', code: 'UNKNOWN' })

    expect(providerFailureKey(summary)).toBe('["","",0,"UNKNOWN",false]')
    expect(JSON.parse(formatProviderFailureLog(summary, 1))).toEqual({
      route: 'unknown',
      status: null,
      code: 'UNKNOWN',
      cloudflare: false,
      rayId: null,
      count: 1,
    })
  })
})
