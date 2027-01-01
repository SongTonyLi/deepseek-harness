import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import {
  checkpointRowsOf, createDetachedSession, createLiveSession, createUnpublishedSession, MemorySessionDataService,
  mountAgentLoopTestDependencies, mountAgentLoopTestHarness,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { Context } from '@deepseek-ai/cordis'
import {
  type SessionEvent,
  SessionId,
  SessionSeq,
  type Session,
} from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import type { ApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import PermissionPresetService, {
  AUTO_PRESET, CUSTOM_PRESET,
} from '@deepseek-ai/dsh-permission-presets'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'
import { WorkspaceReadSandbox } from '../../../sandbox/sandbox/tests/read-scope-sandbox.ts'

const configurations = new WeakMap<Context, Awaited<ReturnType<typeof liveConfig>>>()

let fixtureCtx: Context
beforeEach(async () => {
  fixtureCtx = new Context()
  await fixtureCtx.use(MemorySessionDataService)
})
afterEach(async () => {
  await fixtureCtx.fiber.dispose()
})

async function mounted(options: {
  config?: NonNullable<Parameters<typeof PermissionPresetService.Config>[0]>
  bashDefault?: SandboxMode | undefined
  approvalDefault?: ApprovalPolicy | undefined
  projection?: boolean
  /** Mount the policy service over a provider that does (true) or does not (false) confine reads. */
  reads?: boolean
} = {}): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  if (options.projection === false) {
    await ctx.use(SessionStore)
  } else {
    await mountAgentLoopTestDependencies(ctx)
    await mountAgentLoopTestHarness(ctx)
  }
  ctx.provide('shell', {
    sandboxMode: 'bashDefault' in options ? options.bashDefault : 'workspace-write',
    resolve() { throw new Error('permission tests do not execute bash') },
    run() { throw new Error('permission tests do not execute bash') },
    start() { throw new Error('permission tests do not execute bash') },
  })
  ctx.provide('approval', { config: { policy: 'approvalDefault' in options ? options.approvalDefault : 'ask' } })
  if (options.reads !== undefined) {
    await ctx.use(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: '/ws' })
    await ctx.use(WorkspaceReadSandbox)
    const provider = ctx.sandbox as WorkspaceReadSandbox
    provider.confinesReads = options.reads
  }
  const presets = ctx.use(PermissionPresetService, options.config ?? {})
  // Without the projection registry the service waits for it, which one case asserts.
  await (options.projection === false ? presets.settle() : presets)
  return ctx
}

async function freshSession(ctx: Context, id: string): Promise<Session> {
  return createUnpublishedSession(ctx, { id: brandString<SessionId>(id) })
}

async function seededSession(ctx: Context, id: string, seed: readonly SessionEvent[]) {
  const data = await ctx.sessionData.create(brandString<SessionId>(id), undefined, { seed })
  const { agent } = await ctx.agents.createFromData(data)
  return agent.session
}

function mountAuto(ctx: Context, admit: () => void = () => {}) {
  return ctx.use(Object.assign((pluginCtx: Context) => {
    pluginCtx.permissionPresets.registerAuto(admit)
  }, { inject: ['permissionPresets'] }))
}

async function mountedStore(options: { approvalDefault?: ApprovalPolicy | undefined } = {}): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  ctx.provide('shell', {
    sandboxMode: 'workspace-write',
    resolve() { throw new Error('permission tests do not execute bash') },
    run() { throw new Error('permission tests do not execute bash') },
    start() { throw new Error('permission tests do not execute bash') },
  })
  ctx.provide('approval', {
    config: { policy: 'approvalDefault' in options ? options.approvalDefault : 'ask' },
  })
  configurations.set(ctx, await liveConfig(ctx, PermissionPresetService))
  return ctx
}

describe('permission preset fold', () => {
  it('folds the latest preset selection and steps over unrelated events', async () => {
    const ctx = await mounted()
    const session = await createDetachedSession(ctx, { id: brandString<SessionId>('sess-fold') })
    const presetOf = () => checkpointRowsOf(ctx, session).permissions?.val
    expect(presetOf()).toMatchObject({ preset: null })
    session.append('permission/preset', { preset: 'danger-full-access' })
    session.append('permission/preset', { preset: 'workspace-write' })
    expect(presetOf()).toMatchObject({ preset: 'workspace-write' })
    // The knob fold steps over non-preset events to the latest selection.
    session.append('sandbox/mode', { mode: 'read-only' })
    expect(presetOf()).toMatchObject({ preset: 'workspace-write' })

    // A Session created over a seeded log ends it with `session/end-seed`, which marks the knobs seeded.
    const seeded = await createDetachedSession(ctx, {
      id: brandString<SessionId>('sess-fold-seeded'),
      seed: [{ type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } }],
    })
    expect(checkpointRowsOf(ctx, seeded).permissions?.val).toMatchObject({ seeded: true })
  })
})

