/** The runner plugin: Agent creation or resume, the quit flow, and failure reporting. */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, FiberState } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { Container } from '@earendil-works/pi-tui'
import { createScope } from '@deepseek-ai/dsh-scope'
import * as ChatPolicy from '../src/chat-policy.ts'
import AgentRegistry, {
  AgentModel,
  assembleContextFor,
  modelSelectionProjectionDefinition,
  type Agent,
  type AgentHandle,
  type AgentStartRequest,
  type CreateAgentOptions,
  type ResumeAgentOptions,
} from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import AgentDefaultModelConfig from '@deepseek-ai/dsh-agent-default-model'
import { createInboxStub, createLiveSession, MemorySessionDataService, mountAgentLoopTestDependencies, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import PermissionPresetService, { AUTO_PRESET, CUSTOM_PRESET } from '@deepseek-ai/dsh-permission-presets'
import { buildSessionHeader, SessionId, SessionLogOffset, SessionSeq, type EpochHeader, type Session, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionData, SessionDataCreateOptions } from '@deepseek-ai/dsh-session-data'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { readColdSessionLog } from '@deepseek-ai/dsh-session-query'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import AgentPresetRegistry from '@deepseek-ai/dsh-agent-preset-registry'
import { defineTool } from '@deepseek-ai/dsh-tools'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
import { BTW_SANDBOXED_TOOLS, BTW_TOOLS } from '../src/btw.ts'
import { Config, apply, sessionHost } from '../src/index.ts'
import { internals } from '../src/internals.ts'
import { DISABLE_MOUSE, ENABLE_MOUSE } from '../src/pointer.ts'
import { FakeTerminal, KEY } from './bench.ts'
import { GuardedMainScreen } from '../src/screen.ts'
import { observedCut } from './observation-stub.ts'

let capturedHighlightChanged: (() => void) | undefined

vi.mock('../src/highlight.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/highlight.ts')>()
  return {
    ...actual,
    SyntaxHighlighter: class extends actual.SyntaxHighlighter {
      constructor(options: ConstructorParameters<typeof actual.SyntaxHighlighter>[0]) {
        capturedHighlightChanged = options.changed
        super(options)
      }
    },
  }
})

const originalInternals = { ...internals }
afterEach(() => {
  Object.assign(internals, originalInternals)
  capturedHighlightChanged = undefined
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

/**
 * One Session the scripted factory was asked to start: an empty one, or one
 * built on seeded data with the inputs that data was created from.
 */
interface CreatedAgent {
  sessionId: SessionId
  /** Requested metadata, or the header fields of the seeded data the factory received. */
  meta?: CreateAgentOptions['meta'] | {
    [Key in 'cwd' | 'parentSession' | 'agentPreset' | 'origin' | 'isSeeded']?: SessionHeader[Key] | undefined
  }
  agentOptions?: AgentStartRequest['agentOptions']
  seed?: readonly SessionEvent[] | undefined
  inheritedEventCount?: SessionLogOffset | undefined
  parentSource?: SessionDataCreateOptions['parentSource']
}

interface Observed {
  terminal: FakeTerminal
  err: string
  exits: number[]
  order: string[]
  created: CreatedAgent[]
  resumed: ResumeAgentOptions[]
  cancels: number
  /** The listeners registered per process signal, as `internals.onSignal` hands them out. */
  signals: Map<string, Set<() => void>>
  /** How often the runner asked for stream errors to be swallowed. */
  swallowed: number
  /** What the Agent's `whenIdle` waits on; a test sets it after startup, because binding awaits it once. */
  idle: Promise<void> | undefined
}

/** Mount a real two-preset roster around the runner's scripted Agent factory. */
async function mountPresetRoster(ctx: Context): Promise<void> {
  await ctx.use(Loader)
  ctx.loader.builtins.chatPolicy = ChatPolicy
  await ctx.use(ToolRuntime)
  ctx.tools.setRoot(new NativeToolRegistry())
  for (const name of ['web_search', 'web_fetch', 'read', 'bash']) {
    ctx.tools.register(defineTool({
      name,
      description: `Fixture ${name}.`,
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: () => Promise.resolve(`ran:${name}`),
    }))
  }
  await ctx.use(AgentPresetRegistry, { default: 'standard' })
  expect(ctx.get('agentPresets')).toBeDefined()
  for (const id of ['standard', 'chat']) {
    await ctx.use({
      inject: ['agentPresets'],
      async* apply(owner: Context) {
        yield await owner.agentPresets.register({
          id,
          plugins: id === 'chat' ? [{ id: 'tui-chat-policy', name: 'cordis:chatPolicy' }] : [],
        })
      },
    })
  }
}

/** Mount the real registries around a scripted Agent factory and capture the process effects. */
async function bench(
  options: {
    history?: SessionEvent[]
    failCreate?: boolean
    noPersistence?: boolean
    observed?: SessionEvent[]
    /** The stored prefix length a cold read of `observed` reports; a live observation omits it. */
    persistedEventCount?: number
    /** The directory the composed working-directory service reports for every session; none is mounted when omitted. */
    workingDirectory?: string
    resumeHeader?: EpochHeader
    resumeCwd?: string
    /** Jobs the registry stub lists for every session; no registry is composed when omitted. */
    jobs?: readonly object[]
    /** Runs after each recorded exit request; a throw makes the launcher's exit request fail. */
    onExit?: (code: number) => void
    /** Optional hook invoked after makeAgent opens a handle, before returning it. */
    afterOpen?: (operation: 'create' | 'resume', id: SessionId) => Promise<void>
    /** Optional wrapper around each opened AgentHandle before returning it. */
    wrapHandle?: (operation: 'create' | 'resume', handle: AgentHandle, meta?: CreatedAgent['meta']) => AgentHandle
  } = {},
): Promise<{ ctx: Context; observed: Observed }> {
  const ctx = new Context()
  // What each seeded Session's data was created from, which the data itself does not report.
  const creations = new Map<SessionId, SessionDataCreateOptions>()
  await ctx.use(class extends MemorySessionDataService {
    protected override createData(header: SessionHeader, creation: SessionDataCreateOptions): Promise<SessionData> {
      creations.set(header.id, { ...creation, ...creation.seed === undefined ? {} : { seed: [...creation.seed] } })
      return super.createData(header, creation)
    }
  })
  await ctx.use(SessionStore)
  await ctx.use(SessionProjectionRegistry)
  // The AgentLoop registers this projection in production; the scripted factory
  // reads the same durable route through a real AgentModel.
  const modelProjection = await ctx.sessionProjections.register(modelSelectionProjectionDefinition)
  await ctx.use(AgentRegistry)
  await ctx.use(AgentDefaultModelConfig, { provider: 'test-provider', model: 'test-model' })
  await ctx.use(SystemPrompt)
  ctx.systemPrompt.variable('provider', context => context.modelSelection?.provider ?? context.agent?.options.provider)
  ctx.systemPrompt.variable('model', context => context.modelSelection?.model ?? context.agent?.options.model)
  const terminal = new FakeTerminal()
  const observed: Observed = {
    terminal, err: '', exits: [], order: [], created: [], resumed: [], cancels: 0, signals: new Map(), swallowed: 0, idle: undefined,
  }
  /** Publish a Session over data the runner created, in the order the agent loop does. */
  const publishData = async (data: SessionData): Promise<Session> => {
    const session = ctx.sessions.prepare(data, { mode: 'create' })
    await data.flush()
    const leave = ctx.sessions.enter(session)
    ctx.sessions.announce(session)
    ctx.effect(() => async () => {
      await data.close()
      leave()
    })
    return session
  }
  const makeAgent = async (
    ownerCtx: Context,
    id: SessionId,
    setup: CreateAgentOptions['setup'],
    meta?: CreateAgentOptions['meta'],
    seed?: readonly SessionEvent[],
    agentOptions?: CreateAgentOptions['agentOptions'],
    inheritedEventCount?: SessionLogOffset,
    data?: SessionData,
  ): Promise<AgentHandle> => {
    const openLiveSession = (): Promise<Session> => createLiveSession(ctx, {
      id,
      ...meta === undefined ? {} : { meta },
      ...seed === undefined ? {} : { seed, inheritedEventCount: inheritedEventCount ?? SessionLogOffset(seed.length) },
    })
    const session = await (data === undefined ? openLiveSession() : publishData(data))
    if (options.resumeHeader !== undefined && String(id) === 'session-old') {
      session.append('request/header', { header: options.resumeHeader, reason: 'initial' })
    }
    // A live Agent's inbox is the durable fold of every splice in its log, a seed's included.
    const inbox = createInboxStub()
    for (const event of seed ?? []) {
      if (event.type === 'agent/inbox/spliced') {
        inbox.splice(event.data.target, event.data.start, event.data.removedCount ?? 0, [...event.data.inserted])
      }
    }
    // A child created without a route has none, so its model falls back to the launch default.
    const resolvedOptions = agentOptions === undefined ? {} : {
      provider: agentOptions.provider ?? 'test-provider',
      model: agentOptions.model ?? 'test-model',
      ...agentOptions.reasoningEffort === undefined ? {} : { reasoningEffort: agentOptions.reasoningEffort },
    }
    // The loop makes the Agent itself its scope key; prompt and tool
    // registrations through agent.ctx must resolve for assemblies and lookups
    // keyed by that same Agent.
    const scoped = { ctx: ownerCtx }
    const agent: Agent = {
      id: session.id,
      options: resolvedOptions,
      session,
      model: new AgentModel(() => modelProjection.stateOf(session), session, resolvedOptions),
      inbox,
      status: 'idle',
      get ctx() { return scoped.ctx },
      cancel: () => { observed.cancels += 1; observed.order.push('cancel') },
      runMaintenance: () => Promise.reject(new Error('not used')),
      send: () => {},
      followup: () => { observed.order.push('followup') },
      steer: () => {},
      inject: () => {},
      wake: () => {},
      whenIdle: () => observed.idle ?? Promise.resolve(),
    }
    const scope = createScope(ownerCtx, agent)
    scoped.ctx = scope.ctx
    await setup?.(scope.ctx, agent)
    await registerTestAgent(ctx, agent)
    return { agent, dispose: async () => { observed.order.push('dispose'); await scope.dispose() } }
  }
  ctx.agents.setFactory({
    start(ownerCtx, request) {
      const { setup, agentOptions } = request
      if (request.kind === 'resume') {
        const { sessionId } = request
        observed.resumed.push({
          resumeSessionId: sessionId,
          ...agentOptions === undefined ? {} : { agentOptions },
        })
        observed.order.push(`resume:${sessionId}`)
        const open = async (): Promise<AgentHandle> => {
          const handle = await makeAgent(
            ownerCtx,
            sessionId,
            setup,
            options.resumeCwd === undefined ? undefined : { cwd: options.resumeCwd },
            options.history,
            agentOptions,
            // A resumed Session replays its stored log as its own events, not as
            // an inherited fork prefix.
            SessionLogOffset(0),
          )
          await options.afterOpen?.('resume', sessionId)
          if (options.wrapHandle === undefined) return handle
          const resumedMeta = options.resumeCwd === undefined ? undefined : { cwd: options.resumeCwd }
          return options.wrapHandle('resume', handle, resumedMeta)
        }
        return open()
      }
      const data = request.kind === 'data' ? request.data : undefined
      const sessionId = request.kind === 'data' ? request.data.header.id : request.sessionId
      const creation = data === undefined ? undefined : creations.get(sessionId)
      let meta: CreatedAgent['meta']
      if (request.kind === 'create') {
        meta = request.meta
      } else {
        const { cwd, parentSession, agentPreset, origin, isSeeded } = request.data.header
        meta = { cwd, parentSession, agentPreset, origin, isSeeded }
      }
      observed.created.push({
        sessionId,
        meta,
        agentOptions,
        seed: creation?.seed,
        inheritedEventCount: creation?.inheritedEventCount,
        parentSource: creation?.parentSource,
      })
      if (options.failCreate === true) return Promise.reject(new Error('factory refused'))
      const open = async (): Promise<AgentHandle> => {
        const handle = await makeAgent(
          ownerCtx,
          sessionId,
          setup,
          request.kind === 'create' ? request.meta : undefined,
          creation?.seed,
          agentOptions,
          creation?.inheritedEventCount,
          data,
        )
        await options.afterOpen?.('create', sessionId)
        return options.wrapHandle === undefined ? handle : options.wrapHandle('create', handle, meta)
      }
      return open()
    },
  })
  if (options.noPersistence !== true) {
    const history = options.history ?? []
    ctx.provide('sessionPersistence', {
      open: (id: SessionId, access: string) => {
        observed.order.push(`open:${id}:${access}`)
        return Promise.resolve({
          read: (offset: number, length: number) => Promise.resolve({ eventState: 'complete', events: history.slice(offset, offset + length) }),
          [Symbol.asyncDispose]: () => { observed.order.push('close'); return Promise.resolve() },
        })
      },
    } as never)
  }
  if (options.observed !== undefined || options.history !== undefined) {
    ctx.provide('sessionQuery', {
      observeSession: (id: SessionId) => {
        observed.order.push(`observe:${id}`)
        const events = String(id) === 'session-old'
          ? (options.history ?? [])
          : (options.observed ?? [])
        const stored = options.persistedEventCount === undefined
          ? {}
          : { persistedEventCount: SessionLogOffset(options.persistedEventCount) }
        return Promise.resolve({
          ...observedCut(events, { header: { id, cwd: process.cwd(), createdAt: 0 }, ...stored }),
          [Symbol.dispose]: () => { observed.order.push('release-observation') },
        })
      },
      listSessions: () => Promise.resolve([{ header: { id: 'session-old', createdAt: 1 } }]),
    } as never)
  }
  ctx.on('session/flush', () => { observed.order.push('flush') })
  if (options.workingDirectory !== undefined) {
    const directory = options.workingDirectory
    ctx.provide('workingDirectory', { get: () => directory } as never)
  }
  if (options.jobs !== undefined) {
    const jobs = options.jobs
    ctx.provide('jobs', { list: () => jobs, events: { subscribe: () => () => {} } } as never)
  }
  internals.onSignal = (signal, handler) => {
    const handlers = observed.signals.get(signal) ?? new Set()
    observed.signals.set(signal, handlers)
    handlers.add(handler)
    return () => { handlers.delete(handler) }
  }
  internals.swallowStreamErrors = () => { observed.swallowed += 1 }
  internals.createTerminal = () => terminal
  internals.releaseInput = () => { observed.order.push('release') }
  internals.stderr = { write: (chunk: string) => { observed.err += chunk; return true } }
  internals.color = false
  internals.canOpenUrl = () => false
  internals.openUrl = () => Promise.resolve()
  ctx.provide('appExit', (code: number) => {
    observed.order.push(`exit:${String(code)}`)
    observed.exits.push(code)
    options.onExit?.(code)
  })
  return { ctx, observed }
}

function typeLine(terminal: FakeTerminal, text: string): void {
  for (const char of text) terminal.type(char)
  terminal.type(KEY.enter)
}

async function settled(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 40))
}

