import { Context } from '@deepseek-ai/cordis'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, type LlmFailure, type StreamChunk } from '@deepseek-ai/dsh-llm'
import * as retry from '@deepseek-ai/dsh-llm-retry'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'

const RAW_BODY = '<html><title>Attention Required! | Cloudflare</title>'
  + '<p>Sorry, you have been blocked</p>'
  + '<p>secret prompt text that must never reach a log</p>'
  + '<span>Cloudflare Ray ID: <strong class="font-semibold">a7220355ca204a43</strong></span></html>'

function providerFailure(): StreamChunk[] {
  return [{
    type: 'finish',
    reason: { kind: 'error', failure: { message: RAW_BODY, code: 'AUTH', status: 403 } },
  }]
}

type MockAdapterScript = ConstructorParameters<typeof MockAdapter>[0]

async function setup(script: MockAdapterScript): Promise<{
  ctx: Context
  agent: Agent
  logs: string[]
  adapter: MockAdapter
}> {
  const ctx = new Context()
  const logs: string[] = []
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.logger.warn = (message: string) => { logs.push(message) }
  await ctx.plugin(retry)
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const agent = await ctx.agentLoop.create(
    brandString<SessionId>('provider-failure-log'),
    { provider: 'mock', model: 'mock' },
  )
  return { ctx, agent, logs, adapter }
}

function errorPayload(failure: LlmFailure): {
  turn: number
  step: number
  provider: string
  failure: LlmFailure
  retryPolicy: undefined
  signal: AbortSignal
} {
  return {
    turn: 1,
    step: 1,
    provider: 'mock',
    failure,
    retryPolicy: undefined,
    signal: new AbortController().signal,
  }
}

interface ProviderFailureLogEntry {
  readonly route: string
  readonly status: number | null
  readonly code: string
  readonly cloudflare: boolean
  readonly rayId: string | null
  readonly count: number
}

function loggedFailures(logs: readonly string[]): ProviderFailureLogEntry[] {
  return logs
    .filter(line => line.startsWith('llm-retry: provider failure '))
    .map(line => JSON.parse(line.slice('llm-retry: provider failure '.length)) as ProviderFailureLogEntry)
}

describe('provider failure logging', () => {
  it('logs only safe facts and counts repeated signatures', async () => {
    const { agent, logs } = await setup([providerFailure(), providerFailure()])

    for (const prompt of ['first secret prompt', 'second secret prompt']) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
      await agent.whenIdle()
    }

    const lines = logs.filter(line => line.startsWith('llm-retry: provider failure '))
    expect(lines).toHaveLength(2)
    expect(loggedFailures(logs)).toEqual([
      {
        route: 'mock/mock',
        status: 403,
        code: 'AUTH',
        cloudflare: true,
        rayId: 'a7220355ca204a43',
        count: 1,
      },
      {
        route: 'mock/mock',
        status: 403,
        code: 'AUTH',
        cloudflare: true,
        rayId: 'a7220355ca204a43',
        count: 2,
      },
    ])
    for (const line of lines) {
      expect(line).not.toContain('secret prompt')
      expect(line).not.toContain('Attention Required')
      expect(line).not.toContain('\n')
    }
  })

  it('skips an aborted request', async () => {
    const { ctx, agent, logs } = await setup([])
    await agentEvents(ctx, agent).waterfall(
      'agent/request-error',
      errorPayload({ message: 'cancelled', code: 'ABORTED' }),
      () => Promise.resolve(undefined),
    )

    expect(loggedFailures(logs)).toEqual([])
  })

  it('omits the model when the current selection names another provider', async () => {
    const { ctx, agent, logs } = await setup([])
    const selection = vi.spyOn(agent.model, 'current').mockReturnValue({
      provider: 'other-provider',
      model: 'other-model',
    })
    await agentEvents(ctx, agent).waterfall(
      'agent/request-error',
      errorPayload({ message: 'denied', code: 'AUTH', status: 403 }),
      () => Promise.resolve(undefined),
    )

    expect(loggedFailures(logs)).toEqual([{
      route: 'mock',
      status: 403,
      code: 'AUTH',
      cloudflare: false,
      rayId: null,
      count: 1,
    }])
    selection.mockRestore()
  })

  it('omits the model when the agent holds no selection', async () => {
    const { ctx, agent, logs } = await setup([])
    const selection = vi.spyOn(agent.model, 'current').mockReturnValue(undefined)
    await agentEvents(ctx, agent).waterfall(
      'agent/request-error',
      errorPayload({ message: 'limited', code: 'RATE_LIMIT', status: 429 }),
      () => Promise.resolve(undefined),
    )

    expect(loggedFailures(logs)).toEqual([{
      route: 'mock',
      status: 429,
      code: 'RATE_LIMIT',
      cloudflare: false,
      rayId: null,
      count: 1,
    }])
    selection.mockRestore()
  })

  it('contains a failure while reading the route so recovery still runs', async () => {
    const { ctx, agent, logs } = await setup([])
    const selection = vi.spyOn(agent.model, 'current').mockImplementation(() => {
      throw new Error('selection unavailable')
    })
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request-error',
      errorPayload({ message: 'denied', code: 'AUTH', status: 403 }),
      () => Promise.resolve(undefined),
    )).resolves.toBeUndefined()

    expect(loggedFailures(logs)).toEqual([])
    selection.mockRestore()
  })
})