describe('PermissionPresetService', () => {
  it('does not activate without the required projection registry', async () => {
    const ctx = await mounted({ projection: false })
    expect(ctx.get('permissionPresets')).toBeUndefined()
  })

  it('advertises the preset table in declaration order and resolves bundles', async () => {
    const ctx = await mounted()
    expect(ctx.permissionPresets.names).toEqual(['workspace-write', 'danger-full-access'])
    expect(ctx.permissionPresets.resolve('danger-full-access')).toMatchObject({ sandbox: 'danger-full-access', approval: 'never' })
    expect(() => ctx.permissionPresets.resolve('plan')).toThrow(/unknown preset "plan"/)
  })

  it('publishes an effect-scoped current-session preset and removes it on unload', async () => {
    const ctx = await mounted()
    const fiber = mountAuto(ctx)
    await fiber
    expect(ctx.permissionPresets.names).toEqual(['workspace-write', 'danger-full-access', AUTO_PRESET])
    expect(ctx.permissionPresets.resolve(AUTO_PRESET)).toEqual({
      sandbox: 'danger-full-access', approval: 'ask',
    })
    // Auto alone carries the mark that keeps a client without its warning from offering it.
    expect(ctx.permissionPresets.optionOf(AUTO_PRESET)).toEqual({
      value: AUTO_PRESET,
      name: AUTO_PRESET,
      requiresConfirmation: true,
    })
    expect(ctx.permissionPresets.optionOf('danger-full-access')).not.toHaveProperty('requiresConfirmation')

    await fiber.dispose()
    expect(ctx.permissionPresets.names).toEqual(['workspace-write', 'danger-full-access'])
    expect(() => ctx.permissionPresets.resolve(AUTO_PRESET)).toThrow(/unknown preset "auto"/)
  })

  it('refuses calls of a Session that still selects Auto after its integration left', async () => {
    const ctx = await mounted()
    const fiber = mountAuto(ctx)
    await fiber
    let ran = 0
    ctx.tools.register(defineTool({
      name: 'probe', description: 'Probe.', parameters: {},
      output: { schema: { type: 'json' }, render: () => [] },
      execute: () => { ran += 1; return Promise.resolve(null) },
    }))
    const auto = (await ctx.agents.create({ sessionId: brandString<SessionId>('sess-auto-left') })).agent
    const other = (await ctx.agents.create({ sessionId: brandString<SessionId>('sess-other') })).agent
    ctx.permissionPresets.set(auto.session, AUTO_PRESET)
    const run = async (agent: typeof auto) => (await ctx.tools.execute({
      agent,
      calls: [{ type: 'tool-call', name: 'probe', id: ToolCallId(`call-${agent.session.id}-${ran}`), arguments: '{}' }],
      signal: new AbortController().signal,
    })).results[0]?.result

    expect(await run(auto)).toMatchObject({ isError: false })
    await fiber.dispose()
    expect(await run(auto)).toMatchObject({
      isError: true,
      error: {
        message: 'Auto mode is not available, so this call was not executed.',
        info: { name: 'AutoPresetUnavailableError', code: 'AUTO_PRESET_UNAVAILABLE' },
      },
    })
    expect(await run(other)).toMatchObject({ isError: false })
    const standalone = await ctx.tools.execute({
      calls: [{ type: 'tool-call', name: 'probe', id: ToolCallId('call-standalone'), arguments: '{}' }],
      signal: new AbortController().signal,
    })
    expect(standalone.results[0]?.result).toMatchObject({ isError: false })
    expect(ran).toBe(3)
  })

  it('rejects a duplicate Auto integration', async () => {
    const ctx = await mounted()
    ctx.permissionPresets.registerAuto(() => {})
    expect(() => ctx.permissionPresets.registerAuto(() => {}))
      .toThrow(/already registered/)
  })

  it('runs Auto admission before any write, including a no-op selection', async () => {
    const ctx = await mounted()
    let admissions = 0
    await mountAuto(ctx, () => { admissions += 1 })
    const session = await freshSession(fixtureCtx, 'sess-auto-admit')

    ctx.permissionPresets.set(session, AUTO_PRESET)
    expect(admissions).toBe(1)
    expect(session.snapshotEvents().map(event => [event.type, event.data])).toEqual([
      ['permission/preset', { preset: AUTO_PRESET }],
      ['sandbox/mode', { mode: 'danger-full-access' }],
    ])
    expect(ctx.permissionPresets.current(session)).toBe(AUTO_PRESET)

    ctx.permissionPresets.set(session, AUTO_PRESET)
    expect(admissions).toBe(2)
    expect(session.snapshotEvents()).toHaveLength(2)
  })

  it('leaves the session untouched when dynamic admission rejects a selection', async () => {
    const ctx = await mounted()
    await mountAuto(ctx, () => {
      throw new Error('auto mode is closing')
    })
    const session = await freshSession(fixtureCtx, 'sess-auto-closed')
    expect(() => {
      ctx.permissionPresets.set(session, AUTO_PRESET)
    }).toThrow(/closing/)
    expect(session.snapshotEvents()).toEqual([])
  })

  it('switches between Auto and Full access through identity and approval policy', async () => {
    const config = { presets: {
      'read-only': { sandbox: 'read-only', approval: 'ask' },
      'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
      'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
    } } satisfies NonNullable<Parameters<typeof PermissionPresetService.Config>[0]>
    const ctx = await mounted({ config })
    await mountAuto(ctx)
    const session = await freshSession(fixtureCtx, 'shared-bundle-switch')
    ctx.permissionPresets.set(session, AUTO_PRESET)
    const baselineLength = session.snapshotEvents().length

    ctx.permissionPresets.set(session, 'danger-full-access')
    expect(session.snapshotEvents().slice(baselineLength).map(event => [event.type, event.data])).toEqual([
      ['permission/preset', { preset: 'danger-full-access' }],
      ['approval/policy', { policy: 'never' }],
    ])
    expect(ctx.permissionPresets.current(session)).toBe('danger-full-access')

    ctx.permissionPresets.set(session, AUTO_PRESET)
    expect(session.snapshotEvents().slice(baselineLength + 2).map(event => [event.type, event.data])).toEqual([
      ['permission/preset', { preset: AUTO_PRESET }],
      ['approval/policy', { policy: 'ask' }],
    ])
    expect(ctx.permissionPresets.current(session)).toBe(AUTO_PRESET)

    session.append('approval/policy', { policy: 'never' })
    expect(ctx.permissionPresets.current(session)).toBe(AUTO_PRESET)
  })

  it('current() derives from the effective knobs: composition defaults hit workspace-write, a switch hits its preset', async () => {
    const ctx = await mounted()
    const session = await freshSession(fixtureCtx, 'sess-current')
    expect(ctx.permissionPresets.current(session)).toBe('workspace-write')
    ctx.permissionPresets.set(session, 'danger-full-access')
    expect(ctx.permissionPresets.current(session)).toBe('danger-full-access')
  })

  it('a knob state matching no table entry derives custom — a state, not an error', async () => {
    const ctx = await mounted()
    const session = await freshSession(fixtureCtx, 'sess-custom')
    session.append('sandbox/mode', { mode: 'read-only' })
    expect(ctx.permissionPresets.current(session)).toBe(CUSTOM_PRESET)
    ctx.permissionPresets.set(session, 'danger-full-access')
    expect(ctx.permissionPresets.current(session)).toBe('danger-full-access')
    expect(() => ctx.permissionPresets.resolve(CUSTOM_PRESET)).toThrow(/unknown preset/)
  })

  it('composition defaults outside the table still derive custom when an explicit new-session default is configured', async () => {
    const ctx = await mounted({
      approvalDefault: 'never',
      config: { defaultPreset: 'workspace-write' },
    })
    const session = await freshSession(fixtureCtx, 'sess-defaults-custom')
    expect(ctx.permissionPresets.current(session)).toBe(CUSTOM_PRESET)
  })

  it('the fold breaks bundle ties; a stale fold no longer matching falls back to table order', async () => {
    const ctx = await mounted({ config: { presets: {
      'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
      agentish: { sandbox: 'workspace-write', approval: 'ask' },
      'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
    } } })
    const session = await freshSession(fixtureCtx, 'sess-tie')
    ctx.permissionPresets.set(session, 'agentish')
    expect(ctx.permissionPresets.current(session)).toBe('agentish')
    session.append('approval/policy', { policy: 'never' })
    session.append('sandbox/mode', { mode: 'danger-full-access' })
    expect(ctx.permissionPresets.current(session)).toBe('danger-full-access')
  })

  it('set() writes through: one preset event plus both knob events', async () => {
    const ctx = await mounted()
    const session = await freshSession(fixtureCtx, 'sess-set')
    ctx.permissionPresets.set(session, 'danger-full-access')
    expect(session.snapshotEvents().map(e => [e.type, e.data])).toEqual([
      ['permission/preset', { preset: 'danger-full-access' }],
      ['sandbox/mode', { mode: 'danger-full-access' }],
      ['approval/policy', { policy: 'never' }],
    ])
  })

  it('set() to the current preset is a no-op when the knobs already match (clicks are not switches)', async () => {
    const ctx = await mounted()
    const session = await freshSession(fixtureCtx, 'sess-noop')
    ctx.permissionPresets.set(session, 'workspace-write')
    expect(session.snapshotEvents()).toHaveLength(0)
  })

  it('re-asserting a preset from a drifted (custom) state re-records the choice and repairs the knob', async () => {
    const ctx = await mounted()
    const session = await freshSession(fixtureCtx, 'sess-drift')
    ctx.permissionPresets.set(session, 'danger-full-access')
    // Re-selecting from a drifted state records the choice and repairs only
    // the changed knob.
    session.append('sandbox/mode', { mode: 'read-only' })
    ctx.permissionPresets.set(session, 'danger-full-access')
    const tail = session.snapshotEvents().slice(4)
    expect(tail.map(e => [e.type, e.data])).toEqual([
      ['permission/preset', { preset: 'danger-full-access' }],
      ['sandbox/mode', { mode: 'danger-full-access' }],
    ])
  })

  it('rejects composition over a non-confining executor at load', async () => {
    await expect(mounted({ bashDefault: undefined }))
      .rejects.toThrow(/does not confine/)
  })

  it('optionOf() presents shipped labels/descriptions, falls back to the raw key, and fixes custom', async () => {
    const ctx = await mounted()
    expect(ctx.permissionPresets.optionOf('danger-full-access')).toEqual({ value: 'danger-full-access', name: 'danger-full-access', description: 'Full file access without approval prompts.' })
    expect(ctx.permissionPresets.optionOf('custom')).toEqual({ value: 'custom', name: 'Custom', description: 'Current sandbox and approval settings do not match a preset.' })
    const bare = await mounted({ config: { presets: { plain: { sandbox: 'workspace-write', approval: 'ask' } } } })
    expect(bare.permissionPresets.optionOf('plain')).toEqual({ value: 'plain', name: 'plain' })
    expect(() => ctx.permissionPresets.optionOf('plan')).toThrow(/unknown preset/)
  })

  it('rejects a table entry named custom (reserved for the derived state)', async () => {
    await expect(mounted({ config: { presets: { custom: { sandbox: 'read-only', approval: 'ask' } } } }))
      .rejects.toThrow(/reserved for the derived not-a-preset state/)
  })

  it('reserves auto for an integration contribution instead of configured defaults', async () => {
    await expect(mounted({ config: { presets: { auto: { sandbox: 'danger-full-access', approval: 'never' } } } }))
      .rejects.toThrow(/"auto" is reserved/)
  })

  it('requires an explicit default when composition defaults match no preset', async () => {
    await expect(mounted({ approvalDefault: 'never' }))
      .rejects.toThrow(/configure defaultPreset explicitly/)
  })

  it('reads a schema-less approval stand-in as the ask default', async () => {
    const ctx = await mounted({ approvalDefault: undefined })
    const session = await freshSession(fixtureCtx, 'sess-standin')
    ctx.permissionPresets.set(session, 'workspace-write')
    expect(session.snapshotEvents()).toHaveLength(0)
    expect(ctx.permissionPresets.current(session)).toBe('workspace-write')
  })
})

