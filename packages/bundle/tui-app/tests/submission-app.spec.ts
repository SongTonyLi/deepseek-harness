/** Attachment admission under cancellation, service disposal, and overlapping editor actions. */
import type { Context } from '@deepseek-ai/cordis'
import { AttachmentId, AttachmentStore, type SaveFileAttachment } from '@deepseek-ai/dsh-attachment'
import CommandRuntime, { type CommandInvocation } from '@deepseek-ai/dsh-commands'
import { CompactionId, compactCheckpointSource } from '@deepseek-ai/dsh-compaction'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { bench, KEY, type Bench } from './bench.ts'

function send(test: Bench, line: string): void {
  for (const char of line) test.terminal.type(char)
  test.terminal.type(KEY.enter)
}

async function stage(test: Bench): Promise<void> {
  test.terminal.output = ''
  send(test, `/attach ${import.meta.filename}`)
  await expect.poll(() => test.terminal.text()).toContain('attached file submission-app.spec.ts')
}

/** File references need no backing storage for the real stored-part admission path. */
async function staged(commands = false) {
  const store = Object.create(AttachmentStore.prototype) as AttachmentStore
  store.saveFile = async (input: SaveFileAttachment) => ({
    attachmentId: AttachmentId('test-file'), bytes: input.data.byteLength, name: input.name ?? 'file',
  })
  const test = await bench()
  onTestFinished(async () => {
    test.app.stop()
    await test.ctx.fiber.dispose()
  })
  const provider = test.ctx.use({ apply(ctx: Context) { ctx.provide('attachments', store) } })
  await provider
  if (commands) await test.ctx.use(CommandRuntime)
  await stage(test)
  return { test, store, provider }
}

function deferAdmission(store: AttachmentStore) {
  const pending = Promise.withResolvers<Awaited<ReturnType<AttachmentStore['admitPromptContent']>>>()
  const original = store.admitPromptContent.bind(store)
  const admit = vi.spyOn(store, 'admitPromptContent').mockReturnValueOnce(pending.promise)
  onTestFinished(async () => {
    pending.resolve([])
    await Promise.allSettled([pending.promise])
  })
  return { admit, promise: pending.promise, reject: pending.reject, release: () => { pending.resolve(original(admit.mock.calls[0]![0])) } }
}

it('retains staged rows when commands are absent and the attachment provider unloads before sending', async () => {
  const { test, provider } = await staged()
  send(test, '/plan review')
  await provider.dispose()
  expect(test.ctx.get('attachments')).toBeUndefined()
  send(test, 'inspect the file')
  send(test, '/attach')
  await expect.poll(() => test.terminal.text()).toContain('attached: submission-app.spec.ts')
  expect(test.terminal.text()).toContain('unknown command /plan; attachments stayed pending')
  expect(test.terminal.text()).toContain('no attachment store is composed')
  expect(test.calls.followups).toEqual([])
})

it.each(['resolved', 'rejected'])('keeps a cancelled prompt pending after %s admission and lets the next attempt use it', async (outcome) => {
  const { test, store } = await staged()
  const pending = deferAdmission(store)
  send(test, 'cancel this prompt')
  expect(pending.admit).toHaveBeenCalledTimes(1)
  test.terminal.type(KEY.escape)
  if (outcome === 'resolved') pending.release()
  else pending.reject(new Error('storage offline'))
  await expect.poll(() => test.terminal.text()).toContain('prompt cancelled; attachments stayed pending')
  expect(test.calls.followups).toEqual([])
  expect(test.terminal.text()).not.toContain('storage offline')
  send(test, 'try again')
  await expect.poll(() => test.calls.followups).toHaveLength(1)
  expect(test.calls.followups[0]?.content).toEqual([
    ...pending.admit.mock.calls[0]![0],
    { type: 'text', text: 'try again' },
  ])
})

it('reports an unexpected admission failure and leaves the file staged', async () => {
  const { test, store } = await staged()
  vi.spyOn(store, 'admitPromptContent').mockRejectedValueOnce(new Error('disk unavailable'))
  send(test, 'try to send')
  await expect.poll(() => test.terminal.text()).toContain('prompt failed: disk unavailable; the prompt was not sent; attachments stayed pending')
  send(test, '/attach')
  await expect.poll(() => test.terminal.text()).toContain('attached: submission-app.spec.ts')
  expect(test.calls.followups).toEqual([])
})

