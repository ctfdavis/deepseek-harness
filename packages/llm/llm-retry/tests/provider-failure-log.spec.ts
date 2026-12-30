import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import * as retry from '@deepseek-ai/dsh-llm-retry'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { describe, expect, it, onTestFinished } from 'vitest'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'

const RAW_BODY = '<html><title>Attention Required! | Cloudflare</title>'
  + '<p>secret prompt text that must never reach a log</p>'
  + '<span>Cloudflare Ray ID: <strong class="font-semibold">a7220355ca204a43</strong></span></html>'

function providerFailure(): StreamChunk[] {
  return [{
    type: 'finish',
    reason: { kind: 'error', failure: { message: RAW_BODY, code: 'AUTH', status: 403 } },
  }]
}

describe('provider failure logging', () => {
  it('logs only safe facts and counts repeated signatures', async () => {
    const ctx = new Context()
    const logs: string[] = []
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
    const adapter = new MockAdapter([providerFailure(), providerFailure()])
    ctx.llm.registerAdapter(['mock'], adapter)
    ctx.logger.warn = (message: string) => { logs.push(message) }
    await ctx.plugin(retry)
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const agent = await ctx.agentLoop.create(
      brandString<SessionId>('provider-failure-log'),
      { provider: 'mock', model: 'mock' },
    )

    for (const prompt of ['first secret prompt', 'second secret prompt']) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
      await agent.whenIdle()
    }

    const lines = logs.filter(line => line.startsWith('llm-retry: provider failure '))
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[0]!.slice('llm-retry: provider failure '.length))).toEqual({
      route: 'mock/mock',
      status: 403,
      code: 'AUTH',
      cloudflare: true,
      rayId: 'a7220355ca204a43',
      count: 1,
    })
    expect(JSON.parse(lines[1]!.slice('llm-retry: provider failure '.length))).toMatchObject({ count: 2 })
    for (const line of lines) {
      expect(line).not.toContain('secret prompt')
      expect(line).not.toContain('Attention Required')
      expect(line).not.toContain('\n')
    }
  })
})