describe('Auto and the sandbox backend', () => {
  function written(session: Session, from: number): [string, unknown][] {
    return session.snapshotEvents().slice(from).map(event => [event.type, event.data])
  }

  it('keeps the confined mode instead of switching to full access while the backend confines reads', async () => {
    const ctx = await mounted({ reads: true })
    await mountAuto(ctx)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('auto-confined') })
    ctx.permissionPresets.set(session, 'danger-full-access')
    const baseline = session.snapshotEvents().length

    ctx.permissionPresets.set(session, AUTO_PRESET)
    expect(written(session, baseline)).toEqual([
      ['permission/preset', { preset: AUTO_PRESET }],
      ['sandbox/mode', { mode: 'workspace-write' }],
      ['approval/policy', { policy: 'ask' }],
    ])
    expect(ctx.sandboxPolicy.resolve({ session }).mode).toBe('workspace-write')
    expect(ctx.permissionPresets.current(session)).toBe(AUTO_PRESET)
  })

  it('the set Remote writes workspace-write for Auto while the backend confines reads', async () => {
    const ctx = await mounted({ reads: true })
    await mountAuto(ctx)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('set-remote-auto-confined') })
    // Start at full access: the shell default is already workspace-write, so Auto would otherwise log no sandbox/mode.
    ctx.permissionPresets.set(session, 'danger-full-access')
    const baseline = session.snapshotEvents().length

    expect(ctx.permissionPresets.setPreset({ sessionId: session.id, preset: AUTO_PRESET })).toEqual({ currentValue: AUTO_PRESET })
    expect(written(session, baseline)).toEqual([
      ['permission/preset', { preset: AUTO_PRESET }],
      ['sandbox/mode', { mode: 'workspace-write' }],
      ['approval/policy', { policy: 'ask' }],
    ])
    expect(ctx.sandboxPolicy.resolve({ session }).mode).toBe('workspace-write')
  })

  it('writes full access when the backend confines no reads', async () => {
    const ctx = await mounted({ reads: false })
    await mountAuto(ctx)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('auto-full') })
    const baseline = session.snapshotEvents().length

    ctx.permissionPresets.set(session, AUTO_PRESET)
    expect(written(session, baseline)).toEqual([
      ['permission/preset', { preset: AUTO_PRESET }],
      ['sandbox/mode', { mode: 'danger-full-access' }],
    ])
    expect(ctx.sandboxPolicy.resolve({ session }).mode).toBe('danger-full-access')
  })

  it('seeds a fresh session under defaultPreset auto with the sandbox mode matching its backend', async () => {
    const confined = await mounted({ reads: true, config: { defaultPreset: AUTO_PRESET } })
    await mountAuto(confined)
    const confinedSession = (await confined.agents.create({ sessionId: brandString<SessionId>('seed-auto-confined') })).agent.session
    expect(written(confinedSession, 0)).toEqual([
      ['permission/preset', { preset: AUTO_PRESET }],
      ['sandbox/mode', { mode: 'workspace-write' }],
      ['approval/policy', { policy: 'ask' }],
    ])

    const full = await mounted({ reads: false, config: { defaultPreset: AUTO_PRESET } })
    await mountAuto(full)
    const fullSession = (await full.agents.create({ sessionId: brandString<SessionId>('seed-auto-full') })).agent.session
    expect(written(fullSession, 0)).toEqual([
      ['permission/preset', { preset: AUTO_PRESET }],
      ['sandbox/mode', { mode: 'danger-full-access' }],
      ['approval/policy', { policy: 'ask' }],
    ])
  })

  it('does not rewrite the logged mode when the backend switches, and an explicit selection follows the new backend', async () => {
    const ctx = await mounted({ reads: true })
    await mountAuto(ctx)
    const provider = ctx.sandbox as WorkspaceReadSandbox
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('auto-switched') })
    ctx.permissionPresets.set(session, AUTO_PRESET)
    const baseline = session.snapshotEvents().length

    provider.confinesReads = false
    expect(ctx.sandboxPolicy.resolve({ session }).mode).toBe('workspace-write')
    expect(ctx.permissionPresets.current(session)).toBe(AUTO_PRESET)
    expect(written(session, baseline)).toEqual([])

    ctx.permissionPresets.set(session, AUTO_PRESET)
    expect(written(session, baseline)).toEqual([['sandbox/mode', { mode: 'danger-full-access' }]])
    expect(ctx.permissionPresets.current(session)).toBe(AUTO_PRESET)
  })

  describe('confineAuto', () => {
    /** An Auto session recorded at full access with `approval`, as an earlier build or a delegation left it. */
    async function fullAccessAuto(ctx: Context, id: string, approval: ApprovalPolicy): Promise<Session> {
      const session = await createLiveSession(ctx, { id: brandString<SessionId>(id) })
      session.append('permission/preset', { preset: AUTO_PRESET })
      session.append('sandbox/mode', { mode: 'danger-full-access' })
      session.append('approval/policy', { policy: approval })
      return session
    }

    it('writes only the sandbox mode, so the approval policy a delegated child pins is untouched', async () => {
      const ctx = await mounted({ reads: true })
      await mountAuto(ctx)
      for (const approval of ['ask', 'never'] as const) {
        const session = await fullAccessAuto(ctx, `confine-${approval}`, approval)
        const baseline = session.snapshotEvents().length

        expect(ctx.permissionPresets.confineAuto(session)).toBe(true)
        expect(written(session, baseline)).toEqual([['sandbox/mode', { mode: 'workspace-write' }]])
        expect(ctx.permissionPresets.current(session)).toBe(AUTO_PRESET)
        expect(ctx.approval.config.policy).toBe('ask')
        expect(session.snapshotEvents().filter(event => event.type === 'approval/policy').at(-1)?.data).toEqual({ policy: approval })
      }
    })

    it('does nothing for a session outside Auto', async () => {
      const ctx = await mounted({ reads: true })
      await mountAuto(ctx)
      const session = await createLiveSession(ctx, { id: brandString<SessionId>('confine-not-auto') })
      ctx.permissionPresets.set(session, 'danger-full-access')
      const baseline = session.snapshotEvents().length

      expect(ctx.permissionPresets.confineAuto(session)).toBe(false)
      expect(written(session, baseline)).toEqual([])
      expect(ctx.sandboxPolicy.resolve({ session }).mode).toBe('danger-full-access')
    })

    it('appends nothing for a session that is already confined, however often the gate asks', async () => {
      const ctx = await mounted({ reads: true })
      await mountAuto(ctx)
      const session = await createLiveSession(ctx, { id: brandString<SessionId>('confine-idempotent') })
      ctx.permissionPresets.set(session, AUTO_PRESET)
      const baseline = session.snapshotEvents().length

      for (let call = 0; call < 3; call += 1) expect(ctx.permissionPresets.confineAuto(session)).toBe(false)
      expect(written(session, baseline)).toEqual([])
    })

    it('never widens a confined session, even after its backend stops confining reads', async () => {
      const ctx = await mounted({ reads: true })
      await mountAuto(ctx)
      const provider = ctx.sandbox as WorkspaceReadSandbox
      const session = await createLiveSession(ctx, { id: brandString<SessionId>('confine-no-widen') })
      ctx.permissionPresets.set(session, AUTO_PRESET)
      provider.confinesReads = false
      const baseline = session.snapshotEvents().length

      expect(ctx.permissionPresets.confineAuto(session)).toBe(false)
      expect(written(session, baseline)).toEqual([])
      expect(ctx.sandboxPolicy.resolve({ session }).mode).toBe('workspace-write')
    })

    it('reads the deployment default for a session that logged no sandbox mode', async () => {
      const full = await mounted({ reads: true, bashDefault: 'danger-full-access', config: { defaultPreset: 'workspace-write' } })
      await mountAuto(full)
      const session = await freshSession(fixtureCtx, 'confine-default-full')
      session.append('permission/preset', { preset: AUTO_PRESET })
      expect(full.permissionPresets.confineAuto(session)).toBe(true)
      expect(written(session, 1)).toEqual([['sandbox/mode', { mode: 'workspace-write' }]])

      const confined = await mounted({ reads: true })
      await mountAuto(confined)
      const other = await freshSession(fixtureCtx, 'confine-default-confined')
      other.append('permission/preset', { preset: AUTO_PRESET })
      expect(confined.permissionPresets.confineAuto(other)).toBe(false)
      expect(written(other, 1)).toEqual([])
    })

    it('leaves a full-access session alone while its backend confines no reads', async () => {
      const ctx = await mounted({ reads: false })
      await mountAuto(ctx)
      const session = await fullAccessAuto(ctx, 'confine-writes-only', 'ask')
      const baseline = session.snapshotEvents().length

      expect(ctx.permissionPresets.confineAuto(session)).toBe(false)
      expect(written(session, baseline)).toEqual([])
      expect(ctx.sandboxPolicy.resolve({ session }).mode).toBe('danger-full-access')
    })
  })

  it('tightens a session recorded with full access when Auto is selected again on a confining backend', async () => {
    const ctx = await mounted({ reads: true })
    await mountAuto(ctx)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('auto-legacy') })
    session.append('permission/preset', { preset: AUTO_PRESET })
    session.append('sandbox/mode', { mode: 'danger-full-access' })
    const baseline = session.snapshotEvents().length
    expect(ctx.permissionPresets.current(session)).toBe(AUTO_PRESET)

    ctx.permissionPresets.set(session, AUTO_PRESET)
    expect(written(session, baseline)).toEqual([['sandbox/mode', { mode: 'workspace-write' }]])
    expect(ctx.permissionPresets.current(session)).toBe(AUTO_PRESET)
  })

  it('keeps a stored Auto selection under either sandbox mode it can write and either approval policy', async () => {
    const ctx = await mounted()
    await mountAuto(ctx)
    const stored = async (sandbox: SandboxMode, approval: ApprovalPolicy): Promise<string> => {
      const session = await freshSession(fixtureCtx, `stored-${sandbox}-${approval}`)
      session.append('permission/preset', { preset: AUTO_PRESET })
      session.append('sandbox/mode', { mode: sandbox })
      session.append('approval/policy', { policy: approval })
      return ctx.permissionPresets.current(session)
    }
    expect(await stored('danger-full-access', 'ask')).toBe(AUTO_PRESET)
    expect(await stored('danger-full-access', 'never')).toBe(AUTO_PRESET)
    expect(await stored('workspace-write', 'ask')).toBe(AUTO_PRESET)
    expect(await stored('workspace-write', 'never')).toBe(AUTO_PRESET)
    expect(await stored('read-only', 'ask')).toBe(CUSTOM_PRESET)
  })

  it('resolves a stored confined Auto selection from the table when its integration is absent', async () => {
    const ctx = await mounted()
    const session = await freshSession(fixtureCtx, 'stored-confined-auto-absent')
    session.append('permission/preset', { preset: AUTO_PRESET })
    session.append('sandbox/mode', { mode: 'workspace-write' })
    session.append('approval/policy', { policy: 'ask' })
    expect(ctx.permissionPresets.current(session)).toBe('workspace-write')
  })
})