/**
 * The validated config of one run, with every field a spec does not exercise
 * at the value the schema defaults it to.
 * @param overrides - the fields this spec drives.
 * @returns the config `apply` is mounted with.
 */
function config(overrides: Partial<Config> = {}): Config {
  return { ...Config({}), ...overrides }
}

describe('tui runner', () => {
  it.each(['create', 'resume'])('disposes the opened Agent when workspace attachment fails during %s', async (operation) => {
    const { ctx, observed } = await bench({ resumeCwd: process.cwd(), history: [] })
    ctx.provide('workspaceRegistry', {
      resolveBySession: () => undefined,
      resolveByPath: () => Promise.resolve(undefined),
      create: () => Promise.resolve({ attachSession: () => Promise.reject(new Error('workspace offline')) }),
    } as never)
    apply(ctx, config(operation === 'create' ? {} : { resume: 'session-old' }))
    await vi.waitFor(() => { expect(observed.exits).toEqual([1]) })
    expect(observed.order.slice(-2)).toEqual(['dispose', 'exit:1'])
    expect(observed.err).toContain('workspace offline')
    expect(observed.terminal.started).toBe(false)
  })

  it('mounts the default preset on legacy resume and persists the chosen theme', async () => {
    const { ctx, observed } = await bench({ history: [] })
    await mountPresetRoster(ctx)
    const mutate = vi.fn().mockResolvedValue(undefined)
    ctx.provide('settings', { describe: () => [{ ns: 'tui-app', revision: 3 }], mutate } as never)
    apply(ctx, config({ resume: 'session-old' }))
    await vi.waitFor(() => { expect(observed.terminal.started).toBe(true) })
    try {
      const agent = ctx.agents.get('session-old' as SessionId)!
      expect(ctx.agentPresets.composedPreset(agent.ctx)).toBe('standard')
      typeLine(observed.terminal, '/theme gruvbox-dark')
      await vi.waitFor(() => {
        expect(mutate).toHaveBeenCalledWith('tui-app', [
          { op: 'set', path: ['theme'], value: { preset: 'gruvbox-dark', colors: {} } },
        ], 3)
      })
    } finally {
      observed.terminal.type(KEY.ctrlD)
      await vi.waitFor(() => { expect(observed.exits).toEqual([0]) })
    }
  })

  it('refuses to mount without the launcher exit request', () => {
    const ctx = new Context()
    expect(() => { apply(ctx, config()) }).toThrow('ctx.appExit')
  })

  it('creates a fresh Agent with the default model, submits the prompt, and quits through flush and dispose', async () => {
    const { ctx, observed } = await bench()
    apply(ctx, config({ prompt: 'first' }))
    await settled()
    expect(observed.created).toHaveLength(1)
    expect(observed.created[0]?.meta).toEqual({ cwd: process.cwd() })
    expect(observed.created[0]?.agentOptions).toEqual({ provider: 'test-provider', model: 'test-model' })
    expect(observed.terminal.started).toBe(true)
    expect(observed.order).toEqual(['followup'])
    expect(observed.terminal.text()).toContain('❯ first')
    observed.terminal.type(KEY.ctrlD)
    await settled()
    expect(observed.order).toEqual(['followup', 'release', 'cancel', 'flush', 'dispose', 'exit:0'])
    expect(observed.err).toMatch(/^dsh: session session-[\w-]+ saved; resume with: dsh --profile tui --resume session-[\w-]+\n$/u)
    expect(observed.terminal.stopped).toBe(true)
  })

  it('mounts the default preset for new Agents and recomposes a fork from its recorded selection', async () => {
    const { ctx, observed } = await bench({ observed: [
      { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
      { type: 'agent-preset/selected', seq: 1, time: 1, data: { agentPreset: 'chat' } },
      { type: 'turn/end', seq: 2, time: 1, data: { turn: 1, reason: { kind: 'completed' } } },
    ] as SessionEvent[] })
    await mountPresetRoster(ctx)
    apply(ctx, config())
    await settled()
    const first = observed.created[0]?.sessionId
    const agent = first === undefined ? undefined : ctx.agents.get(first)
    expect(agent?.session.header.agentPreset).toBe('standard')
    expect(agent?.ctx.get('agentPresets')?.composedPreset(agent.ctx)).toBe('standard')

    typeLine(observed.terminal, '/fork')
    await settled()
    const fork = observed.created[1]
    expect(fork?.meta?.agentPreset).toBe('chat')
    const forked = fork === undefined ? undefined : ctx.agents.get(fork.sessionId)
    expect(forked?.ctx.get('agentPresets')?.composedPreset(forked.ctx)).toBe('chat')
  })

  it('mounts the latest recorded preset on resume instead of the creation header', async () => {
    const { ctx } = await bench({ history: [
      { type: 'agent-preset/selected', seq: 0, time: 1, data: { agentPreset: 'chat' } },
    ] as SessionEvent[], resumeHeader: { config: { provider: 'logged', model: 'logged-model' } } })
    await mountPresetRoster(ctx)
    apply(ctx, config({ resume: 'session-old' }))
    await settled()
    const agent = ctx.agents.get('session-old' as SessionId)
    expect(agent?.ctx.get('agentPresets')?.composedPreset(agent.ctx)).toBe('chat')
  })

  it('denies a non-chat tool at direct executor dispatch and keeps web tools callable', async () => {
    const { ctx, observed } = await bench()
    await mountPresetRoster(ctx)
    apply(ctx, config())
    await settled()
    const id = observed.created[0]?.sessionId
    const agent = id === undefined ? undefined : ctx.agents.get(id)
    if (agent === undefined) throw new Error('the runner published no agent')
    await ctx.agentPresets.select(agent, 'chat')
    const signal = new AbortController().signal
    const call = (name: string) => executeModelToolFixture(ctx, {
      agent, callId: ToolCallId(`call-${name}`), name, arguments: {}, signal,
    })
    expect(await call('web_search')).toMatchObject({ isError: false, value: 'ran:web_search' })
    expect(await call('read')).toMatchObject({
      isError: true,
      error: { info: { code: 'UNKNOWN_TOOL' } },
    })
  })

  it('names the work it stops before the resume hint, which comes last', async () => {
    const running = { id: 'bash-1', kind: 'bash', label: 'sleep 300', status: 'running', startedAt: 1, output: { total: 0, earliest: 0 } }
    const { ctx, observed } = await bench({ jobs: [running] })
    apply(ctx, config())
    await settled()
    observed.terminal.type(KEY.ctrlD)
    await settled()
    const lines = observed.err.trimEnd().split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe('dsh: stopping 1 background job (Ctrl+C to force)')
    expect(lines[1]).toContain('saved; resume with')
    expect(observed.exits).toEqual([0])
  })

  it('gives up waiting at quitGraceMs, says what may still run, and exits 1 without a hint', async () => {
    const running = { id: 'bash-1', kind: 'bash', label: 'sleep 300', status: 'running', startedAt: 1, output: { total: 0, earliest: 0 } }
    const { ctx, observed } = await bench({ jobs: [running] })
    apply(ctx, config({ quitGraceMs: 3000 }))
    await settled()
    observed.idle = new Promise(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    observed.terminal.type(KEY.ctrlD)
    await vi.advanceTimersByTimeAsync(3000)
    expect(observed.err).toContain('dsh: stopping 1 background job (Ctrl+C to force)\n')
    expect(observed.err).toContain('dsh: still stopping 1 background job (Ctrl+C to force)\n')
    expect(observed.err).toContain('dsh: gave up waiting after 3s; 1 background job may still be running\n')
    expect(observed.err).not.toContain('saved; resume with')
    expect(observed.exits).toEqual([1])
  })

  it('reports an exit request that fails and asks again for a failing exit', async () => {
    let refused = false
    const { ctx, observed } = await bench({
      onExit: () => {
        if (refused) return
        refused = true
        throw new Error('exit refused')
      },
    })
    apply(ctx, config())
    await settled()
    observed.terminal.type(KEY.ctrlD)
    await settled()
    expect(observed.err).toContain('dsh: exit refused')
    expect(observed.exits).toEqual([0, 1])
  })

  it('ends the wait at once on SIGINT, names the work counted at that moment, and removes its listener', async () => {
    const running = { id: 'bash-1', kind: 'bash', label: 'sleep 300', status: 'running', startedAt: 1, output: { total: 0, earliest: 0 } }
    const { ctx, observed } = await bench({ jobs: [running] })
    apply(ctx, config())
    await settled()
    observed.idle = new Promise(() => {})
    expect(observed.signals.get('SIGINT')?.size ?? 0).toBe(0)
    observed.terminal.type(KEY.ctrlD)
    await settled()
    expect(observed.exits).toEqual([])
    const [interrupt] = [...observed.signals.get('SIGINT') ?? []]
    interrupt?.()
    await settled()
    expect(observed.err).toBe(
      'dsh: stopping 1 background job (Ctrl+C to force)\n'
      + 'dsh: forcing exit; 1 background job may still be running\n',
    )
    expect(observed.exits).toEqual([130])
    expect(observed.signals.get('SIGINT')?.size).toBe(0)
  })

  it('quits on SIGHUP with exit code 129 even when the terminal can no longer be written to', async () => {
    const { ctx, observed } = await bench()
    apply(ctx, config())
    await settled()
    const { terminal } = observed
    terminal.write = () => { throw new Error('terminal closed') }
    terminal.stop = () => { throw new Error('terminal closed') }
    const [hangup] = [...observed.signals.get('SIGHUP') ?? []]
    hangup?.()
    await settled()
    expect(observed.swallowed).toBe(1)
    expect(observed.exits).toEqual([129])
    expect(observed.order).toContain('cancel')
    expect(observed.order).toContain('dispose')
  })

  it('reports a hangup that cannot even release the terminal input, and removes the SIGHUP listener with the plugin', async () => {
    const { ctx, observed } = await bench()
    internals.releaseInput = () => { throw new Error('input gone') }
    apply(ctx, config())
    await settled()
    const [hangup] = [...observed.signals.get('SIGHUP') ?? []]
    hangup?.()
    await settled()
    expect(observed.err).toContain('dsh: input gone')
    expect(observed.exits).toEqual([1])
    expect(observed.signals.get('SIGHUP')?.size).toBe(1)
    await ctx.fiber.dispose()
    expect(observed.signals.get('SIGHUP')?.size).toBe(0)
  })

  it('turns the terminal\'s mouse reports on for the run only when mouse is set', async () => {
    const quiet = await bench()
    apply(quiet.ctx, config())
    await settled()
    expect(quiet.observed.terminal.written).not.toContain(ENABLE_MOUSE)
    quiet.observed.terminal.type(KEY.ctrlD)
    await settled()
    const { ctx, observed } = await bench()
    apply(ctx, config({ mouse: true }))
    await settled()
    expect(observed.terminal.written).toContain(ENABLE_MOUSE)
    observed.terminal.type(KEY.ctrlD)
    await settled()
    expect(observed.terminal.written.indexOf(DISABLE_MOUSE)).toBeGreaterThan(observed.terminal.written.indexOf(ENABLE_MOUSE))
    expect(observed.order.at(-1)).toBe('exit:0')
  })

  it('drives the live counter from a real interval and clears it on quit', async () => {
    const { ctx, observed } = await bench()
    apply(ctx, config({ liveRefreshMs: 120 }))
    await settled()
    const id = observed.created[0]?.sessionId
    if (id === undefined) throw new Error('the runner created no session')
    const session = ctx.agents.get(id)?.session
    if (session === undefined) throw new Error(`no live agent for ${id}`)
    // A running turn arms the interval, which is the only production caller
    // of the tick source; quitting disposes its effect.
    session.append('turn/start', { turn: 1 })
    await settled()
    expect(observed.terminal.text()).toContain('turn 0s')
    observed.terminal.type(KEY.ctrlD)
    await settled()
    expect(observed.order).toEqual(['release', 'cancel', 'flush', 'dispose', 'exit:0'])
  })

  it('resumes a persisted session from the Agent session after the write-handle load', async () => {
    const history: SessionEvent[] = Array.from({ length: 300 }, (_, seq) => ({
      type: 'user/message',
      seq,
      time: 1,
      surfaceOp: 'append',
      data: createUserMessage({ content: [{ type: 'text', text: `prompt ${String(seq)}` }], source: { kind: 'user' } }),
    })) as never[]
    const { ctx, observed } = await bench({ history })
    apply(ctx, config({ resume: 'session-old' }))
    await settled()
    expect(observed.order).toEqual(['resume:session-old', 'observe:session-old', 'release-observation'])
    expect(observed.resumed.map(options => options.resumeSessionId)).toEqual(['session-old'])
    expect(observed.created).toHaveLength(0)
    expect(observed.terminal.text()).toContain('❯ prompt 0')
    expect(observed.terminal.text()).toContain('❯ prompt 299')
    expect(observed.exits).toEqual([])
  })

  it('draws interrupted-turn closers that resume appended after the write-handle read', async () => {
    const history: SessionEvent[] = [
      { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: 1,
        time: 1,
        surfaceOp: 'append',
        data: createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }),
      },
      { type: 'turn/end', seq: 2, time: 1, data: { turn: 1, reason: { kind: 'interrupted' } } },
    ] as never[]
    const { ctx, observed } = await bench({ history })
    apply(ctx, config({ resume: 'session-old' }))
    await settled()
    expect(observed.order[0]).toBe('resume:session-old')
    expect(observed.terminal.text()).toContain('❯ hello')
    expect(observed.terminal.text()).toContain('turn was interrupted by an earlier process exit')
  })

  it('resumes with the launch route as its fallback and the projection\'s logged route for assembly', async () => {
    const { ctx, observed } = await bench({
      history: [],
      resumeHeader: { config: { provider: 'logged', model: 'logged-model' } },
    })
    apply(ctx, config({ resume: 'session-old' }))
    await settled()
    expect(observed.resumed[0]?.agentOptions).toEqual({ provider: 'test-provider', model: 'test-model' })
    const agent = ctx.agents.get('session-old' as SessionId)
    if (agent === undefined) throw new Error('resume published no agent')
    // The loop assembles the next step with the route `agent.model.current()`
    // resolves, which replays the recorded header over the launch fallback.
    const selection = agent.model.current()
    if (selection === undefined) throw new Error('resume resolved no route')
    expect(selection).toEqual({ provider: 'logged', model: 'logged-model' })
    agent.ctx.get('systemPrompt')!.section({ name: 'resume-model-check', order: 0, text: 'You run {{model}}' })
    const assembly = await agent.ctx.get('systemPrompt')!.assemble({ ...assembleContextFor(agent), modelSelection: selection })
    expect(assembly.variables).toMatchObject({ provider: 'logged', model: 'logged-model' })
    expect(renderPrompt(assembly)).toContain('You run logged-model')
  })

  it('resumes with the launch default when the log has no request header', async () => {
    const { ctx, observed } = await bench({ history: [] })
    apply(ctx, config({ resume: 'session-old' }))
    await settled()
    expect(observed.resumed[0]?.agentOptions).toEqual({ provider: 'test-provider', model: 'test-model' })
    const agent = ctx.agents.get('session-old' as SessionId)
    if (agent === undefined) throw new Error('resume published no agent')
    const selection = agent.model.current()
    if (selection === undefined) throw new Error('resume resolved no route')
    expect(selection).toEqual({ provider: 'test-provider', model: 'test-model' })
    agent.ctx.get('systemPrompt')!.section({ name: 'resume-model-check', order: 0, text: 'You run {{model}}' })
    const assembly = await agent.ctx.get('systemPrompt')!.assemble({ ...assembleContextFor(agent), modelSelection: selection })
    expect(assembly.variables).toMatchObject({ provider: 'test-provider', model: 'test-model' })
    expect(renderPrompt(assembly)).toContain('You run test-model')
  })

  it('fails loud when --resume has no query engine', async () => {
    const { ctx, observed } = await bench()
    apply(ctx, config({ resume: 'session-old' }))
    await settled()
    expect(observed.err).toContain('resuming a session needs a composed session query engine')
    expect(observed.exits).toEqual([1])
  })

  it('forks at the last completed turn, resumes through the picker, and starts new sessions from the terminal', async () => {
    const at = (type: string, seq: number, data: unknown): SessionEvent => ({ type, seq, time: 1, data }) as never
    const events = [
      at('turn/start', 0, { turn: 1 }),
      at('turn/end', 1, { turn: 1, reason: { kind: 'completed' } }),
      at('session/title', 2, { title: 'T', messageSeqs: [], source: { kind: 'user' } }),
      at('turn/start', 3, { turn: 2 }),
    ]
    const { ctx, observed } = await bench({ observed: events })
    apply(ctx, config())
    await settled()
    const first = observed.created[0]?.sessionId
    typeLine(observed.terminal, '/fork')
    await settled()
    expect(observed.order).toEqual([`observe:${String(first)}`, 'release-observation', 'dispose'])
    const fork = observed.created[1]
    expect(fork?.seed).toEqual(events.slice(0, 3))
    expect(fork?.inheritedEventCount).toBe(3)
    expect(fork?.parentSource).toEqual({ sessionId: first, endSeq: 3 })
    expect(fork?.meta).toEqual({ cwd: process.cwd(), parentSession: first, isSeeded: true })
    expect(observed.terminal.text()).toContain('forked: session session-')
    typeLine(observed.terminal, '/new')
    await settled()
    expect(observed.created).toHaveLength(3)
    expect(observed.created[2]?.meta).toEqual({ cwd: process.cwd() })
    typeLine(observed.terminal, '/resume')
    await settled()
    observed.terminal.type(KEY.enter)
    await settled()
    expect(observed.resumed.map(options => options.resumeSessionId)).toEqual(['session-old'])
    expect(observed.order.slice(-4)).toEqual(['resume:session-old', 'observe:session-old', 'release-observation', 'dispose'])
    observed.terminal.type(KEY.ctrlD)
    await settled()
    expect(observed.err).toContain('session session-old saved')
    expect(observed.exits).toEqual([0])
  })

  it('clears into a fresh session on the active model and reasoning effort', async () => {
    const { ctx, observed } = await bench()
    ctx.provide('llm', {
      resolveModelInfo: () => Promise.resolve({
        reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
      }),
    } as never)
    apply(ctx, config())
    await expect.poll(() => observed.terminal.started).toBe(true)
    typeLine(observed.terminal, '/model current/think')
    await expect.poll(() => observed.terminal.text()).toContain('Reasoning effort · current/think')
    observed.terminal.type(KEY.down)
    observed.terminal.type(KEY.down)
    observed.terminal.type(KEY.enter)
    await expect.poll(() => observed.terminal.text()).toContain('effort high from the next request')
    typeLine(observed.terminal, '/clear')
    await expect.poll(() => observed.created.length).toBe(2)
    expect(observed.created[1]?.agentOptions).toEqual({
      provider: 'current',
      model: 'think',
      reasoningEffort: 'high',
    })
    await expect.poll(() => observed.order.filter(entry => entry === 'dispose').length).toBe(1)
    typeLine(observed.terminal, '/new')
    await expect.poll(() => observed.created.length).toBe(3)
    expect(observed.created[2]?.agentOptions).toEqual({
      provider: 'test-provider',
      model: 'test-model',
    })
  })

  it('views a resident subagent without resuming it, and resumes and releases one that is not resident', async () => {
    const { ctx, observed } = await bench({ observed: [] })
    const child = (id: string, activity: string): unknown => ({ kind: 'child', id, activity, mode: 'one-shot', hasChildren: false, parentId: 'root', depth: 1 })
    ctx.provide('subagents', {
      listDescendants: () => Promise.resolve([child('session-kid', 'running'), child('session-old', 'inactive')]),
    } as never)
    apply(ctx, config())
    await settled()
    await ctx.agents.create({ sessionId: 'session-kid' as SessionId, meta: { cwd: process.cwd() } })
    const start = observed.order.length
    typeLine(observed.terminal, '/subagents')
    await settled()
    observed.terminal.type(KEY.enter)
    await settled()
    // The view reads the resident child's log; its detail rows read it again.
    expect(observed.order.slice(start, start + 2)).toEqual(['observe:session-kid', 'release-observation'])
    expect(observed.resumed).toEqual([])
    expect(observed.terminal.text()).toContain('subagent view')
    typeLine(observed.terminal, '/parent')
    await settled()
    // Returning re-reads the parent; the resident child is not released.
    expect(observed.order.slice(start + 2).filter(entry => entry === 'dispose')).toEqual([])
    typeLine(observed.terminal, '/subagents')
    await settled()
    observed.terminal.type(KEY.down)
    observed.terminal.type(KEY.enter)
    await settled()
    expect(observed.resumed.map(options => options.resumeSessionId)).toEqual(['session-old'])
    typeLine(observed.terminal, '/parent')
    await settled()
    expect(observed.order.at(-1)).toBe('dispose')
  })

  it('opens a /btw side agent from the whole live log on the logged model, and ends it on return', async () => {
    const logged: SessionEvent[] = []
    const { ctx, observed } = await bench({ observed: logged })
    apply(ctx, config())
    await settled()
    const root = observed.created[0]?.sessionId
    const agent = root === undefined ? undefined : ctx.agents.get(root)
    if (agent === undefined) throw new Error('the runner published no agent')
    agent.session.append('turn/start', { turn: 1 })
    agent.session.append('request/header', { header: { config: { provider: 'logged', model: 'logged-model', reasoningEffort: 'high' } }, reason: 'initial' } as never)
    agent.session.append('step/start', { turn: 1, step: 1 })
    logged.push(...agent.session.ownEvents())
    typeLine(observed.terminal, '/btw what now')
    await settled()
    const side = observed.created[1]
    expect(side?.seed?.slice(0, 3).map(event => event.type)).toEqual(['turn/start', 'request/header', 'step/start'])
    expect(side?.seed?.slice(3).map(event => event.type)).toEqual(['session/end-seed', 'step/end', 'turn/end'])
    expect(side?.inheritedEventCount).toBe(3)
    expect(side?.parentSource).toEqual({ sessionId: root, endSeq: 3 })
    expect(side?.meta).toEqual({ cwd: process.cwd(), parentSession: root, isSeeded: true, origin: 'subagent' })
    expect(side?.agentOptions).toEqual({ provider: 'logged', model: 'logged-model', reasoningEffort: 'high' })
    const sideAgent = side === undefined ? undefined : ctx.agents.get(side.sessionId)
    expect(sideAgent?.session.ownEvents().slice(-2).map(event => [event.type, event.data])).toEqual([
      ['sandbox/mode', { mode: 'read-only', source: 'delegation' }],
      ['approval/policy', { policy: 'never', source: 'delegation' }],
    ])
    expect(observed.terminal.text()).toContain('btw side agent')
    const start = observed.order.length
    typeLine(observed.terminal, '/parent')
    await settled()
    expect(observed.order.slice(start)).toEqual([`observe:${String(root)}`, 'release-observation', 'dispose'])
  })

  it('starts a /btw side agent without the working session\'s queued prompts and context', async () => {
    const logged: SessionEvent[] = []
    const { ctx, observed } = await bench({ observed: logged })
    apply(ctx, config())
    await settled()
    const root = observed.created[0]?.sessionId
    const agent = root === undefined ? undefined : ctx.agents.get(root)
    if (agent === undefined) throw new Error('the runner published no agent')
    const queued = createUserMessage({ content: [{ type: 'text', text: 'create a PR' }], source: { kind: 'user' } })
    const injected = createUserMessage({ content: [{ type: 'text', text: 'job bash-1 finished' }], source: { kind: 'user' } })
    agent.session.append('turn/start', { turn: 1 })
    agent.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [queued] })
    agent.session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [injected] })
    logged.push(...agent.session.ownEvents())
    typeLine(observed.terminal, '/btw what now')
    await settled()
    const side = observed.created[1]
    expect(side?.seed?.filter(event => event.type === 'agent/inbox/spliced')).toHaveLength(2)
    const sideAgent = side === undefined ? undefined : ctx.agents.get(side.sessionId)
    expect(sideAgent?.inbox.nextTurn).toEqual([])
    expect(sideAgent?.inbox.nextStep).toEqual([])
  })

  it('closes a /btw side agent’s inherited open turn after the fork marker', async () => {
    const logged: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      { type: 'turn/end', seq: SessionSeq(1), time: 1, data: { turn: 1, reason: { kind: 'interrupted' } } },
    ]
    const { ctx, observed } = await bench({ observed: logged, persistedEventCount: 1 })
    apply(ctx, config())
    await settled()
    const root = observed.created[0]?.sessionId
    typeLine(observed.terminal, '/btw what now')
    await settled()
    const side = observed.created[1]
    expect(side?.inheritedEventCount).toBe(1)
    expect(side?.parentSource).toEqual({ sessionId: root, endSeq: 1 })
    expect(side?.seed).toMatchObject([
      { type: 'turn/start', seq: 0 },
      { type: 'session/end-seed', seq: 1 },
      { type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'forked' } } },
    ])
  })

  it('starts a /btw side agent in the directory the working session has moved to', async () => {
    const logged: SessionEvent[] = []
    const { ctx, observed } = await bench({ observed: logged, workingDirectory: '/moved' })
    apply(ctx, config())
    await settled()
    const root = observed.created[0]?.sessionId
    const agent = root === undefined ? undefined : ctx.agents.get(root)
    if (agent === undefined) throw new Error('the runner published no agent')
    agent.session.append('turn/start', { turn: 1 })
    logged.push(...agent.session.ownEvents())
    typeLine(observed.terminal, '/btw what now')
    await settled()
    expect(observed.created[1]?.meta).toEqual({ cwd: '/moved', parentSession: root, isSeeded: true, origin: 'subagent' })
  })

  it('starts a /btw side agent in the start directory while a composed working-directory service reports no move', async () => {
    const logged: SessionEvent[] = []
    const { ctx, observed } = await bench({ observed: logged, workingDirectory: process.cwd() })
    apply(ctx, config())
    await settled()
    const root = observed.created[0]?.sessionId
    const agent = root === undefined ? undefined : ctx.agents.get(root)
    if (agent === undefined) throw new Error('the runner published no agent')
    agent.session.append('turn/start', { turn: 1 })
    logged.push(...agent.session.ownEvents())
    typeLine(observed.terminal, '/btw what now')
    await settled()
    expect(observed.created[1]?.meta).toEqual({ cwd: process.cwd(), parentSession: root, isSeeded: true, origin: 'subagent' })
  })

  it('reports a /btw side agent that has no query engine to read the session from', async () => {
    const { ctx, observed } = await bench()
    apply(ctx, config())
    await settled()
    typeLine(observed.terminal, '/btw why')
    await settled()
    expect(observed.created).toHaveLength(1)
    expect(observed.terminal.text()).toContain('opening btw failed: btw needs a composed session query engine')
  })

  it('opens a /btw side agent over an empty session on the selected model', async () => {
    const { ctx, observed } = await bench({ observed: [] })
    apply(ctx, config())
    await settled()
    typeLine(observed.terminal, '/btw')
    await settled()
    const side = observed.created[1]
    expect(side?.seed).toBeUndefined()
    expect(side?.inheritedEventCount).toBeUndefined()
    expect(side?.agentOptions).toEqual({ provider: 'test-provider', model: 'test-model' })
  })

  it('composes /btw from its parent preset and intersects the parent tool restriction', async () => {
    const { ctx, observed } = await bench({ observed: [] })
    await mountPresetRoster(ctx)
    apply(ctx, config())
    await settled()
    const root = observed.created[0]?.sessionId
    const parent = root === undefined ? undefined : ctx.agents.get(root)
    if (parent === undefined) throw new Error('the runner published no parent')
    await ctx.agentPresets.select(parent, 'chat')
    parent.ctx.get('tools')!.restrict({ allow: ['web_search', 'web_fetch'] }, { includeOwn: true })

    typeLine(observed.terminal, '/btw')
    await settled()
    const side = observed.created[1]
    expect(side?.meta?.agentPreset).toBe('chat')
    const aside = side === undefined ? undefined : ctx.agents.get(side.sessionId)
    if (aside === undefined) throw new Error('the runner published no side agent')
    expect(aside.ctx.get('agentPresets')?.composedPreset(aside.ctx)).toBe('chat')
    // The parent preset admits web tools; the side agent's read-only policy
    // admits the same two and refuses everything else (read, bash).
    expect(aside.ctx.get('tools')?.getAll(aside).map(tool => tool.name)).toEqual(['web_search', 'web_fetch'])
    const denied = await executeModelToolFixture(ctx, {
      agent: aside, callId: ToolCallId('aside-denied'), name: 'read', arguments: {}, signal: new AbortController().signal,
    })
    expect(denied).toMatchObject({
      isError: true,
      error: { info: { code: 'UNKNOWN_TOOL' } },
    })
  })

  it('opens a /btw side agent over an empty session as an unseeded child that shares no prefix', async () => {
    const { ctx, observed } = await bench({ observed: [] })
    apply(ctx, config())
    await settled()
    const root = observed.created[0]?.sessionId
    typeLine(observed.terminal, '/btw')
    await settled()
    expect(observed.terminal.text()).not.toContain('opening btw failed')
    expect(observed.terminal.text()).toContain('btw side agent')
    const side = observed.created[1]
    expect(side?.meta).toEqual({ cwd: process.cwd(), parentSession: root, origin: 'subagent' })
    expect(side?.parentSource).toBeUndefined()
    const sideAgent = side === undefined ? undefined : ctx.agents.get(side.sessionId)
    expect(sideAgent?.session.header.isSeeded).toBe(false)
  })

  it('opens a /btw side agent over a subagent view on the default model', async () => {
    const { ctx, observed } = await bench({ observed: [] })
    ctx.provide('subagents', {
      listDescendants: () => Promise.resolve([{ kind: 'child', id: 'session-kid', activity: 'running', mode: 'one-shot', hasChildren: false, parentId: 'root', depth: 1 }]),
    } as never)
    apply(ctx, config())
    await settled()
    await ctx.agents.create({ sessionId: 'session-kid' as SessionId, meta: { cwd: '/kid' } })
    expect(ctx.agents.get('session-kid' as SessionId)?.model.current()).toBeUndefined()
    typeLine(observed.terminal, '/subagents')
    await settled()
    observed.terminal.type(KEY.enter)
    await settled()
    typeLine(observed.terminal, '/btw why')
    await settled()
    const side = observed.created.at(-1)
    expect(side?.meta).toEqual({ cwd: '/kid', parentSession: 'session-kid', origin: 'subagent' })
    expect(side?.agentOptions).toEqual({ provider: 'test-provider', model: 'test-model' })
    expect(side === undefined ? undefined : ctx.agents.get(side.sessionId)).toBeDefined()
  })

  it('starts a /btw side agent in the launch directory when the viewed session records no directory', async () => {
    const { ctx, observed } = await bench({ observed: [] })
    ctx.provide('subagents', {
      listDescendants: () => Promise.resolve([{ kind: 'child', id: 'session-kid', activity: 'running', mode: 'one-shot', hasChildren: false, parentId: 'root', depth: 1 }]),
    } as never)
    apply(ctx, config())
    await settled()
    await ctx.agents.create({
      sessionId: 'session-kid' as SessionId,
      meta: {},
      agentOptions: { provider: 'kid-provider', model: 'kid-model' },
    })
    typeLine(observed.terminal, '/subagents')
    await settled()
    observed.terminal.type(KEY.enter)
    await settled()
    typeLine(observed.terminal, '/btw why')
    await settled()
    const side = observed.created.at(-1)
    expect(side?.meta).toEqual({ cwd: process.cwd(), parentSession: 'session-kid', origin: 'subagent' })
    expect(side?.agentOptions).toEqual({ provider: 'kid-provider', model: 'kid-model' })
  })

  it('refuses to fork without a query engine or a completed turn', async () => {
    const bare = await bench()
    apply(bare.ctx, config())
    await settled()
    typeLine(bare.observed.terminal, '/fork')
    await settled()
    expect(bare.observed.terminal.text()).toContain('forked failed: forking a session needs a composed session query engine')
    const open = await bench({ observed: [{ type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } } as never] })
    apply(open.ctx, config())
    await settled()
    typeLine(open.observed.terminal, '/fork')
    await settled()
    expect(open.observed.terminal.text()).toContain('has no completed turn')
    expect(open.observed.created).toHaveLength(1)
    const two = await bench({ observed: [
      { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
      { type: 'turn/end', seq: 1, time: 1, data: { turn: 1, reason: { kind: 'completed' } } },
      { type: 'turn/start', seq: 2, time: 1, data: { turn: 2 } },
      { type: 'turn/end', seq: 3, time: 1, data: { turn: 2, reason: { kind: 'completed' } } },
    ] as never[] })
    apply(two.ctx, config())
    await settled()
    typeLine(two.observed.terminal, '/fork 1')
    await settled()
    expect(two.observed.created[1]?.inheritedEventCount).toBe(2)
    typeLine(two.observed.terminal, '/fork 7')
    await settled()
    expect(two.observed.terminal.text()).toContain('has no completed turn 7')
  })

  it('hands marked sign-in pages to the browser only for local desktop launches', async () => {
    const provideAuth = (ctx: Context): void => {
      ctx.provide('authorization', {
        list: () => [{ key: 'codex', label: 'Codex', methods: [{ id: 'oauth', label: 'ChatGPT' }], inFlight: false }],
        begin: (request: { interaction: { notify(notice: unknown): void } }) => {
          request.interaction.notify({ message: 'open the page', url: 'https://auth.example', openInBrowser: true })
          return Promise.resolve({ status: 'authorized' })
        },
      } as never)
    }
    const opened: string[] = []
    // A launch with no SSH markers is the only case that receives the handoff.
    vi.stubEnv('SSH_CONNECTION', '')
    vi.stubEnv('SSH_TTY', '')
    const local = await bench()
    internals.canOpenUrl = () => true
    internals.openUrl = (url) => { opened.push(url); return Promise.resolve() }
    provideAuth(local.ctx)
    apply(local.ctx, config())
    await settled()
    typeLine(local.observed.terminal, '/login codex')
    await settled()
    expect(opened).toEqual(['https://auth.example'])

    const ssh = await bench()
    ssh.ctx.provide('launchEnvironment', createLaunchEnvironmentSnapshot([
      { source: 'process', values: { SSH_CONNECTION: '10.0.0.1 1 10.0.0.2 22' } },
    ]))
    provideAuth(ssh.ctx)
    apply(ssh.ctx, config())
    await settled()
    typeLine(ssh.observed.terminal, '/login codex')
    await settled()
    expect(opened).toHaveLength(1)
    expect(ssh.observed.terminal.text()).toContain('https://auth.example')

    const disabled = await bench()
    provideAuth(disabled.ctx)
    apply(disabled.ctx, config({ openBrowser: false }))
    await settled()
    typeLine(disabled.observed.terminal, '/login codex')
    await settled()
    expect(opened).toHaveLength(1)
    expect(disabled.observed.terminal.text()).toContain('https://auth.example')
  })

  it('reports an Agent creation failure and exits 1', async () => {
    const { ctx, observed } = await bench({ failCreate: true })
    apply(ctx, config())
    await settled()
    expect(observed.err).toBe('dsh: factory refused\n')
    expect(observed.exits).toEqual([1])
    expect(observed.terminal.started).toBe(false)
  })

  it('reports a failure during quit and exits 1', async () => {
    const { ctx, observed } = await bench()
    apply(ctx, config())
    await settled()
    ctx.on('session/flush', () => { throw new Error('disk gone') })
    observed.terminal.type(KEY.ctrlD)
    await settled()
    expect(observed.err).toContain('disk gone')
    expect(observed.exits).toEqual([1])
  })

  it('renders a non-error failure reason', async () => {
    const { ctx, observed } = await bench()
    apply(ctx, config())
    await settled()
    ctx.on('session/flush', () => { throw 'plain failure' })
    observed.terminal.type(KEY.ctrlD)
    await settled()
    expect(observed.err).toContain('dsh: saving the session failed: plain failure')
    expect(observed.exits).toEqual([1])
  })

  it('detects desktop availability through the platform opener facts', () => {
    expect(typeof originalInternals.canOpenUrl()).toBe('boolean')
  })

  it('returns quietly when the tree was disposed before the services resolved', async () => {
    const ctx = new Context()
    let exits = 0
    ctx.provide('appExit', () => { exits += 1 })
    apply(ctx, config())
    await settled()
    expect(exits).toBe(0)
  })

  it.each(['create', 'resume'] as const)('disposes the opened handle and skips startup when the fiber disposes mid-%s', async (operation) => {
    const entered: PromiseWithResolvers<void> = Promise.withResolvers()
    const releaseOpen: PromiseWithResolvers<void> = Promise.withResolvers()
    const disposeEntered: PromiseWithResolvers<void> = Promise.withResolvers()
    const releaseDispose: PromiseWithResolvers<void> = Promise.withResolvers()
    const { ctx, observed } = await bench({
      history: [],
      afterOpen: async (op) => {
        if (op === operation) {
          entered.resolve()
          await releaseOpen.promise
        }
      },
      wrapHandle: (_op, handle) => ({
        agent: handle.agent,
        dispose: async () => {
          disposeEntered.resolve()
          await releaseDispose.promise
          await handle.dispose()
        },
      }),
    })
    const plugin = { name: 'tui-app', inject: ['agentDefaultModel', 'agents', 'sessions'] as const, apply }
    const fiber = ctx.use(plugin, config(operation === 'create' ? {} : { resume: 'session-old' }))
    await fiber
    await entered.promise
    let disposeSettled = false
    const disposing = fiber.dispose().then(() => { disposeSettled = true })
    releaseOpen.resolve()
    await disposeEntered.promise
    expect(disposeSettled).toBe(false)
    releaseDispose.resolve()
    await disposing
    expect(observed.terminal.started).toBe(false)
    expect(observed.signals.get('SIGHUP')?.size ?? 0).toBe(0)
    expect(observed.order).toContain('dispose')
    expect(observed.exits).toEqual([])
    expect(observed.err).toBe('')
    await ctx.fiber.dispose()
  })

  it('stops TuiApp, releases terminal modes, and awaits held views and active root on fiber unload without calling exit', async () => {
    const disposeGates = new Map<SessionId, { entered: PromiseWithResolvers<undefined>; release: PromiseWithResolvers<undefined> }>()
    const { ctx, observed } = await bench({
      observed: [],
      wrapHandle: (_op, handle) => {
        const gate = {
          entered: Promise.withResolvers<undefined>(),
          release: Promise.withResolvers<undefined>(),
        }
        disposeGates.set(handle.agent.id, gate)
        return {
          agent: handle.agent,
          dispose: async () => {
            gate.entered.resolve(undefined)
            await gate.release.promise
            await handle.dispose()
          },
        }
      },
    })
    apply(ctx, config({ mouse: true }))
    await vi.waitFor(() => { expect(observed.terminal.started).toBe(true) })
    const rootId = observed.created[0]?.sessionId
    if (rootId === undefined) throw new Error('expected root session id')
    const rootAgent = ctx.agents.get(rootId)
    if (rootAgent === undefined) throw new Error('expected root agent')
    rootAgent.session.append('turn/start', { turn: 1 })
    typeLine(observed.terminal, '/btw hold on')
    await vi.waitFor(() => { expect(observed.created).toHaveLength(2) })
    const asideId = observed.created[1]?.sessionId
    if (asideId === undefined) throw new Error('expected aside session id')
    expect(observed.signals.get('SIGHUP')?.size).toBe(1)
    expect(observed.terminal.written).toContain(ENABLE_MOUSE)

    let unloadSettled = false
    const unloading = ctx.fiber.dispose().then(() => { unloadSettled = true })
    await disposeGates.get(asideId)!.entered.promise
    expect(observed.terminal.stopped).toBe(true)
    expect(observed.terminal.written.indexOf(DISABLE_MOUSE)).toBeGreaterThan(observed.terminal.written.indexOf(ENABLE_MOUSE))
    expect(observed.order).toContain('release')
    expect(observed.signals.get('SIGHUP')?.size).toBe(0)
    expect(unloadSettled).toBe(false)

    disposeGates.get(asideId)!.release.resolve(undefined)
    await disposeGates.get(rootId)!.entered.promise
    expect(unloadSettled).toBe(false)

    disposeGates.get(rootId)!.release.resolve(undefined)
    await unloading
    expect(observed.exits).toEqual([])
    expect(observed.err).toBe('')
  })

  it('does not call ctx.effect from updateTicker when the fiber is unloading', async () => {
    const { ctx, observed } = await bench()
    const loggerErrors: unknown[] = []
    const originalError = ctx.logger.error.bind(ctx.logger)
    const errorSpy = vi.spyOn(ctx.logger, 'error').mockImplementation((...args: unknown[]) => {
      loggerErrors.push(...args)
      originalError(...args as Parameters<typeof originalError>)
    })
    const errors: unknown[] = []
    const effectLabels: string[] = []
    let sawUnloading = false
    const plugin = { name: 'tui-app', inject: ['agentDefaultModel', 'agents', 'sessions'] as const, apply }
    const fiber = ctx.use(plugin, config())
    await fiber
    ctx.on('internal/status', (target) => {
      if (target !== fiber || target.state !== FiberState.UNLOADING) return
      sawUnloading = true
      const id = observed.created[0]?.sessionId
      const session = id === undefined ? undefined : ctx.agents.get(id)?.session
      if (session === undefined) return
      try {
        session.append('turn/start', { turn: 1 })
      } catch (error: unknown) {
        errors.push(error)
      }
      effectLabels.push(...fiber.getEffects().map(meta => meta.label))
    })
    try {
      await vi.waitFor(() => { expect(observed.terminal.started).toBe(true) })
      await fiber.dispose()
      expect(sawUnloading).toBe(true)
      expect(errors).toEqual([])
      expect(loggerErrors).toEqual([])
      expect(effectLabels).not.toContain('tui-app: repeating redraw')
      expect(observed.err).toBe('')
      expect(observed.exits).toEqual([])
    } finally {
      errorSpy.mockRestore()
      await ctx.fiber.dispose()
    }
  })

  /** The plugin as the Loader mounts it, so a spec can unload only the runner. */
  const runner = { name: 'tui-app', inject: ['agentDefaultModel', 'agents', 'sessionData', 'sessions'] as const, apply }

  it('starts and warns on screen when the saved OpenRouter route cannot be restored', async () => {
    const { ctx, observed } = await bench()
    const saved = { baseURL: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY', model: 'deepseek/custom' }
    ctx.provide('settings', {
      describe: () => [
        { ns: 'web', revision: 1, value: {} },
        { ns: 'web-search-deepseek', revision: 1, value: saved, user: saved, secrets: [] },
      ],
      mutate: () => Promise.reject(new Error('Configuration for "web" is overridden by a home patch or command-line overlay')),
    } as never)
    vi.stubEnv('DSH_WEB_SEARCH_PROVIDER', undefined)
    apply(ctx, config())
    await vi.waitFor(() => { expect(observed.terminal.started).toBe(true) })
    await vi.waitFor(() => {
      const screen = observed.terminal.text().replace(/\s+/gu, ' ')
      expect(screen).toContain('saved OpenRouter route was not restored')
      expect(screen).toContain('overridden by a home patch')
    })
    expect(observed.exits).toEqual([])
    expect(observed.err).toBe('')
    await ctx.fiber.dispose()
  })

  it('does not restore settings or open a session after shutdown during loader settlement', async () => {
    const { ctx, observed } = await bench()
    const ready: PromiseWithResolvers<void> = Promise.withResolvers()
    const describeSettings = vi.fn(() => [])
    ctx.provide('settings', { describe: describeSettings } as never)
    ctx.provide('loader', { await: () => ready.promise } as never)
    apply(ctx, config())
    const shutdown = ctx.fiber.dispose()
    ready.resolve()
    await shutdown
    expect(describeSettings).not.toHaveBeenCalled()
    expect(observed.created).toEqual([])
    expect(observed.exits).toEqual([])
  })

  it('exits on a failed terminal and logs a startup Agent that then fails to release', async () => {
    const { ctx, observed } = await bench({
      wrapHandle: (_op, handle) => ({
        agent: handle.agent,
        dispose: async () => {
          await handle.dispose()
          throw new Error('release failed')
        },
      }),
    })
    const warn = vi.spyOn(ctx.logger, 'warn')
    internals.createTerminal = () => { throw new Error('no terminal') }
    apply(ctx, config())
    await vi.waitFor(() => { expect(observed.exits).toEqual([1]) })
    expect(observed.err).toContain('no terminal')
    expect(warn).toHaveBeenCalledWith('tui-app: disposing startup session failed: release failed')
    await ctx.fiber.dispose()
  })

  it('skips the hangup listener when terminal startup unloads the runner', async () => {
    const { ctx, observed } = await bench()
    const unloaded: PromiseWithResolvers<void> = Promise.withResolvers()
    const start = observed.terminal.start.bind(observed.terminal)
    observed.terminal.start = (input, resize) => {
      start(input, resize)
      unloaded.resolve(fiber.dispose())
    }
    const fiber = ctx.use(runner, config())
    await unloaded.promise
    expect(observed.signals.has('SIGHUP')).toBe(false)
    expect(observed.terminal.stopped).toBe(true)
    expect(observed.order).toContain('dispose')
    expect(observed.exits).toEqual([])
    expect(observed.err).toBe('')
    await ctx.fiber.dispose()
  })

  it('stops the started terminal and exits when registering the hangup signal fails', async () => {
    const { ctx, observed } = await bench()
    const onSignal = internals.onSignal
    internals.onSignal = (signal, handler) => {
      if (signal === 'SIGHUP') throw new Error('no signals')
      return onSignal(signal, handler)
    }
    apply(ctx, config())
    await vi.waitFor(() => { expect(observed.exits).toEqual([1]) })
    expect(observed.err).toContain('no signals')
    expect(observed.terminal.stopped).toBe(true)
    expect(observed.order).toContain('dispose')
    await ctx.fiber.dispose()
  })

  it('only warns when startup fails while the plugin unloads', async () => {
    const entered: PromiseWithResolvers<void> = Promise.withResolvers()
    const release: PromiseWithResolvers<void> = Promise.withResolvers()
    const { ctx, observed } = await bench({
      afterOpen: async () => {
        entered.resolve()
        await release.promise
        throw new Error('open failed')
      },
    })
    const warn = vi.spyOn(ctx.logger, 'warn')
    const fiber = ctx.use(runner, config())
    await fiber
    await entered.promise
    const disposing = fiber.dispose()
    release.resolve()
    await disposing
    expect(warn).toHaveBeenCalledWith('tui-app: startup failed during unload: open failed')
    expect(observed.exits).toEqual([])
    expect(observed.err).toBe('')
    await ctx.fiber.dispose()
  })

  it('skips a redraw period that comes due while the plugin unloads', async () => {
    const { ctx, observed } = await bench()
    const fiber = ctx.use(runner, config())
    await fiber
    await vi.waitFor(() => { expect(observed.terminal.started).toBe(true) })
    const session = ctx.agents.get(observed.created[0]!.sessionId)!.session
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      // A running turn arms the repeating redraw.
      session.append('turn/start', { turn: 1 })
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      let drawn: string | undefined
      ctx.on('internal/status', (target) => {
        if (target !== fiber || target.state !== FiberState.UNLOADING) return
        const before = observed.terminal.written
        vi.advanceTimersByTime(5000)
        drawn = observed.terminal.written.slice(before.length)
      })
      await fiber.dispose()
      expect(drawn).toBe('')
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
      await ctx.fiber.dispose()
    }
  })

  it('quits on a hangup that arrives while the plugin unloads, without arming an interrupt listener', async () => {
    const { ctx, observed } = await bench()
    const fiber = ctx.use(runner, config())
    await fiber
    await vi.waitFor(() => { expect(observed.terminal.started).toBe(true) })
    ctx.on('internal/status', (target) => {
      if (target !== fiber || target.state !== FiberState.UNLOADING) return
      for (const hangup of observed.signals.get('SIGHUP') ?? []) hangup()
    })
    await fiber.dispose()
    await vi.waitFor(() => { expect(observed.exits).toHaveLength(1) })
    expect(observed.signals.get('SIGINT')?.size ?? 0).toBe(0)
    await ctx.fiber.dispose()
  })

  it.each([
    { view: false, reported: 'dsh: stopping failed: root dispose failed' },
    { view: true, reported: 'dsh: stopping failed: aside dispose failed; root dispose failed' },
  ])('reports every release that fails during a quit (side view fails too: $view)', async ({ view, reported }) => {
    const { ctx, observed } = await bench({
      // `/btw` reads the working session through the query engine.
      observed: [],
      wrapHandle: (_op, handle, meta) => ({
        agent: handle.agent,
        dispose: async () => {
          await handle.dispose()
          throw new Error(meta?.origin === 'subagent' ? 'aside dispose failed' : 'root dispose failed')
        },
      }),
    })
    apply(ctx, config({ quitGraceMs: 5000 }))
    await vi.waitFor(() => { expect(observed.terminal.started).toBe(true) })
    if (view) {
      typeLine(observed.terminal, '/btw check')
      await vi.waitFor(() => { expect(observed.created).toHaveLength(2) })
      await vi.waitFor(() => { expect(observed.terminal.text()).toContain('btw side agent') })
    }
    observed.terminal.type(KEY.ctrlD)
    await vi.waitFor(() => { expect(observed.exits).toEqual([1]) })
    expect(observed.err).toContain(reported)
    await ctx.fiber.dispose()
  })

  it('ignores SyntaxHighlighter changed callbacks after the app stops', async () => {
    const { ctx, observed } = await bench()
    apply(ctx, config())
    await vi.waitFor(() => { expect(observed.terminal.started).toBe(true) })
    expect(capturedHighlightChanged).toBeDefined()
    const invalidateSpy = vi.spyOn(Container.prototype, 'invalidate')
    const renderSpy = vi.spyOn(GuardedMainScreen.prototype, 'requestRender')
    try {
      capturedHighlightChanged!()
      expect(invalidateSpy).toHaveBeenCalledTimes(1)
      expect(renderSpy).toHaveBeenCalledTimes(1)

      await ctx.fiber.dispose()
      invalidateSpy.mockClear()
      renderSpy.mockClear()
      capturedHighlightChanged!()
      expect(invalidateSpy).not.toHaveBeenCalled()
      expect(renderSpy).not.toHaveBeenCalled()
    } finally {
      invalidateSpy.mockRestore()
      renderSpy.mockRestore()
    }
  })

  it('awaits a slow held view disposal and contains a failing held view disposal during quit', async () => {
    const childDisposeEntered: PromiseWithResolvers<void> = Promise.withResolvers()
    const releaseChildDispose: PromiseWithResolvers<void> = Promise.withResolvers()
    const disposedIds: string[] = []
    const { ctx, observed } = await bench({
      history: [],
      observed: [],
      wrapHandle: (op, handle, meta) => {
        if (op === 'resume') {
          return {
            agent: handle.agent,
            dispose: async () => {
              disposedIds.push(String(handle.agent.id))
              childDisposeEntered.resolve()
              await releaseChildDispose.promise
              await handle.dispose()
            },
          }
        }
        const isAside = meta?.origin === 'subagent'
        return {
          agent: handle.agent,
          dispose: async () => {
            disposedIds.push(String(handle.agent.id))
            await handle.dispose()
            if (isAside) throw new Error('aside dispose failed')
          },
        }
      },
    })
    ctx.provide('subagents', {
      rootOf: () => undefined,
      listDescendants: () => Promise.resolve([
        { kind: 'child', id: 'session-old', activity: 'inactive', mode: 'one-shot', hasChildren: false, parentId: 'root', depth: 1 },
      ]),
    } as never)
    apply(ctx, config({ quitGraceMs: 5000 }))
    await vi.waitFor(() => { expect(observed.terminal.started).toBe(true) })
    const rootId = String(observed.created[0]!.sessionId)
    typeLine(observed.terminal, '/subagents')
    await vi.waitFor(() => { expect(observed.terminal.text()).toContain('session-old') })
    observed.terminal.type(KEY.enter)
    await vi.waitFor(() => { expect(observed.resumed).toHaveLength(1) })
    typeLine(observed.terminal, '/btw check')
    await vi.waitFor(() => { expect(observed.created).toHaveLength(2) })
    const asideId = String(observed.created[1]!.sessionId)

    observed.terminal.type(KEY.ctrlD)
    await childDisposeEntered.promise
    await vi.waitFor(() => { expect(disposedIds).toContain(asideId) })
    expect(observed.exits).toEqual([])
    expect(disposedIds).not.toContain(rootId)

    releaseChildDispose.resolve()
    await vi.waitFor(() => { expect(observed.exits).toEqual([1]) })
    expect(disposedIds).toEqual([asideId, 'session-old', rootId])
    expect(observed.terminal.text()).toContain('releasing a subagent view failed: aside dispose failed')
    expect(observed.err).toContain('dsh: stopping failed: aside dispose failed')
    await ctx.fiber.dispose()
    expect(disposedIds).toEqual([asideId, 'session-old', rootId])
    expect(observed.exits).toEqual([1])
  })

  it('awaits a slow held view disposal and exits 0 when it settles within quitGraceMs', async () => {
    const asideDisposeEntered: PromiseWithResolvers<void> = Promise.withResolvers()
    const releaseAsideDispose: PromiseWithResolvers<void> = Promise.withResolvers()
    const { ctx, observed } = await bench({
      observed: [],
      wrapHandle: (_op, handle, meta) => {
        const isAside = meta?.origin === 'subagent'
        return {
          agent: handle.agent,
          dispose: async () => {
            if (isAside) {
              asideDisposeEntered.resolve()
              await releaseAsideDispose.promise
            }
            await handle.dispose()
          },
        }
      },
    })
    apply(ctx, config({ quitGraceMs: 5000 }))
    await vi.waitFor(() => { expect(observed.terminal.started).toBe(true) })
    typeLine(observed.terminal, '/btw wait')
    await vi.waitFor(() => { expect(observed.created).toHaveLength(2) })

    observed.terminal.type(KEY.ctrlD)
    await asideDisposeEntered.promise
    expect(observed.exits).toEqual([])
    releaseAsideDispose.resolve()
    await vi.waitFor(() => { expect(observed.exits).toEqual([0]) })
    await ctx.fiber.dispose()
  })

  it('times out at quitGraceMs when a held view disposal hangs during quit', async () => {
    const releaseAsideDispose: PromiseWithResolvers<void> = Promise.withResolvers()
    const { ctx, observed } = await bench({
      observed: [],
      wrapHandle: (_op, handle, meta) => {
        const isAside = meta?.origin === 'subagent'
        return {
          agent: handle.agent,
          dispose: async () => {
            if (isAside) await releaseAsideDispose.promise
            await handle.dispose()
          },
        }
      },
    })
    apply(ctx, config({ quitGraceMs: 2000 }))
    await vi.waitFor(() => { expect(observed.terminal.started).toBe(true) })
    typeLine(observed.terminal, '/btw hang')
    await vi.waitFor(() => { expect(observed.created).toHaveLength(2) })

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      observed.terminal.type(KEY.ctrlD)
      await vi.advanceTimersByTimeAsync(2000)
      expect(observed.err).toContain('dsh: gave up waiting after 2s')
      expect(observed.exits).toEqual([1])
    } finally {
      vi.useRealTimers()
      releaseAsideDispose.resolve()
      await ctx.fiber.dispose()
    }
  })
})

