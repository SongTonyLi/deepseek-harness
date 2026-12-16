/** Team and subagent navigation as the live roster changes. */
import type { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SubagentError, type SubagentDescendantListEntry } from '@deepseek-ai/dsh-subagent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { bench, KEY, mountBenchTools, type Bench } from './bench.ts'
import { listed, provideTeam } from './team-bench.ts'

async function start(options: Parameters<typeof bench>[0]): Promise<Bench> {
  const test = await bench(options)
  onTestFinished(async () => {
    try {
      test.app.stop()
    } finally {
      await test.ctx.fiber.dispose()
    }
  })
  return test
}

function send(test: Bench, line: string): void {
  for (const char of line) test.terminal.type(char)
  test.terminal.type(KEY.enter)
}

describe('Team navigation', () => {
  it('toggles the automatic summary off, back on, then off again without changing Team mode', async () => {
    const test = await start({ before(ctx) { provideTeam(ctx, () => [listed('ada', 'Ada')]) } })
    const summary = 'team · 1 teammate'
    expect(await test.screen()).toContain(summary)
    send(test, '/team-panel')
    expect(await test.screen()).not.toContain(summary)
    send(test, '/team-panel')
    expect(await test.screen()).toContain(summary)
    send(test, '/team-panel')
    const screen = await test.screen()
    expect(screen).not.toContain(summary)
    expect(screen).toContain('✦ team · /team-play')
  })

  it('can reveal an empty automatic summary even without a tool registry', async () => {
    const test = await start({ before(ctx) { provideTeam(ctx) } })
    send(test, '/team-panel')
    send(test, '/team-tools')
    const screen = await test.screen()
    expect(screen).toContain('no teammates or shared tasks yet')
    expect(screen).toContain('no Agent Teams tools are visible to this agent')
  })

  it('lists scoped and shared task tools, and plays only scoped calls with unaddressed arguments', async () => {
    const tool = (name: string) => defineTool({
      name, description: `Use ${name}`, parameters: {},
      output: { schema: { type: 'string' }, render: () => [] },
      execute: async () => '',
    })
    const shared = [tool('read'), tool('team_task_list')]
    const scoped = [...shared, tool('coordinate')]
    const test = await start({ async before(ctx) {
      provideTeam(ctx)
      await mountBenchTools(ctx)
      vi.spyOn(ctx.tools, 'getAll').mockImplementation(agent => agent === undefined ? shared : scoped)
    } })
    send(test, '/team-tools')
    const tools = await test.screen()
    expect(tools).toContain('Use team_task_list')
    expect(tools).toContain('Use coordinate')
    expect(tools).not.toContain('Use read')
    test.appendToolCall('read-call', 'read', { path: 'ordinary.txt' })
    test.appendToolCall('team-call', 'coordinate', { note: 'review ready' })
    send(test, '/team-play')
    await test.settle()
    const room = test.terminal.text().split('team play ·').at(-1)
    expect(room).toContain('note: review ready')
    expect(room).not.toContain('ordinary.txt')
  })

  it.each([false, true])('redraws a running member and handles Team mode ending, reduced motion: %s', async (reducedMotion) => {
    let mode = { enabled: true }
    const test = await start({ reducedMotion, before(ctx) { mode = provideTeam(ctx, () => [listed('ada', 'Ada')]) } })
    const child = await test.createChild({ id: 'ada' })
    child.setStatus('running')
    await test.settle()
    send(test, '/team-play')
    await test.settle()
    const room = test.terminal.text()
    expect(room).toContain('1 teammate · 1 working')
    if (reducedMotion) expect(room).toContain('● Ada')
    else expect(room).not.toContain('● Ada')
    mode.enabled = false
    test.session.append('team/mode', { enabled: false })
    test.terminal.type(KEY.down)
    await test.settle()
    expect(test.terminal.text()).toContain('0 teammates · 0 working')
  })

  it('renames existing activity rows on joining a team, preserving a note only where one exists', async () => {
    const entries = [listed('ada', 'Ada'), listed('lin', 'Lin')]
    const test = await start({ before(ctx) { provideTeam(ctx, () => entries).enabled = false } })
    const ada = await test.createChild({ id: 'ada' })
    const lin = await test.createChild({ id: 'lin' })
    await test.settle()
    ada.append('turn/start', { turn: 1 })
    lin.append('turn/start', { turn: 1 })
    ada.session.append('assistant/message', {
      stream: [], turn: 1, step: 1,
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Reading the logs.' }], source: { provider: 'test', model: 'test-model' } }),
    }, { surfaceOp: 'append' })
    expect(await test.screen()).toContain('Ada › Reading the logs.')
    send(test, '/team on')
    await test.settle()
    const screen = await test.screen()
    expect(screen).toContain('Ada · teammate › Reading the logs.')
    expect(screen).toContain('Lin · teammate')
    expect(screen).not.toContain('Lin · teammate ›')
  })
})

