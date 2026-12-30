import { describe, expect, it } from 'vitest'
import type { LlmFailure } from '../src/types.ts'
import {
  formatProviderFailureLog,
  providerFailureHint,
  providerFailureKey,
  summarizeProviderFailure,
} from '../src/provider-failure.ts'

const route = { provider: 'opendesign', model: 'kimi-k3.2-flash-eco' }

function cloudflareFailure(message: string, code = 'AUTH', status = 403): LlmFailure {
  return { message, code, status }
}

describe('provider failure summary', () => {
  it('keeps only route, status, code, Cloudflare marker, and Ray ID', () => {
    const message = '<html><title>Attention Required! | Cloudflare</title>'
      + '<p>secret prompt text inside the response</p>'
      + '<span>Cloudflare Ray ID: <strong class="font-semibold">a7220355ca204a43</strong></span></html>'
    const summary = summarizeProviderFailure(cloudflareFailure(message), route)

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
    expect(providerFailureHint(summary)).toBe(
      'provider edge blocked the request; not a credential rejection, retry later or switch route',
    )
  })

  it('leaves a genuine JSON 403 without a Cloudflare marker as an access refusal', () => {
    const summary = summarizeProviderFailure(
      cloudflareFailure('{"error":{"message":"permission denied"}}'),
      { provider: 'alpha', model: 'child-model' },
    )

    expect(summary).toMatchObject({ cloudflare: false })
    expect(summary.rayId).toBeUndefined()
    expect(providerFailureHint(summary)).toBe(
      'access was refused; check the provider credential and any route or edge policy',
    )
  })

  it('reads a Ray ID from a cf-ray line and lowercases it', () => {
    const summary = summarizeProviderFailure(
      cloudflareFailure('cf-ray: A7220355CA204A43\nbody hidden', 'HTTP_403', 403),
      { provider: 'edge', model: 'route' },
    )

    expect(summary.cloudflare).toBe(true)
    expect(summary.rayId).toBe('a7220355ca204a43')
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
})

describe('provider failure logging', () => {
  it('writes only the safe fields and the occurrence count', () => {
    const summary = summarizeProviderFailure(
      cloudflareFailure(
        '<html><title>Attention Required! | Cloudflare</title>secret prompt '
        + 'Cloudflare Ray ID: a7220355ca204a43</html>',
      ),
      route,
    )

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
      cloudflareFailure('Cloudflare Ray ID: a7220355ca204a43'),
      route,
    )
    const same = summarizeProviderFailure(
      cloudflareFailure('Cloudflare Ray ID: a7220355ca204a43'),
      route,
    )

    expect(providerFailureKey(summary)).toBe(providerFailureKey(same))
    expect(providerFailureKey({ ...summary, rayId: 'bbbbbbbbbbbbbbbb' })).toBe(providerFailureKey(summary))
    expect(providerFailureKey({ ...summary, status: 429 })).not.toBe(providerFailureKey(summary))
  })
})
