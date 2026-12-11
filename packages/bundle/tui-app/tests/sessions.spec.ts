/** The `/sessions` and `/resume` list: root sessions newest first with cached or live titles. */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { describeSession, listSessionChoices } from '../src/sessions.ts'

const signal = new AbortController().signal

function record(id: string, createdAt: number, extra: Record<string, unknown> = {}): unknown {
  return { header: { id, createdAt, cwd: '/work', ...extra }, live: false, persisted: true }
}

describe('listSessionChoices', () => {
  it('returns nothing without a query engine', async () => {
    await expect(listSessionChoices(new Context(), 'session-a' as SessionId, signal)).resolves.toEqual([])
  })

  it('lists sessions and forks newest first with live or cached titles, hides subagents and the current session', async () => {
    const ctx = new Context()
    let titleReads = 0
    ctx.provide('sessionQuery', {
      listSessions: () => Promise.resolve([
        record('session-a', 50),
        record('session-child', 30, { parentSession: 'session-a' }),
        record('session-sub', 40, { origin: 'subagent' }),
        record('session-b', 20),
        record('session-c', 15),
      ]),
      readTitleSnapshots: () => {
        titleReads += 1
        return Promise.reject(new Error('listSessionChoices must not load session logs for titles'))
      },
    } as never)
    ctx.provide('sessions', {
      get: (id: string) => id === 'session-child' ? { id } : undefined,
    } as never)
    ctx.provide('sessionProjections', {
      getProjections: () => ({ values: { title: 'Live title' } }),
      getProjectionsFromCache: (header: SessionHeader, keys: string[], options: { acceptLowerFormatVersion?: boolean }) => {
        expect(keys).toEqual(['title'])
        expect(options.acceptLowerFormatVersion).toBe(true)
        if (header.id === 'session-b') return { values: { title: 'Cached' } }
        if (header.id === 'session-c') return { values: { title: 'Predecessor' } }
        return undefined
      },
    } as never)
    const choices = await listSessionChoices(ctx, 'session-a' as SessionId, signal)
    expect(titleReads).toBe(0)
    expect(choices).toEqual([
      { id: 'session-child', title: 'Live title', cwd: '/work', createdAt: 30 },
      { id: 'session-b', title: 'Cached', cwd: '/work', createdAt: 20 },
      { id: 'session-c', title: 'Predecessor', cwd: '/work', createdAt: 15 },
    ])
  })

  it('returns nothing when only the current session is persisted', async () => {
    const ctx = new Context()
    ctx.provide('sessionQuery', {
      listSessions: () => Promise.resolve([record('session-a', 50)]),
    } as never)
    await expect(listSessionChoices(ctx, 'session-a' as SessionId, signal)).resolves.toEqual([])
  })

  it('lists rewind children but excludes archived and side sessions', async () => {
    const ctx = new Context()
    ctx.provide('sessionQuery', {
      listSessions: () => Promise.resolve([
        record('session-main', 4),
        record('session-rewound', 3, { origin: 'rewind' }),
        record('session-archived', 2, { origin: 'rewind' }),
        record('session-side', 1, { origin: 'side' }),
      ]),
    } as never)
    ctx.provide('workspaceRegistry', { archivedSessionIds: ['session-archived'] } as never)
    await expect(listSessionChoices(ctx, 'session-main' as SessionId, signal)).resolves.toEqual([
      { id: 'session-rewound', title: undefined, cwd: '/work', createdAt: 3 },
    ])
  })

  it('falls through an empty live title to the cache, and treats a blank cache row as missing', async () => {
    const ctx = new Context()
    ctx.provide('sessionQuery', {
      listSessions: () => Promise.resolve([record('session-live', 2), record('session-blank', 1)]),
    } as never)
    ctx.provide('sessions', {
      get: (id: string) => id === 'session-live' ? { id } : undefined,
    } as never)
    ctx.provide('sessionProjections', {
      getProjections: () => ({ values: { title: null } }),
      getProjectionsFromCache: (header: SessionHeader) => (
        header.id === 'session-live'
          ? { values: { title: 'From cache' } }
          : { values: { title: '' } }
      ),
    } as never)
    await expect(listSessionChoices(ctx, 'session-other' as SessionId, signal)).resolves.toEqual([
      { id: 'session-live', title: 'From cache', cwd: '/work', createdAt: 2 },
      { id: 'session-blank', title: undefined, cwd: '/work', createdAt: 1 },
    ])
  })
})

describe('describeSession', () => {
  it('labels by title or id and lists the date and workspace', () => {
    expect(describeSession({ id: 'session-a' as SessionId, title: 'Chat', cwd: '/work', createdAt: Date.UTC(2026, 8, 15, 9, 30) }))
      .toEqual({ label: 'Chat', description: '2026-09-15 09:30 · /work' })
    expect(describeSession({ id: 'session-b' as SessionId, title: undefined, cwd: undefined, createdAt: 0 }))
      .toEqual({ label: 'session-b', description: '1970-01-01 00:00' })
  })
})