describe('live descendant listings', () => {
  it('keeps a local listing if its provider unloads before root address discovery', async () => {
    const listing = Promise.withResolvers<SubagentDescendantListEntry[]>()
    const test = await start({ async before(ctx) {
      await ctx.plugin({
        apply(owner: Context) {
          owner.provide('subagents', {
            listDescendants: async () => {
              await owner.fiber.dispose()
              return listing.promise
            },
          } as never)
        },
      })
    } })
    listing.resolve([listed('kid', 'Local child')])
    await test.settle()
    expect(test.ctx.get('subagents')).toBeUndefined()
    const screen = await test.screen()
    expect(screen).toContain('subagents · 1 listed · Local child')
    expect(screen).not.toContain('subagent listing failed')
  })

  it('reports a failed root lookup beside the usable local listing', async () => {
    const test = await start({
      subagents: () => Promise.resolve([listed('local', 'Local child')]),
      before(ctx) {
        ctx.subagents.rootOf = () => { throw new Error('root lookup failed') }
      },
    })
    const screen = await test.screen()
    expect(screen).toContain('subagents · 1 listed · Local child')
    expect(screen).toContain('address lookup: root lookup failed')
  })

  it('uses an address by itself for an unlabeled child in the activity row, panel and opened view', async () => {
    const row: SubagentDescendantListEntry = {
      kind: 'child', id: SessionId('child-a'), parentId: SessionId('session-tui-test'), depth: 1,
      mode: 'one-shot', activity: 'running', hasChildren: false, path: 'worker-a',
    }
    const test = await start({ subagents: id => Promise.resolve(id === row.parentId ? [row] : []) })
    const child = await test.createChild({ id: row.id, owner: test.agent })
    await test.settle()
    child.append('turn/start', { turn: 1 })
    test.terminal.type(KEY.shiftDown)
    const frame = await test.screen()
    expect(frame).toContain('worker-a · one-shot · resident')
    expect(frame).not.toContain('undefined')
    expect(frame.match(/worker-a/gu)).toHaveLength(2)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.hostCalls).toContain('observe-resident:child-a')
    expect(await test.screen()).toContain('subagent worker-a')
  })

  it('excludes independent children from the quit census but propagates other owner failures', async () => {
    const test = await start({ subagents: () => Promise.resolve([]) })
    const independent = await test.createChild()
    const owned = await test.createChild({ owner: test.agent })
    independent.setStatus('running')
    owned.setStatus('running')
    const root = test.ctx.subagents.rootOf.bind(test.ctx.subagents)
    let failure: Error = new SubagentError('not delegated', 'UNAUTHORIZED')
    test.ctx.subagents.rootOf = (agent) => {
      if (agent === independent.agent) throw failure
      return root(agent)
    }
    try {
      expect(test.app.liveWork().subagents).toBe(1)
      failure = new SubagentError('closing', 'DRAINING')
      expect(() => test.app.liveWork()).toThrow(failure)
      failure = new Error('registry failure')
      expect(() => test.app.liveWork()).toThrow(failure)
    } finally {
      test.ctx.subagents.rootOf = root
    }
  })

  it('retries discovery for the current session after the former session listing rejects', async () => {
    const pending = Promise.withResolvers<SubagentDescendantListEntry[]>()
    const requests: SessionId[] = []
    const test = await start({ subagents(id) {
      requests.push(id)
      if (requests.length === 1) return pending.promise
      return Promise.resolve([{ ...listed('new-child', 'New worker'), parentId: id }])
    } })
    onTestFinished(async () => {
      pending.resolve([])
      await Promise.allSettled([pending.promise])
    })
    send(test, '/new')
    await test.settle()
    expect(requests).toEqual(['session-tui-test'])
    pending.reject(new Error('obsolete listing'))
    await test.settle()
    test.tick()
    await test.settle()
    expect(requests).toEqual(['session-tui-test', 'session-opened-1'])
    const frame = await test.screen()
    expect(frame).toContain('New worker')
    expect(frame).not.toContain('obsolete listing')
  })
})
