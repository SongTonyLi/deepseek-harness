/** Terminal selections and asynchronous command results across session changes. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentDescendantListEntry } from '@deepseek-ai/dsh-subagent'
import { expect, it, onTestFinished, vi } from 'vitest'
import { bench, KEY, type Bench } from './bench.ts'
import { listed, provideTeam } from './team-bench.ts'

async function open(options: Parameters<typeof bench>[0] = {}): Promise<Bench> {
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

function submit(test: Bench, line: string): void {
  for (const char of line) test.terminal.type(char)
  test.terminal.type(KEY.enter)
}

it('reports missing selectors and delegates a bare sandbox command without a container picker', async () => {
  const test = await open({ unselected: true })
  submit(test, '/team on')
  submit(test, '/preset')
  submit(test, '/effort')
  submit(test, '/sandbox')
  const screen = await test.screen()
  expect(screen).toContain('Agent Teams are not enabled in this composition')
  expect(screen).toContain('no agent preset registry is composed')
  expect(screen).toContain('no model catalog is composed')
  expect(screen).toContain('unknown command /sandbox')
  expect(test.agent.model.current()).toBeUndefined()
})

it('keeps the team enabled when the service rejects a mode change', async () => {
  const test = await open({ before(ctx) { provideTeam(ctx) } })
  vi.spyOn(test.ctx.agentTeams, 'setEnabled').mockRejectedValueOnce(new Error('team mode locked'))
  submit(test, '/team off')
  expect(await test.screen()).toContain('team mode locked')
  expect(test.ctx.agentTeams.isEnabled(test.agent)).toBe(true)
})

it('excludes broken presets, cancels a picker with no active preset, and selects a typed id', async () => {
  const select = vi.fn((_agent: Agent, id: string) => Promise.resolve(id))
  const list = vi.fn().mockResolvedValueOnce([{ id: 'offline', broken: 'unavailable' }]).mockResolvedValue([{ id: 'chat' }])
  const test = await open({ before(ctx) {
    ctx.provide('agentPresets', { list, composedPreset: () => undefined, select } as never)
  } })
  submit(test, '/preset')
  await expect.poll(() => test.terminal.text()).toContain('no selectable agent presets')
  submit(test, '/preset')
  await expect.poll(() => test.terminal.text()).toContain('Choose before the first turn')
  test.terminal.type(KEY.escape)
  await test.settle()
  expect(select).not.toHaveBeenCalled()
  submit(test, '/preset chat')
  await expect.poll(() => test.terminal.text()).toContain('agent preset: chat')
  expect(select).toHaveBeenCalledExactlyOnceWith(test.agent, 'chat')
})

it.each(['/preset chat', '/retry'])('keeps a late %s failure out of the new session and editor', async (command) => {
  const pending = Promise.withResolvers<never>()
  const failure = new Error('old session rejected selection')
  const action = vi.fn(() => pending.promise)
  const test = await open({ before(ctx) {
    ctx.provide('agentPresets', { select: action } as never)
    ctx.provide('sessionContinuation', { retry: action } as never)
  } })
  onTestFinished(async () => {
    pending.reject(failure)
    await Promise.allSettled([pending.promise])
  })
  submit(test, command)
  expect(action).toHaveBeenCalledTimes(1)
  submit(test, '/new')
  await expect.poll(() => test.terminal.text()).toContain('new session: session session-opened-1')
  pending.reject(failure)
  await test.settle()
  expect(await test.screen()).not.toContain('old session rejected selection')
  submit(test, 'next prompt')
  expect(test.calls.followups.map(message => message.content)).toEqual([[{ type: 'text', text: 'next prompt' }]])
})

it('discards an old subagent listing and its address lookup failure after a session switch', async () => {
  const test = await open({ subagents: async () => [] })
  await test.settle()
  const listing = Promise.withResolvers<SubagentDescendantListEntry[]>()
  onTestFinished(async () => {
    listing.resolve([])
    await listing.promise
  })
  const runtime = test.ctx.subagents
  const list = vi.spyOn(runtime, 'listDescendants').mockReturnValueOnce(listing.promise)
  submit(test, '/subagents')
  expect(list).toHaveBeenCalledExactlyOnceWith(test.session.id, expect.any(AbortSignal))
  submit(test, '/new')
  await expect.poll(() => test.terminal.text()).toContain('new session: session session-opened-1')
  const root = vi.spyOn(runtime, 'rootOf').mockImplementationOnce(() => { throw new Error('former root unavailable') })
  listing.resolve([listed('previous-child', 'previous worker')])
  await test.settle()
  expect(root).toHaveBeenCalledWith(test.agent)
  const screen = await test.screen()
  expect(screen).not.toContain('former root unavailable')
  expect(screen).not.toContain('previous worker')
  expect(test.hostCalls).toEqual(['create'])
})

it('lists skills in the launch directory for a resident child without a recorded cwd', async () => {
  const list = vi.fn(async () => [])
  const test = await open({
    before(ctx) { ctx.provide('skills', { list } as never) },
    subagents: async () => [listed('child-no-cwd', 'child worker')],
  })
  const { agent: child } = await test.ctx.agents.create({
    sessionId: SessionId('child-no-cwd'),
    meta: { parentSession: test.session.id, origin: 'subagent', delegationDepth: 1 },
  })
  expect(child.session.header.cwd).toBeUndefined()
  submit(test, '/subagents')
  await test.settle()
  test.terminal.type(KEY.enter)
  await expect.poll(() => test.hostCalls).toContain('observe-resident:child-no-cwd')
  submit(test, '/skills')
  await expect.poll(() => test.terminal.text()).toContain('no skills are available')
  expect(list).toHaveBeenCalledWith({ cwd: '/work', scope: child })
})

it('saves two custom colors while the active todo stays visible', async () => {
  const todos = [{ content: 'check active palette', status: 'pending' as const }]
  const test = await open({ color: true, depth: 'truecolor', projections: {
    getProjections: () => ({ asOfSeq: 1, values: { todos } }),
    onChanged: () => () => {},
  } })
  test.session.append('turn/start', { turn: 1 })
  test.session.append('todo/write', { todos })
  expect(await test.screen()).toContain('○ check active palette')
  submit(test, '/theme')
  await expect.poll(() => test.terminal.text()).toContain('Customize colors')
  const press = (...keys: string[]): void => { for (const key of keys) test.terminal.type(key) }
  const typeHex = (hex: string): void => { for (const char of hex) test.terminal.type(char) }
  press(KEY.up, KEY.enter, KEY.enter)
  typeHex('#123456')
  press(KEY.enter, KEY.down, KEY.enter)
  typeHex('#654321')
  press(KEY.enter, KEY.up, KEY.up, KEY.enter)
  await expect.poll(() => test.terminal.text()).toContain('theme: Tokyo Night with 2 custom colors')
  expect(test.themeSaves).toEqual([{ preset: 'tokyo-night', colors: { accent: '#123456', heading: '#654321' } }])
  expect(await test.screen()).toContain('○ check active palette')
})