/**
 * Run one cordis.yml entry through the plugin's schema, as the Loader does.
 * @param input - the fields the entry set.
 * @returns the validated config.
 */
function validate(input: Parameters<typeof Config>[0]): Config {
  return Config(input)
}

describe('the presentation tunables', () => {
  it('default to the shipped terminal settings', () => {
    const { theme, ...rest } = validate({})
    expect(theme.get()).toEqual({ preset: 'tokyo-night', colors: {} })
    expect(rest).toEqual({
      toolPreviewLines: 8,
      contextPreviewLines: 4,
      focusPreviewLines: 12,
      readerMinColumns: 60,
      codeHighlight: true,
      toastMs: 2000,
      quitGraceMs: 10_000,
      liveRefreshMs: 1000,
      streamFadeSteps: 12,
      streamFadeStepMs: 16,
      streamPaceFrames: 8,
      toolRevealFrames: 6,
      spinnerMs: 100,
      reducedMotion: false,
      mouse: false,
      openBrowser: true,
      btwTools: [...BTW_TOOLS],
      btwSandboxedTools: [...BTW_SANDBOXED_TOOLS],
    })
  })

  it('accept one whole-millisecond frame period for every working animation, no shorter than 80 ms', () => {
    const defaults = validate({})
    expect(defaults.spinnerMs).toBe(100)
    expect(defaults).not.toHaveProperty('toolSpinnerMs')
    expect(() => validate({ spinnerMs: 79 })).toThrow()
    expect(() => validate({ spinnerMs: 100.5 })).toThrow()
    expect(validate({ spinnerMs: 80 })).toMatchObject({ spinnerMs: 80 })
    expect(validate({ spinnerMs: 240 })).toMatchObject({ spinnerMs: 240 })
  })

  it('refuse a reader narrower than two readable panels', () => {
    expect(() => validate({ readerMinColumns: 39 })).toThrow()
    expect(validate({ readerMinColumns: 90 })).toMatchObject({ readerMinColumns: 90 })
  })

  it('refuse a fold that would draw no row of what it folds', () => {
    expect(() => validate({ contextPreviewLines: 0 })).toThrow()
    expect(() => validate({ toolPreviewLines: 0 })).toThrow()
    expect(() => validate({ focusPreviewLines: 0 })).toThrow()
    expect(validate({ contextPreviewLines: 1, toolPreviewLines: 1, focusPreviewLines: 1 })).toMatchObject({
      contextPreviewLines: 1,
      toolPreviewLines: 1,
      focusPreviewLines: 1,
    })
  })

  // The transient line is the clock of the second `Esc` that stops a turn, so
  // a window too short to press twice in would leave a running turn with no
  // way to stop it from the input.
  it('refuse a transient line too short to answer', () => {
    expect(() => validate({ toastMs: 0 })).toThrow()
    expect(() => validate({ toastMs: 499 })).toThrow()
    expect(validate({ toastMs: 500 })).toMatchObject({ toastMs: 500 })
  })

  // The budget has to outlast the tools' own 3 s kill grace, or every quit with a stubborn command would give up first.
  it('refuse a quit budget under one second', () => {
    expect(() => validate({ quitGraceMs: 0 })).toThrow()
    expect(() => validate({ quitGraceMs: 999 })).toThrow()
    expect(validate({ quitGraceMs: 1000 })).toMatchObject({ quitGraceMs: 1000 })
  })

  it('refuse a fade shorter than two levels or faster than one frame', () => {
    expect(() => validate({ streamFadeSteps: 1 })).toThrow()
    expect(() => validate({ streamFadeStepMs: 15 })).toThrow()
    expect(validate({ streamFadeSteps: 2, streamFadeStepMs: 16, reducedMotion: true })).toMatchObject({
      streamFadeSteps: 2,
      streamFadeStepMs: 16,
      reducedMotion: true,
    })
  })

  it('refuse a fractional or negative pace and accept 0, which draws deltas as they arrive', () => {
    expect(() => validate({ streamPaceFrames: -1 })).toThrow()
    expect(() => validate({ streamPaceFrames: 1.5 })).toThrow()
    expect(validate({ streamPaceFrames: 0 })).toMatchObject({ streamPaceFrames: 0 })
    expect(() => validate({ toolRevealFrames: -1 })).toThrow()
    expect(validate({ toolRevealFrames: 0 })).toMatchObject({ toolRevealFrames: 0 })
  })
})