describe('new-session default', () => {
  it('rejects persisted Auto before publication when its integration is absent', async () => {
    const ctx = await mounted()
    const source = await freshSession(fixtureCtx, 'auto-source')
    source.append('permission/preset', { preset: AUTO_PRESET })
    source.append('sandbox/mode', { mode: 'danger-full-access' })
    source.append('approval/policy', { policy: 'never' })

    const id = brandString<SessionId>('auto-without-integration')
    await expect(seededSession(ctx, id, source.snapshotEvents())).rejects.toThrow(/cannot restore preset "auto"/)
    expect(ctx.sessions.get(id)).toBeUndefined()
    expect(source.snapshotEvents().at(-1)).toMatchObject({ type: 'approval/policy' })
  })

  it('admits persisted Auto through the live integration without rewriting it', async () => {
    const ctx = await mounted()
    let admissions = 0
    await mountAuto(ctx, () => { admissions += 1 })
    const source = await freshSession(fixtureCtx, 'auto-source-present')
    source.append('permission/preset', { preset: AUTO_PRESET })
    source.append('sandbox/mode', { mode: 'danger-full-access' })
    source.append('approval/policy', { policy: 'never' })

    const resumed = await seededSession(ctx, 'auto-with-integration', source.snapshotEvents())
    expect(admissions).toBe(1)
    expect(ctx.permissionPresets.current(resumed)).toBe(AUTO_PRESET)
    expect(resumed.snapshotEvents().filter(event => event.type === 'permission/preset')).toHaveLength(1)
  })

  it('pins the current setting into each new session without changing earlier sessions', async () => {
    const ctx = await mountedStore()
    const observed: string[][] = []
    ctx.on('session/created', (session) => {
      observed.push(session.snapshotEvents().map(event => event.type))
    })
    ctx.on('agent/created', ({ agent }) => {
      observed.push(agent.session.snapshotEvents().map(event => event.type))
    })
    const first = (await ctx.agents.create({ sessionId: brandString<SessionId>('first') })).agent.session
    expect(observed).toEqual([
      [],
      ['permission/preset', 'sandbox/mode', 'approval/policy'],
    ])
    expect(first.snapshotEvents().map(event => [event.type, event.data])).toEqual([
      ['permission/preset', { preset: 'workspace-write' }],
      ['sandbox/mode', { mode: 'workspace-write' }],
      ['approval/policy', { policy: 'ask' }],
    ])

    await configurations.get(ctx)!.update({
      defaultPreset: 'danger-full-access',
    })
    expect(ctx.permissionPresets.defaultPreset).toBe('danger-full-access')
    const second = (await ctx.agents.create({ sessionId: brandString<SessionId>('second') })).agent.session
    expect(ctx.permissionPresets.current(first)).toBe('workspace-write')
    expect(ctx.permissionPresets.current(second)).toBe('danger-full-access')
    expect(second.snapshotEvents().map(event => event.type)).toEqual([
      'permission/preset', 'sandbox/mode', 'approval/policy',
    ])
  })

  it('preserves a seeded legacy session instead of applying the latest user default', async () => {
    const ctx = await mountedStore()
    await configurations.get(ctx)!.update({
      defaultPreset: 'danger-full-access',
    })
    const legacy = await freshSession(fixtureCtx, 'legacy-source')
    legacy.append('turn/start', { turn: 1 })
    legacy.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const resumed = await seededSession(ctx, 'legacy-resumed', legacy.snapshotEvents())
    expect(ctx.permissionPresets.current(resumed)).toBe('workspace-write')
    expect(resumed.snapshotEvents().slice(-3).map(event => event.type)).toEqual([
      'permission/preset', 'sandbox/mode', 'approval/policy',
    ])
  })

  it('treats an Agent created with an empty seed as a new session', async () => {
    const ctx = await mountedStore()
    await configurations.get(ctx)!.update({
      defaultPreset: 'danger-full-access',
    })
    const created = await seededSession(ctx, 'empty-seed', [])
    expect(ctx.permissionPresets.current(created)).toBe('danger-full-access')
    expect(created.snapshotEvents().map(event => event.type)).toEqual([
      'permission/preset', 'sandbox/mode', 'approval/policy',
    ])
  })

  it('pins sessions that already exist when the service remounts', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx)
    await mountAgentLoopTestHarness(ctx)
    ctx.provide('shell', {
      sandboxMode: 'workspace-write',
      resolve() { throw new Error('permission tests do not execute bash') },
      run() { throw new Error('permission tests do not execute bash') },
      start() { throw new Error('permission tests do not execute bash') },
    })
    ctx.provide('approval', { config: { policy: 'ask' } })
    const existing = (await ctx.agents.create({ sessionId: brandString<SessionId>('existing-before-permission') })).agent.session
    expect(existing.snapshotEvents()).toEqual([])

    configurations.set(ctx, await liveConfig(ctx, PermissionPresetService))
    expect(existing.snapshotEvents().map(event => event.type)).toEqual([
      'permission/preset', 'sandbox/mode', 'approval/policy',
    ])
    expect(ctx.permissionPresets.current(existing)).toBe('workspace-write')
  })

  it('preserves existing knob overrides when the service remounts over a knob-bearing session', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx)
    await mountAgentLoopTestHarness(ctx)
    ctx.provide('shell', {
      sandboxMode: 'workspace-write',
      resolve() { throw new Error('permission tests do not execute bash') },
      run() { throw new Error('permission tests do not execute bash') },
      start() { throw new Error('permission tests do not execute bash') },
    })
    ctx.provide('approval', { config: { policy: 'ask' } })
    const existing = (await ctx.agents.create({ sessionId: brandString<SessionId>('existing-knobs') })).agent.session
    existing.append('sandbox/mode', { mode: 'read-only' })
    existing.append('approval/policy', { policy: 'never' })

    configurations.set(ctx, await liveConfig(ctx, PermissionPresetService))
    // The remount sweep must read the folded knob events instead of treating
    // the session as fresh; no default preset events may overwrite the
    // overrides (read-only + never matches no preset table entry).
    expect(existing.snapshotEvents().map(event => event.type)).toEqual([
      'sandbox/mode', 'approval/policy',
    ])
    expect(ctx.permissionPresets.current(existing)).toBe(CUSTOM_PRESET)
  })

  it('fills only missing legacy facts and preserves an unmatched seeded combination', async () => {
    const ctx = await mountedStore()
    const partial = await freshSession(fixtureCtx, 'partial-source')
    partial.append('sandbox/mode', { mode: 'workspace-write' })
    partial.append('approval/policy', { policy: 'ask' })
    const resumed = await seededSession(ctx, 'partial-resumed', partial.snapshotEvents())
    expect(resumed.snapshotEvents().at(-1)).toMatchObject({
      type: 'permission/preset',
      data: { preset: 'workspace-write' },
    })

    const custom = await freshSession(fixtureCtx, 'custom-source')
    custom.append('sandbox/mode', { mode: 'read-only' })
    custom.append('approval/policy', { policy: 'never' })
    const unmatched = await seededSession(ctx, 'custom-resumed', custom.snapshotEvents())
    expect(ctx.permissionPresets.current(unmatched)).toBe(CUSTOM_PRESET)
    expect(unmatched.snapshotEvents().at(-1)?.type).toBe('session/end-seed')
  })

  it('materializes ask when a legacy seed and approval stand-in omit the policy', async () => {
    const ctx = await mountedStore({ approvalDefault: undefined })
    const partial = await freshSession(fixtureCtx, 'approval-fallback-source')
    partial.append('sandbox/mode', { mode: 'workspace-write' })
    const resumed = await seededSession(ctx, 'approval-fallback-resumed', partial.snapshotEvents())
    expect(resumed.snapshotEvents().at(-1)).toMatchObject({
      type: 'approval/policy',
      data: { policy: 'ask' },
    })
  })

  it('allows a live dynamic preset such as Auto as default and falls back when absent', async () => {
    const ctx = await mountedStore()
    let admissions = 0
    const fiber = mountAuto(ctx, () => { admissions += 1 })
    await fiber
    expect(ctx.permissionPresets.catalog().defaultOptions.map(option => option.value))
      .toEqual(['workspace-write', 'danger-full-access', AUTO_PRESET])

    await configurations.get(ctx)!.update({ defaultPreset: AUTO_PRESET })
    expect(ctx.permissionPresets.defaultPreset).toBe(AUTO_PRESET)
    expect(ctx.permissionPresets.catalog().defaultPreset).toBe(AUTO_PRESET)

    const session = (await ctx.agents.create({ sessionId: brandString<SessionId>('auto-default') })).agent.session
    expect(admissions).toBe(1)
    expect(ctx.permissionPresets.current(session)).toBe(AUTO_PRESET)

    // Uninstalling Auto falls back to the composed default rather than breaking catalog reads.
    await fiber.dispose()
    expect(ctx.permissionPresets.catalog().defaultOptions.map(option => option.value))
      .toEqual(['workspace-write', 'danger-full-access'])
    expect(ctx.permissionPresets.defaultPreset).toBe('workspace-write')
    expect(ctx.permissionPresets.catalog().defaultPreset).toBe('workspace-write')

    // A bogus configured preset still fails loud until repaired.
    await configurations.get(ctx)!.update({ defaultPreset: 'nonexistent' })
    expect(() => ctx.permissionPresets.defaultPreset).toThrow(/unknown default preset/)
    await configurations.get(ctx)!.update({ defaultPreset: 'workspace-write' })
    expect(ctx.permissionPresets.defaultPreset).toBe('workspace-write')
  })

  it('distinguishes an explicit defaultPreset from the composition-inferred default', async () => {
    const inferred = await mounted()
    expect(inferred.permissionPresets.defaultPreset).toBe('workspace-write')
    expect(inferred.permissionPresets.configuredDefaultPreset).toBeUndefined()

    const explicit = await mounted({ config: { defaultPreset: 'danger-full-access' } })
    expect(explicit.permissionPresets.defaultPreset).toBe('danger-full-access')
    expect(explicit.permissionPresets.configuredDefaultPreset).toBe('danger-full-access')

    const live = await mountedStore()
    expect(live.permissionPresets.configuredDefaultPreset).toBeUndefined()
    await configurations.get(live)!.update({ defaultPreset: 'workspace-write' })
    expect(live.permissionPresets.configuredDefaultPreset).toBe('workspace-write')
    await configurations.get(live)!.replace({})
    expect(live.permissionPresets.configuredDefaultPreset).toBeUndefined()
  })

  it('defers validating a configured Auto default at startup until its integration mounts', async () => {
    const ctx = await mounted({ config: { defaultPreset: AUTO_PRESET } })
    expect(ctx.permissionPresets.defaultPreset).toBe('workspace-write')
    await mountAuto(ctx)
    expect(ctx.permissionPresets.defaultPreset).toBe(AUTO_PRESET)
  })

  it('rejects a static unknown defaultPreset or custom at startup and fails when no fallback exists', async () => {
    await expect(mounted({ config: { defaultPreset: 'custom' } }))
      .rejects.toThrow(/unknown default preset "custom"/)
    await expect(mounted({ config: { defaultPreset: 'plan' } }))
      .rejects.toThrow(/unknown preset "plan"/)
    const noFallback = await mounted({ approvalDefault: 'never', config: { defaultPreset: AUTO_PRESET } })
    expect(() => noFallback.permissionPresets.defaultPreset).toThrow(/unknown default preset "auto"/)
  })
})

