/** Shipped terminal preset declarations through the real Loader and tool executor. */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context, FiberState } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Group from '@deepseek-ai/cordis-plugin-group'
import AgentPreset from '@deepseek-ai/dsh-agent-preset'
import AgentPresetRegistry from '@deepseek-ai/dsh-agent-preset-registry'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset, type SessionId } from '@deepseek-ai/dsh-session'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { defineTool } from '@deepseek-ai/dsh-tools'
import WebRuntime from '@deepseek-ai/dsh-web'
import AgentDefaultModelConfig from '@deepseek-ai/dsh-agent-default-model'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { stringifyEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { sessionHost } from '../src/index.ts'
import { BTW_SANDBOXED_TOOLS, BTW_TOOLS } from '../src/btw.ts'
import { observedCut } from './observation-stub.ts'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as Persona from '@deepseek-ai/dsh-persona'
import * as LatestReminder from '@deepseek-ai/dsh-latest-reminder'
import * as ProgressUpdates from '@deepseek-ai/dsh-progress-updates'
import * as PtcRegistry from '@deepseek-ai/dsh-tool-registry-ptc'
import * as WorkingDirectoryContext from '@deepseek-ai/dsh-working-directory-context'
import * as ToolWeb from '@deepseek-ai/dsh-tool-web'
import * as CompactionBasic from '@deepseek-ai/dsh-compaction-basic'
import * as CommandCompact from '@deepseek-ai/dsh-command-compact'
import * as ChatPolicy from '../src/chat-policy.ts'

const contexts: Context[] = []
const tempDirs: string[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Boot the shipped registry and preset rows, with no network provider required. */
async function boot(persistenceRoot?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tui-presets-'))
  tempDirs.push(dir)
  const root = fileURLToPath(new URL('..', import.meta.url))
  const patches = [
    ...loadOverlayPatches('tui-preset-test', join(root, '../base/cordis.patch.yml')),
    ...loadOverlayPatches('tui-preset-test', join(root, 'cordis.patch.yml')),
    ...loadOverlayPatches('tui-preset-test', join(root, 'presets/ptc.patch.yml')),
    ...loadOverlayPatches('tui-preset-test', join(root, 'presets/standard.patch.yml')),
    ...loadOverlayPatches('tui-preset-test', join(root, 'presets/chat.patch.yml')),
  ]
  const rows = composeEntries([patches]).filter(row => ['agent-preset-registry', 'preset-ptc', 'preset-standard', 'preset-chat'].includes(row.id))
  writeFileSync(join(dir, 'cordis.yml'), stringifyEntryYaml(rows))
  const ctx = new Context()
  contexts.push(ctx)
  ctx.baseUrl = pathToFileURL(process.cwd()).href + '/'
  await mountAgentLoopTestDependencies(ctx, {
    workingDirectory: true,
    systemPrompt: { personaPrefix: 'You are a coding agent powered by the {{model}} model.' },
  })
  if (persistenceRoot !== undefined) await ctx.use(JsonlSessionPersistence, { root: persistenceRoot })
  await ctx.use(AgentDefaultModelConfig, { provider: 'mock', model: 'mock' })
  ctx.provide('ptcRuntime', { language: 'typescript', programFormat: 'repl', retainsState: false } as never)
  await ctx.use(TokenMeter, {})
  await ctx.use(WebRuntime, {})
  await ctx.use(CommandRuntime)
  await ctx.use(AgentLoop, {})
  await ctx.use(Loader)
  Object.assign(ctx.loader.builtins, { include: Include, group: Group })
  // Function plugins have no default export, so the fixture supplies their namespace,
  // which `unwrapExports` reads `apply`/`name` from.
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-agent-preset-registry', AgentPresetRegistry],
    ['@deepseek-ai/dsh-agent-preset', AgentPreset],
    ['@deepseek-ai/dsh-persona', Persona],
    ['@deepseek-ai/dsh-latest-reminder', LatestReminder],
    ['@deepseek-ai/dsh-progress-updates', ProgressUpdates],
    ['@deepseek-ai/dsh-tool-registry-ptc', PtcRegistry],
    ['@deepseek-ai/dsh-working-directory-context', WorkingDirectoryContext],
    ['@deepseek-ai/dsh-tool-web', ToolWeb],
    ['@deepseek-ai/dsh-compaction-basic', CompactionBasic],
    ['@deepseek-ai/dsh-command-compact', CommandCompact],
    ['@deepseek-ai/dsh-tui-app/chat-policy', ChatPolicy],
  ])
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as never
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(join(dir, 'cordis.yml')).href } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) {
    const settled = await entry.fiber?.settle()
    if (settled?.state === FiberState.FAILED) throw settled.reason
  }
  expect(ctx.get('agentPresets')).toBeDefined()
  const adapter = new MockAdapter([textResponse('chat answer'), textResponse('standard answer')])
  ctx.llm.registerAdapter(['mock'], adapter)
  return { ctx, adapter }
}

/** Create an Agent through the same registry mount the terminal session host uses. */
async function create(ctx: Context, preset?: string) {
  const host = sessionHost(ctx, {
    agents: ctx.agents,
    defaultModel: ctx.agentDefaultModel,
    sessionData: ctx.sessionData,
    sessions: ctx.sessions,
  }, process.cwd(), { btwTools: [...BTW_TOOLS], btwSandboxedTools: [...BTW_SANDBOXED_TOOLS] })
  const created = await host.create()
  if (preset !== undefined && preset !== ctx.agentPresets.defaultId) await ctx.agentPresets.select(created.agent, preset)
  return created.agent
}

