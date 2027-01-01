/** Permanent Session deletion through the terminal picker and the workspace registry. */

import { describe, expect, it, vi } from 'vitest'
import { buildSessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import WorkspaceRegistry, { WorkspaceSessionReleaseTimeoutError } from '@deepseek-ai/dsh-workspace'
import { deleteSession } from '../src/delete-session.ts'
import { KEY, bench, type Bench } from './bench.ts'

const oldId = SessionId('session-old')
const record = { header: { id: oldId, createdAt: 1 }, persisted: true, live: false }

async function setup() {
  const archived: SessionId[] = []
  const remove = vi.fn<(id: SessionId, options: { precondition(): Promise<boolean> }) => Promise<SessionId[]>>()
  const test = await bench({
    before(ctx) {
      ctx.provide('workspaceRegistry', { canDeleteSessions: true, archivedSessionIds: archived, deleteSession: remove } as never)
      ctx.provide('sessionQuery', { listSessions: () => Promise.resolve([record]) } as never)
    },
  })
  return { test, archived, remove }
}

async function select(test: Bench): Promise<void> {
  openDelete(test.terminal)
  await test.settle()
  test.terminal.type(KEY.enter)
  await test.settle()
}

function confirm(test: Bench): Promise<string> {
  test.terminal.type(KEY.down)
  test.terminal.type(KEY.enter)
  return test.screen()
}

function openDelete(terminal: { type(data: string): void }): void {
  for (const char of '/delete') terminal.type(char)
  terminal.type(KEY.enter)
}

describe('/delete', () => {
  it('shows the title, id and dependent sessions before deleting only the selected inactive session', async () => {
    const remove = vi.fn().mockResolvedValue(['session-old', 'session-child'])
    const test = await bench({
      before(ctx) {
        ctx.provide('workspaceRegistry', { canDeleteSessions: true, archivedSessionIds: [], deleteSession: remove } as never)
        ctx.provide('sessionQuery', {
          listSessions: () => Promise.resolve([
            { header: { id: 'session-tui-test', createdAt: 4 }, persisted: true },
            { header: { id: 'session-live', createdAt: 3 }, persisted: true, live: true },
            { header: { id: 'session-old', createdAt: 1 }, persisted: true },
          ]),
        } as never)
        vi.spyOn(ctx.sessionProjections, 'getProjectionsFromCache').mockReturnValue({ asOfSeq: -1, values: { title: 'Old chat' }, meta: {} })
      },
    })
    openDelete(test.terminal)
    expect(await test.screen()).toContain('Delete a session')
    test.terminal.type(KEY.enter)
    const confirmation = await test.screen()
    expect(confirmation).toContain('Old chat')
    expect(confirmation).toContain('session-old')
    expect(confirmation).toContain('subagents and side conversations')
    expect(remove).not.toHaveBeenCalled()
    test.terminal.type(KEY.down)
    test.terminal.type(KEY.enter)
    expect(await test.screen()).toContain('deleted session-old')
    expect(remove.mock.calls[0]?.[0]).toBe('session-old')
    expect(test.hostCalls).toEqual([])
  })

  it.each(['picker', 'confirmation', 'default'])('keeps history on cancellation at %s', async (step) => {
    const { test, remove } = await setup()
    openDelete(test.terminal)
    await test.settle()
    if (step !== 'picker') {
      test.terminal.type(KEY.enter)
      expect(await test.screen()).toContain('Untitled session')
    }
    test.terminal.type(step === 'default' ? KEY.enter : KEY.escape)
    await test.settle()
    expect(remove).not.toHaveBeenCalled()
  })

  it('reports unsupported storage without opening a picker', async () => {
    const test = await bench()
    openDelete(test.terminal)
    expect(await test.screen()).toContain('session deletion is unavailable')
  })

  it('reports an empty list when the only other session is archived', async () => {
    const { test, archived } = await setup()
    archived.push(oldId)
    openDelete(test.terminal)
    expect(await test.screen()).toContain('no inactive sessions')
  })

  it('refuses a session archived while confirmation is pending', async () => {
    const { test, archived, remove } = await setup()
    await select(test)
    archived.push(oldId)
    expect(await confirm(test)).toContain('no longer available')
    expect(remove).not.toHaveBeenCalled()
  })

  it('reports a refusal after lock acquisition rather than claiming success', async () => {
    const { test, archived, remove } = await setup()
    remove.mockImplementation(async (_id, options) => {
      archived.push(oldId)
      return await options.precondition() ? [oldId] : []
    })
    await select(test)
    expect(await confirm(test)).toContain('no longer available')
  })

  it.each([
    [new WorkspaceSessionReleaseTimeoutError(oldId, [oldId], 100), 'is busy'],
    [new Error('storage offline'), '/delete failed: storage offline'],
  ] as const)('reports a registry failure: %s', async (error, text) => {
    const { test, remove } = await setup()
    remove.mockRejectedValue(error)
    await select(test)
    expect(await confirm(test)).toContain(text)
  })

  it.each(['listing', 'selection', 'confirmation', 'locked', 'error'])('drops a stale command during %s', async (phase) => {
    const { test, remove } = await setup()
    const controller = new AbortController()
    const { signal } = controller
    const notice = vi.fn()
    let allowed: boolean | undefined
    remove.mockImplementation(async (_id, options) => {
      controller.abort()
      if (phase === 'error') throw new Error('stale failure')
      allowed = await options.precondition()
      return []
    })
    const task = deleteSession(test.ctx, test.session.id, signal, {
      held: () => [test.session.id],
      abandoned: () => signal.aborted,
      notice,
      pick: (_title, items) => {
        const confirmation = items.length === 2
        if (phase === (confirmation ? 'confirmation' : 'selection')) controller.abort()
        return Promise.resolve(items.at(-1))
      },
    })
    if (phase === 'listing') controller.abort()
    await task
    if (phase === 'locked') expect(allowed).toBe(false)
    expect(remove).toHaveBeenCalledTimes(phase === 'locked' || phase === 'error' ? 1 : 0)
    expect(notice.mock.calls).toEqual([['listing inactive sessions…']])
  })

  it('does not offer a parent view even if its listing is stale', async () => {
    const { test } = await setup()
    const pick = vi.fn()
    await deleteSession(test.ctx, test.session.id, new AbortController().signal, {
      held: () => [test.session.id, oldId],
      abandoned: () => false,
      notice: vi.fn(),
      pick,
    })
    expect(pick).not.toHaveBeenCalled()
  })

  it.each([true, false])('deletes through the workspace registry and respects a locked child: %s', async (locked) => {
    const child = SessionId('session-child')
    const fork = SessionId('session-fork')
    const headers = [
      buildSessionHeader(oldId, {}),
      buildSessionHeader(child, { parentSession: oldId, origin: 'subagent' }),
      buildSessionHeader(fork, { parentSession: oldId }),
    ]
    const stored = new Map(headers.map(header => [header.id, header]))
    const test = await bench({
      async before(ctx) {
        ctx.provide('storageDomain', {
          open: () => Promise.resolve({
            table: () => new Map(),
            global: {
              get: () => ({ initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [oldId] }),
              set: () => Promise.resolve(),
            },
            close: () => Promise.resolve(),
          }),
        } as never)
        ctx.provide('sessionPersistence', {
          capabilities: () => ({ delete: true }),
          list: () => Promise.resolve([...stored.values()].map(header => ({ header }))),
          stat: (id: SessionId) => Promise.resolve(stored.get(id)),
          reserveDeletion: (id: SessionId) => {
            if (locked && id === child) throw new SessionAlreadyOwnedError(id)
            return Promise.resolve({
              delete: () => { stored.delete(id); return Promise.resolve() },
              release: () => Promise.resolve(),
            })
          },
        } as never)
        await ctx.use(WorkspaceRegistry)
        ctx.provide('sessionQuery', { listSessions: () => Promise.resolve([record]) } as never)
      },
    })
    await select(test)
    expect(await confirm(test)).toContain(locked ? 'session-child is busy' : 'deleted session-old')
    expect([...stored.keys()]).toEqual(locked ? [oldId, child, fork] : [fork])
    expect(test.ctx.workspaceRegistry.pinnedSessionIds).toEqual(locked ? [oldId] : [])
  })
})
