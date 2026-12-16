/** Keyboard, pointer, and session navigation during pending work. */
import { AttachmentId, type AttachmentAdmissionPart } from '@deepseek-ai/dsh-attachment'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { bench, KEY, type Bench } from './bench.ts'
import { listed } from './team-bench.ts'

const wheel = '\u001b[<64;10;10M'
const parentKey = '\u0010'
const waiting = 'wait for the attachment submission to finish'

async function start(options: Parameters<typeof bench>[0], drain?: () => Promise<void>): Promise<Bench> {
  const test = await bench(options)
  onTestFinished(async () => {
    try {
      test.app.stop()
    } finally {
      try {
        await drain?.()
      } finally {
        await test.ctx.fiber.dispose()
      }
    }
  })
  return test
}

function submit(test: Bench, line: string): void {
  for (const char of line) test.terminal.type(char)
  test.terminal.type(KEY.enter)
}

function enqueue(test: Bench, text: string) {
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
  test.agent.inbox.append('next-turn', message)
  test.agent.ctx.emit('agent/inbox/inserted', { agent: test.agent, message })
  return message
}

describe('queued follow-ups', () => {
  it('walks to the ends, clamps the arrows, and preserves the selected prompt through a Tab cycle', async () => {
    const test = await start({ running: true })
    const first = enqueue(test, 'first')
    const middle = enqueue(test, 'middle')
    const last = enqueue(test, 'last')
    for (const key of [KEY.shiftUp, KEY.end, KEY.down, KEY.up, KEY.tab, KEY.shiftTab, KEY.enter]) test.terminal.type(key)
    expect(test.calls.steers).toEqual([middle])
    expect(test.agent.inbox.nextTurn).toEqual([first, last])
    for (const key of [KEY.end, KEY.home, KEY.up, 'i']) test.terminal.type(key)
    expect(test.calls.injections).toEqual([first])
    expect(test.agent.inbox.nextTurn).toEqual([last])
  })

  it.each(['e', KEY.enter])('refuses a prompt claimed before the selected action %j', async (key) => {
    const test = await start({ running: true })
    const original = enqueue(test, 'already claimed')
    test.terminal.type(KEY.shiftUp)
    test.agent.inbox.remove(original.id)
    test.terminal.type(key)
    expect(await test.screen()).toContain('that queued prompt was already claimed')
    expect(test.calls.steers).toEqual([])
    submit(test, 'next')
    expect(test.calls.followups[0]?.content).toEqual([{ type: 'text', text: 'next' }])
  })

  it('restores an unfinished edit to its original inbox when entering a child view', async () => {
    const test = await start({ subagents: () => Promise.resolve([listed('child', 'Review')]) })
    const child = await test.createChild({ id: 'child' })
    const childFollowup = vi.spyOn(child.agent, 'followup')
    await test.settle()
    const queued = enqueue(test, 'original')
    test.terminal.type(KEY.up)
    test.terminal.type(' revision')
    expect(test.agent.inbox.nextTurn).toEqual([])
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.hostCalls).toContain('observe-resident:child')
    expect(test.agent.inbox.nextTurn).toEqual([queued])
    submit(test, 'child prompt')
    expect(childFollowup).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      content: [{ type: 'text', text: 'child prompt' }],
    }))
    expect(test.calls.followups).toHaveLength(1)
  })
})