it('rejects a queued clear and an edited follow-up while admission owns the file', async () => {
  const { test, store } = await staged()
  const pending = deferAdmission(store)
  // /attach serializes its work on a promise, so Enter on the prompt wins this turn of the event loop.
  send(test, '/attach clear')
  send(test, 'initial prompt')
  expect(pending.admit).toHaveBeenCalledTimes(1)
  const wait = 'wait for the attachment submission to finish'
  await expect.poll(() => test.terminal.text()).toContain(wait)
  const queued = createUserMessage({ content: [{ type: 'text', text: '/attach' }], source: { kind: 'user' } })
  test.agent.inbox.append('next-turn', queued)
  test.agent.ctx.emit('agent/inbox/inserted', { agent: test.agent, message: queued })
  test.terminal.type(KEY.up)
  expect(test.agent.inbox.nextTurn).toEqual([])
  test.terminal.type(KEY.enter)
  await expect.poll(() => (test.terminal.text().split(wait).length - 1)).toBe(2)
  expect(test.terminal.text()).not.toContain('attachments cleared')
  expect(test.terminal.text()).not.toContain('attached: submission-app.spec.ts')
  pending.release()
  await expect.poll(() => test.calls.followups).toHaveLength(1)
  expect(test.calls.followups[0]?.content.map(part => part.type)).toEqual(['file', 'text'])
  test.terminal.type(KEY.ctrlC)
  expect(test.agent.inbox.nextTurn).toEqual([queued])
})

it('leaves a prompt unsent when admission rejects after the terminal closes', async () => {
  const { test, store } = await staged()
  const pending = deferAdmission(store)
  send(test, 'read the attachment')
  expect(pending.admit).toHaveBeenCalledTimes(1)
  test.app.stop()
  pending.reject(new Error('late failure'))
  await expect(pending.promise).rejects.toThrow('late failure')
  expect(test.calls.followups).toEqual([])
})

it.each(['unknown', 'cancelled'])('never runs a handler for a late %s command after quit', async (kind) => {
  const { test, store } = await staged(true)
  const pending = deferAdmission(store)
  const handler = vi.fn(() => ({ kind: 'success' as const }))
  test.ctx.commands.register({ name: 'plan', description: 'Plan work', input: { hint: '<task>', attachments: true }, handler })
  const execution = vi.spyOn(test.ctx.commands, 'executeStored')
  send(test, kind === 'unknown' ? '/missing' : '/plan review')
  expect(execution).toHaveBeenCalledTimes(1)
  expect(pending.admit).toHaveBeenCalledTimes(kind === 'cancelled' ? 1 : 0)
  const signal = execution.mock.calls[0]?.[3]
  expect(signal?.aborted).toBe(false)
  test.app.stop()
  expect(signal?.aborted).toBe(true)
  const result = execution.mock.results[0]!
  if (result.type !== 'return') throw new Error('command did not return an execution promise')
  if (kind === 'cancelled') {
    pending.release()
    await expect(result.value).rejects.toMatchObject({ name: 'AbortError' })
  } else {
    await expect(result.value).resolves.toBeUndefined()
  }
  expect(handler).not.toHaveBeenCalled()
})

it('acknowledges an empty success and suppresses a second notice for an already rendered summary', async () => {
  const { test } = await staged(true)
  const input = { hint: '<text>', attachments: true }
  test.ctx.commands.register({ name: 'plan', description: 'Plan work', input, handler: () => ({ kind: 'success' }) })
  send(test, '/plan start')
  await expect.poll(() => test.terminal.text()).toContain('/plan done')
  await stage(test)
  test.appendPrompt('original task')
  test.ctx.commands.register({
    name: 'compact', description: 'Compact context', input,
    handler({ agent, commandId }: CommandInvocation) {
      const { session } = agent
      const seq = session.surface.nodes[0]!
      const fields = { compactionId: CompactionId('file-compaction'), turn: null, sourceCommandId: commandId }
      const opened = session.append('compaction/start', fields)
      const summary = session.append('compaction/summary', {
        ...fields, summary: [{ type: 'text', text: 'compact account' }], shadowedRange: { start: seq, end: seq },
        shadowedSeqs: [seq], shadowedTokenCount: 300, provider: 'test-provider', model: 'summary-model',
      })
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'checkpoint' }], source: compactCheckpointSource(fields.compactionId, commandId),
      }), { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [opened.seq, summary.seq, seq] })
      session.append('compaction/end', fields)
      return { kind: 'success', text: 'duplicate summary', sourceEventSeq: summary.seq }
    },
  })
  send(test, '/compact')
  await expect.poll(() => test.terminal.text()).toContain('context compacted by /compact')
  send(test, '/attach')
  await expect.poll(() => test.terminal.text()).toContain('nothing attached')
  expect(test.terminal.text()).not.toContain('duplicate summary')
})