describe('TUI default permission', () => {
  const handles: AgentHandle[] = []
  const contexts: Context[] = []

  afterEach(async () => {
    for (const handle of handles.splice(0)) await handle.dispose()
    for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  })

  async function mountPermissionHost(options: {
    auto?: boolean
    confinesReads?: boolean
    defaultPreset?: string
    envMode?: string
    persistenceRoot?: string
  } = {}) {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    if (options.persistenceRoot !== undefined) await ctx.use(JsonlSessionPersistence, { root: options.persistenceRoot })
    await ctx.use(AgentDefaultModelConfig, { provider: 'test-provider', model: 'test-model' })
    await ctx.use(AgentLoop, {})
    await ctx.use(ApprovalService, { policy: options.envMode === 'danger-full-access' ? 'never' : 'ask' })
    ctx.provide('shell', {
      sandboxMode: options.envMode === 'danger-full-access' ? 'danger-full-access' : 'workspace-write',
      resolve() { throw new Error('permission host tests do not execute shell commands') },
      run() { throw new Error('permission host tests do not execute shell commands') },
      start() { throw new Error('permission host tests do not execute shell commands') },
    })
    if (options.confinesReads !== undefined) {
      const confines = options.confinesReads
      ctx.provide('sandboxPolicy', { confinesReads: () => confines } as never)
    }
    if (options.envMode !== undefined) {
      ctx.provide('launchEnvironment', createLaunchEnvironmentSnapshot([
        { source: 'project-env', path: '.env', values: { DSH_PERMISSION_MODE: options.envMode } },
      ]))
    }
    await ctx.use(PermissionPresetService, {
      presets: {
        'read-only': { sandbox: 'read-only', approval: 'ask' },
        'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
        'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
      },
      ...options.defaultPreset === undefined ? {} : { defaultPreset: options.defaultPreset },
    })
    const autoFiber = options.auto === false
      ? undefined
      : ctx.use(Object.assign((pluginCtx: Context) => {
        pluginCtx.permissionPresets.registerAuto(() => {})
      }, { inject: ['permissionPresets'] }))
    if (autoFiber !== undefined) await autoFiber
    const host = sessionHost(ctx, {
      agents: ctx.agents,
      defaultModel: ctx.agentDefaultModel,
      sessionData: ctx.sessionData,
      sessions: ctx.sessions,
    }, process.cwd(), { btwTools: [...BTW_TOOLS], btwSandboxedTools: [...BTW_SANDBOXED_TOOLS] })
    return { ctx, host, autoFiber }
  }

  function recordedPermissionEvents(events: readonly SessionEvent[]) {
    return events
      .filter(event => event.type === 'permission/preset' || event.type === 'sandbox/mode' || event.type === 'approval/policy')
      .map(event => [event.type, event.data])
  }

  it('forks a crashed JSONL session at the last stored completed turn, not the read-time closer', async () => {
    const persistenceRoot = mkdtempSync(join(tmpdir(), 'dsh-tui-fork-stored-prefix-'))
    const { ctx, host } = await mountPermissionHost({ persistenceRoot })
    try {
      const parent = SessionId('crashed-parent')
      const writer = await ctx.sessionPersistence.create(buildSessionHeader(parent, { cwd: process.cwd() }))
      try {
        await writer.append([
          { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
          { type: 'turn/end', seq: SessionSeq(1), time: 1, data: { turn: 1, reason: { kind: 'completed' } } },
          { type: 'turn/start', seq: SessionSeq(2), time: 1, data: { turn: 2 } },
        ])
      } finally {
        await writer.close()
      }
      ctx.provide('sessionQuery', {
        observeSession: async (target: SessionId) => {
          const log = await readColdSessionLog(ctx.sessionPersistence, target)
          return { ...observedCut(log.events, log), [Symbol.dispose]: () => {} }
        },
      } as never)

      const fork = await host.fork(parent)
      try {
        const log = await readColdSessionLog(ctx.sessionPersistence, fork.agent.id)
        expect(log.inheritedEventCount).toBe(2)
        expect(log.events.slice(0, 3)).toMatchObject([
          { type: 'turn/start', seq: 0 },
          { type: 'turn/end', seq: 1, data: { turn: 1, reason: { kind: 'completed' } } },
          { type: 'session/end-seed', seq: 2, data: { inherited: true } },
        ])
      } finally {
        await fork.dispose()
      }
      await expect(host.fork(parent, 2)).rejects.toThrow('has no completed turn 2')
      expect(await ctx.sessionPersistence.list()).toHaveLength(2)
    } finally {
      await ctx.fiber.dispose()
      rmSync(persistenceRoot, { recursive: true, force: true })
    }
  })

  it('defaults fresh TUI sessions to auto when Auto review is live and un-overridden', async () => {
    vi.stubEnv('DSH_PERMISSION_MODE', undefined)
    const { ctx, host } = await mountPermissionHost({ confinesReads: false })
    const created = await host.create()
    handles.push(created)

    expect(ctx.permissionPresets.current(created.agent.session)).toBe(AUTO_PRESET)
    expect(recordedPermissionEvents(created.agent.session.snapshotEvents())).toEqual([
      ['permission/preset', { preset: AUTO_PRESET }],
      ['sandbox/mode', { mode: 'danger-full-access' }],
      ['approval/policy', { policy: 'ask' }],
    ])
  })

  it('keeps workspace-write sandbox for fresh auto TUI sessions when the backend confines reads', async () => {
    vi.stubEnv('DSH_PERMISSION_MODE', undefined)
    const { ctx, host } = await mountPermissionHost({ confinesReads: true })
    const created = await host.create()
    handles.push(created)

    expect(ctx.permissionPresets.current(created.agent.session)).toBe(AUTO_PRESET)
    expect(recordedPermissionEvents(created.agent.session.snapshotEvents())).toEqual([
      ['permission/preset', { preset: AUTO_PRESET }],
      ['sandbox/mode', { mode: 'workspace-write' }],
      ['approval/policy', { policy: 'ask' }],
    ])
  })

  it('respects DSH_PERMISSION_MODE and explicit permission.defaultPreset overrides', async () => {
    const byEnv = await mountPermissionHost({ envMode: 'workspace-write' })
    const envBound = await byEnv.host.create()
    handles.push(envBound)
    expect(byEnv.ctx.permissionPresets.current(envBound.agent.session)).toBe('workspace-write')

    vi.stubEnv('DSH_PERMISSION_MODE', undefined)
    const byConfig = await mountPermissionHost({ defaultPreset: 'read-only' })
    const configBound = await byConfig.host.create()
    handles.push(configBound)
    expect(byConfig.ctx.permissionPresets.current(configBound.agent.session)).toBe('read-only')
  })

  it('falls back to the base preset when Auto review is absent or disabled', async () => {
    vi.stubEnv('DSH_PERMISSION_MODE', undefined)
    const absent = await mountPermissionHost({ auto: false })
    const first = await absent.host.create()
    handles.push(first)
    expect(absent.ctx.permissionPresets.current(first.agent.session)).toBe('workspace-write')

    const toggled = await mountPermissionHost({ auto: true })
    await toggled.autoFiber!.dispose()
    const second = await toggled.host.create()
    handles.push(second)
    expect(toggled.ctx.permissionPresets.current(second.agent.session)).toBe('workspace-write')
  })

  it('applies auto on /new and /clear while preserving /fork, /resume, and /btw permissions', async () => {
    vi.stubEnv('DSH_PERMISSION_MODE', undefined)
    const { ctx, host } = await mountPermissionHost({ confinesReads: false })
    const initial = await host.create()
    handles.push(initial)
    ctx.permissionPresets.set(initial.agent.session, 'workspace-write')
    initial.agent.session.append('turn/start', { turn: 1 })
    initial.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const events = initial.agent.session.snapshotEvents()
    ctx.provide('sessionQuery', {
      observeSession: () => Promise.resolve({
        ...observedCut(events, { header: { id: initial.agent.session.id, cwd: process.cwd(), createdAt: 0 } }),
        [Symbol.dispose]: () => {},
      }),
    } as never)

    const forked = await host.fork(initial.agent.session.id)
    handles.push(forked)
    expect(ctx.permissionPresets.current(forked.agent.session)).toBe('workspace-write')

    const side = await host.aside(initial)
    handles.push(side)
    expect(ctx.permissionPresets.current(side.agent.session)).toBe(CUSTOM_PRESET)

    const cleared = await host.create(initial.agent.model.current())
    handles.push(cleared)
    expect(ctx.permissionPresets.current(cleared.agent.session)).toBe(AUTO_PRESET)

    const another = await host.create()
    handles.push(another)
    expect(ctx.permissionPresets.current(another.agent.session)).toBe(AUTO_PRESET)

    const persistenceRoot = mkdtempSync(join(tmpdir(), 'dsh-tui-resume-permission-'))
    try {
      const first = await mountPermissionHost({ confinesReads: false, persistenceRoot })
      const saved = await first.host.create()
      const savedId = saved.agent.session.id
      first.ctx.permissionPresets.set(saved.agent.session, 'workspace-write')
      await first.ctx.sessions.flush(saved.agent.session)
      await saved.dispose()
      await first.ctx.fiber.dispose()

      const second = await mountPermissionHost({ confinesReads: false, persistenceRoot })
      second.ctx.provide('sessionQuery', {
        observeSession: async (target: SessionId) => {
          const handle = await second.ctx.sessionPersistence.open(target, 'read')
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
      const resumed = await second.host.resume(savedId)
      handles.push(resumed)
      expect(second.ctx.permissionPresets.current(resumed.agent.session)).toBe('workspace-write')
    } finally {
      rmSync(persistenceRoot, { recursive: true, force: true })
    }
  })
})