describe('PermissionPresetService.setPreset', () => {
  it('switches a live Session and reports the selection it reads back', async () => {
    const ctx = await mountedStore()
    const session = (await ctx.agents.create({ sessionId: brandString<SessionId>('set-preset-live') })).agent.session
    expect(ctx.permissionPresets.current(session)).toBe('workspace-write')

    expect(ctx.permissionPresets.setPreset({ sessionId: session.id, preset: 'danger-full-access' }))
      .toEqual({ currentValue: 'danger-full-access' })
    expect(ctx.permissionPresets.current(session)).toBe('danger-full-access')
    expect(session.snapshotEvents().at(-1)).toMatchObject({ type: 'approval/policy', data: { policy: 'never' } })
  })

  it('selecting the preset already in effect writes nothing', async () => {
    const ctx = await mountedStore()
    const session = (await ctx.agents.create({ sessionId: brandString<SessionId>('set-preset-same') })).agent.session
    const before = session.snapshotEvents().length

    expect(ctx.permissionPresets.setPreset({ sessionId: session.id, preset: 'workspace-write' }))
      .toEqual({ currentValue: 'workspace-write' })
    expect(session.snapshotEvents()).toHaveLength(before)
  })

  it('refuses an unknown preset with a bad-request Remote error and writes nothing', async () => {
    const ctx = await mountedStore()
    const session = (await ctx.agents.create({ sessionId: brandString<SessionId>('set-preset-unknown') })).agent.session
    const before = session.snapshotEvents().length

    expect(() => ctx.permissionPresets.setPreset({ sessionId: session.id, preset: 'plan' }))
      .toThrow(expect.objectContaining({ code: 'gateway/bad-request' }))
    expect(session.snapshotEvents()).toHaveLength(before)
  })

  it('refuses a Session this process does not hold live', async () => {
    const ctx = await mountedStore()
    expect(() => ctx.permissionPresets.setPreset({ sessionId: brandString<SessionId>('set-preset-absent'), preset: 'workspace-write' }))
      .toThrow(expect.objectContaining({ code: 'gateway/bad-request' }))
  })

  it('surfaces a listener veto during the switch with its own message', async () => {
    const ctx = await mountedStore()
    const session = (await ctx.agents.create({ sessionId: brandString<SessionId>('set-preset-veto') })).agent.session
    ctx.on('session/before-append', (_session, event) => {
      if (event.type === 'sandbox/mode') return new Error('close the terminal first')
    })

    expect(() => ctx.permissionPresets.setPreset({ sessionId: session.id, preset: 'danger-full-access' }))
      .toThrow(expect.objectContaining({ code: 'gateway/bad-request', message: 'close the terminal first' }))
  })

  it('surfaces a non-Error before-append throw as text', async () => {
    const ctx = await mountedStore()
    const session = (await ctx.agents.create({ sessionId: brandString<SessionId>('set-preset-string-throw') })).agent.session
    ctx.on('session/before-append', (_session, event) => {
      if (event.type === 'sandbox/mode') throw 'terminal lock busy'
    })

    expect(() => ctx.permissionPresets.setPreset({ sessionId: session.id, preset: 'danger-full-access' }))
      .toThrow(expect.objectContaining({ code: 'gateway/bad-request', message: 'terminal lock busy' }))
  })

  it('a wire call names only the Session, so no Agent notice is queued', async () => {
    const ctx = await mountedStore()
    const { agent } = await ctx.agents.create({ sessionId: brandString<SessionId>('set-preset-wire') })

    ctx.permissionPresets.setPreset({ sessionId: agent.session.id, preset: 'danger-full-access' })
    expect(ctx.permissionPresets.current(agent.session)).toBe('danger-full-access')
    expect(agent.session.snapshotEvents().some(event =>
      JSON.stringify(event).includes('changed the approval policy'))).toBe(false)
  })
})