describe('navigation during admission', () => {
  it('blocks a pending session picker, child entry and return to a parent until admission settles', async () => {
    const listing = Promise.withResolvers<undefined>()
    const admission = Promise.withResolvers<undefined>()
    const listSessions = vi.fn(async () => {
      await listing.promise
      return [{ header: { id: 'other', createdAt: 10, cwd: '/elsewhere' } }]
    })
    const admitPromptContent = vi.fn(async (parts: readonly AttachmentAdmissionPart[]) => {
      await admission.promise
      return parts
    })
    const test = await start({
      projections: 'none',
      subagents: () => Promise.resolve([listed('child', 'Review')]),
      before(ctx) {
        ctx.provide('sessionQuery', { listSessions } as never)
        ctx.provide('attachments', {
          saveFile: ({ name, data }: { name: string; data: Uint8Array }) => Promise.resolve({ attachmentId: AttachmentId('file'), name, bytes: data.byteLength }),
          admitPromptContent,
        } as never)
      },
    }, async () => {
      listing.resolve(undefined)
      admission.resolve(undefined)
      await Promise.allSettled([
        ...listSessions.mock.results.flatMap(result => result.type === 'return' ? [result.value] : []),
        ...admitPromptContent.mock.results.flatMap(result => result.type === 'return' ? [result.value] : []),
      ])
    })
    submit(test, '/btw')
    await test.settle()
    submit(test, `/attach ${import.meta.filename}`)
    await expect.poll(() => test.terminal.text()).toContain('attached file navigation-coverage.spec.ts')
    submit(test, '/sessions')
    submit(test, 'check this')
    await expect.poll(() => admitPromptContent.mock.calls.length).toBe(1)
    listing.resolve(undefined)
    await expect.poll(() => test.terminal.text()).toContain('Switch to a session')
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(await test.screen()).toContain(waiting)
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.enter)
    test.terminal.type(parentKey)
    expect((await test.screen()).split(waiting)).toHaveLength(4)
    expect(test.hostCalls).toEqual(['aside:session-tui-test'])
    admission.resolve(undefined)
    await expect.poll(() => test.calls.followups).toHaveLength(1)
    test.terminal.type(parentKey)
    await test.settle()
    expect(await test.screen()).toContain('btw ended · back in session session-tui-test')
  })

  it('leaves staged files behind and reports a side-agent release failure on return', async () => {
    const test = await start({
      disposeFailure: 'close failed',
      before(ctx) {
        ctx.provide('attachments', {
          saveFile: () => Promise.resolve({ attachmentId: AttachmentId('file'), name: 'notes.txt', bytes: 1 }),
        } as never)
      },
    })
    submit(test, `/attach ${import.meta.filename}`)
    await expect.poll(() => test.terminal.text()).toContain('attached file navigation-coverage.spec.ts')
    submit(test, '/btw')
    await test.settle()
    expect(await test.screen()).toContain('1 pending attachment(s) stayed with the parent session')
    test.terminal.type(parentKey)
    await test.settle()
    expect(await test.screen()).toContain('releasing the btw side agent failed: close failed')
    expect(test.opened[1]?.disposed).toBe(1)
  })
})

describe('docked regions', () => {
  it('keeps the wheel out of an empty conversation and an open plugin picker', async () => {
    const test = await start({ clickableKeys: true, before(ctx) {
      ctx.provide('pluginManager', {
        listPlugins: () => Promise.resolve([]),
        listBundles: () => Promise.resolve([]),
      } as never)
    } })
    test.terminal.type(wheel)
    expect(await test.screen()).toContain('nothing in the transcript to read yet')
    test.appendPrompt('read this')
    submit(test, '/plugins')
    await test.settle()
    test.terminal.type(wheel)
    expect(await test.screen()).toContain('Bundles (0)')
    expect(test.terminal.written).not.toContain('\u001b[?1049h')
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(await test.screen()).not.toContain('Bundles (0)')
    submit(test, 'back to input')
    expect(test.calls.followups[0]?.content).toEqual([{ type: 'text', text: 'back to input' }])
  })

  it('reports failed child title lookup as a navigation notice instead of an unhandled rejection', async () => {
    const test = await start({
      subagents: () => Promise.resolve([listed('child', 'Review')]),
      before(ctx) {
        ctx.provide('sessionTitle', {
          get(session: Session) {
            if (session.id === 'child') throw new Error('title unavailable')
            return undefined
          },
        } as never)
      },
    })
    await test.settle()
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(await test.screen()).toContain('subagent details failed: title unavailable')
  })
})