/** Supply the cold-history read the terminal host uses for resume and fork. */
function provideSessionQuery(ctx: Context): void {
  ctx.provide('sessionQuery', {
    observeSession: async (target: SessionId) => {
      const handle = await ctx.sessionPersistence.open(target, 'read')
      const result = await handle.read()
      const header = handle.header
      await handle.close()
      return {
        ...observedCut(result.events, {
          header,
          persistedEventCount: SessionLogOffset(result.events.length),
        }),
        [Symbol.dispose]: () => {},
      }
    },
  } as never)
}

describe('TUI agent presets through the Loader', () => {
  it('opens in Agent Mode with terminal bindings behind run_code', async () => {
    const { ctx, adapter } = await boot()
    ctx.tools.register(defineTool({
      name: 'team_task_list', description: 'List team tasks.', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: () => Promise.resolve('tasks'),
    }))
    const agent = await create(ctx)
    expect(agent.session.header.agentPreset).toBe('ptc')
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    const request = adapter.requests[0]
    expect(request?.tools?.map(tool => tool.name)).toEqual(['run_code'])
    const prompt = JSON.stringify(request?.messages)
    expect(prompt).toContain('team_task_list')
    expect(prompt).toContain('Send the user a 1–2 sentence update')
    const result = await executeModelToolFixture(ctx, {
      agent, callId: ToolCallId('direct'), name: 'team_task_list', arguments: {}, signal: new AbortController().signal,
    })
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'UNKNOWN_TOOL' } } })
  })

  it('lists all terminal presets and gives chat the upstream persona, reminder, and only web tools', async () => {
    const { ctx, adapter } = await boot()
    expect((await ctx.agentPresets.list()).map(row => row.id)).toEqual(['ptc', 'standard', 'chat'])
    const agent = await create(ctx, 'chat')
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    const request = adapter.requests[0]
    // The prompt registry sorts tool declarations, so the exact chat set reads alphabetically.
    expect(request?.tools?.map(tool => tool.name)).toEqual(['web_fetch', 'web_search'])
    expect(request?.messages.filter(message => message.role === 'system').map(message => message.content)).toEqual([
      [{ type: 'text', text: '该助手为DeepSeek，由深度求索公司创造。' }],
    ])
    expect(JSON.stringify(request?.messages)).not.toContain('Current working directory:')
    expect(agent.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.source.kind === 'latest-reminder')).toBe(true)
  })

  it('keeps standard on the existing global TUI tool composition', async () => {
    const { ctx } = await boot()
    ctx.tools.register(defineTool({
      name: 'read', description: 'Existing terminal read tool.', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: () => Promise.resolve('read'),
    }))
    const agent = await create(ctx, 'standard')
    expect(ctx.tools.getAll(agent).map(tool => tool.name)).toContain('read')
    const assembly = await ctx.systemPrompt.assemble({ agent, scope: agent })
    expect(assembly.contexts.map(context => context.name)).toContain('working-directory:current')
    const prompt = renderPrompt(assembly)
    expect(prompt).toContain('You are a coding agent powered by the mock model')
    expect(prompt).toContain('Send the user a 1–2 sentence update before starting and at natural checkpoints')
  })

  it('refuses a direct non-web execution after chat is selected, including a later registration', async () => {
    const { ctx } = await boot()
    const agent = await create(ctx, 'chat')
    ctx.tools.register(defineTool({
      name: 'later_write', description: 'A tool registered after preset activation.', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: () => Promise.resolve('must not run'),
    }))
    const result = await executeModelToolFixture(ctx, {
      agent, callId: ToolCallId('denied'), name: 'later_write', arguments: {}, signal: new AbortController().signal,
    })
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'UNKNOWN_TOOL' } } })
  })

  it.each(['standard', 'chat', 'ptc'])('restores the recorded %s preset on resume and fork', async (preset) => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-tui-preset-persistence-'))
    tempDirs.push(root)
    const first = await boot(root)
    const agent = await create(first.ctx, preset)
    const id = agent.session.id
    await first.ctx.sessions.flush(agent.session)
    agent.session.append('turn/start', { turn: 1 })
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await first.ctx.sessions.flush(agent.session)
    provideSessionQuery(first.ctx)
    const host = sessionHost(first.ctx, {
      agents: first.ctx.agents,
      defaultModel: first.ctx.agentDefaultModel,
      sessionData: first.ctx.sessionData,
      sessions: first.ctx.sessions,
    }, process.cwd(), { btwTools: [...BTW_TOOLS], btwSandboxedTools: [...BTW_SANDBOXED_TOOLS] })
    const forked = await host.fork(id)
    const forkId = forked.agent.session.id
    await first.ctx.sessions.flush(forked.agent.session)
    await first.ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(first.ctx), 1)

    const resumedTree = await boot(root)
    provideSessionQuery(resumedTree.ctx)
    const resumedHost = sessionHost(resumedTree.ctx, {
      agents: resumedTree.ctx.agents,
      defaultModel: resumedTree.ctx.agentDefaultModel,
      sessionData: resumedTree.ctx.sessionData,
      sessions: resumedTree.ctx.sessions,
    }, process.cwd(), { btwTools: [...BTW_TOOLS], btwSandboxedTools: [...BTW_SANDBOXED_TOOLS] })
    const resumed = await resumedHost.resume(id)
    expect(resumedTree.ctx.agentPresets.composedPreset(resumed.agent.ctx)).toBe(preset)
    const restoredFork = await resumedHost.resume(forkId)
    expect(restoredFork.agent.session.header.agentPreset).toBe(preset)
    expect(resumedTree.ctx.agentPresets.composedPreset(restoredFork.agent.ctx)).toBe(preset)
  })
})
