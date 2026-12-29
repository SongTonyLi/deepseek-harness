/** Running tool cards in the app: the live shell tail, elapsed time, and the rows the terminal can no longer repaint. */

import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { JobHandle, JobHooks, JobId, JobOutcome } from '@deepseek-ai/dsh-jobs'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { TOOL_RUNNING_ROW } from '../src/blocks.ts'
import { FADE_TICK_MS } from '../src/fade.ts'
import { bench, mountBenchTools, type Bench } from './bench.ts'

/** Scrollback erase: what a change above the viewport costs. */
const CLEAR_SCROLLBACK = '\u001b[3J'

/**
 * Mount the tool runtime and a `bash` tool whose card is a terminal card.
 * @param ctx - the bench context.
 */
async function composeShell(ctx: Context): Promise<void> {
  await mountBenchTools(ctx)
  ctx.tools.register({
    name: 'bash',
    description: 'shell',
    parameters: { type: 'object', properties: { command: { type: 'string' } } },
    output: { schema: { type: 'string' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
    execute: () => Promise.resolve('ok'),
    presentCall: args => ({ card: 'terminal', title: (args as { command: string }).command }),
  })
}

/**
 * Mount {@link composeShell} with the job registry and the plugin that logs job registrations.
 * @param ctx - the bench context.
 */
async function composeLiveShell(ctx: Context): Promise<void> {
  await composeShell(ctx)
  await ctx.plugin(LocalJobRegistry)
  await ctx.plugin(ToolJobs)
}

/**
 * Log that a job was registered for one call, without starting a job.
 * @param test - the running bench.
 * @param callId - the call named by the registration.
 * @param jobId - the registered job id.
 */
function logRegistration(test: Bench, callId: string, jobId = 'bash-gone' as JobId): void {
  test.session.append('job/registered', {
    jobId,
    owner: test.agent.id,
    kind: 'bash',
    label: callId,
    startedAt: Date.now(),
    toolCall: { callId: callId as ToolCallId, rootCallId: callId as ToolCallId },
  })
}

/**
 * Register a job that runs until stopped for one running call, and hand back its output writer.
 * @param test - the running bench.
 * @param callId - the call the job belongs to.
 * @param owner - the session owning the job; the bound one by default.
 * @returns the job id and its handle.
 */
function startShellJob(test: Bench, callId: string, owner = test.agent.id): { jobId: JobId; handle: JobHandle } {
  let handle: JobHandle | undefined
  const jobId = test.ctx.jobs.start({
    kind: 'bash',
    label: callId,
    owner,
    toolCall: { callId: callId as ToolCallId, rootCallId: callId as ToolCallId },
    run: (given): JobHooks => {
      handle = given
      let stop: (outcome: JobOutcome) => void = () => {}
      const done = new Promise<JobOutcome>((resolve) => { stop = resolve })
      return { cancel: () => { stop({ status: 'killed' }) }, done }
    },
  })
  return { jobId, handle: handle as JobHandle }
}

/**
 * Run the frame tick until no card is flowing out or fading.
 * @param test - the running bench.
 */
async function flowOut(test: Bench): Promise<void> {
  await test.settle()
  for (let frame = 0; frame < 300 && test.tickArmed(FADE_TICK_MS); frame += 1) {
    test.runTick(FADE_TICK_MS)
    await test.settle()
  }
}

/**
 * @param screen - one repaint.
 * @returns the card body rows, gutter included.
 */
function bodyRows(screen: string): string[] {
  return screen.split('\n').map(line => line.trim()).filter(line => line.startsWith('│'))
}

describe('a running card that has finished flowing out', () => {
  it('shows later output and longer elapsed time whole', async () => {
    const test = await bench({ running: true, toolRevealFrames: 6, before: composeLiveShell })
    try {
      test.appendToolCall('c-flow', 'bash', { command: 'pnpm test' })
      await flowOut(test)
      const { handle } = startShellJob(test, 'c-flow')
      handle.append('first result line\nsecond result line\nthird result line\n')
      await flowOut(test)
      const screen = await test.screen()
      expect(screen).toContain('first result line')
      expect(screen).toContain('third result line')
      test.tick(10_000)
      await test.settle()
      expect(await test.screen()).toMatch(/bash[^\n]* · 10s/u)
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })
})

describe('running cards above the viewport', () => {
  it.each([false, true])('never erase the scrollback for a clock or new output, reduced motion %s', async (reducedMotion) => {
    const test = await bench({ running: true, reducedMotion, before: composeLiveShell })
    try {
      test.terminal.resize(100, 20)
      const jobs: JobHandle[] = []
      for (let call = 0; call < 6; call += 1) {
        const id = `c-${String(call)}`
        test.appendToolCall(id, 'bash', { command: `sleep ${String(call)}` })
        jobs.push(startShellJob(test, id).handle)
        await test.settle()
      }
      for (const handle of jobs) handle.append('one\ntwo\nthree\n')
      await test.settle()
      const before = test.terminal.written.length
      for (let second = 0; second < 4; second += 1) {
        test.tick(1000)
        jobs[0]?.append(`more ${String(second)}\n`)
        await test.settle()
      }
      const written = test.terminal.written.slice(before)
      expect(written).not.toContain(CLEAR_SCROLLBACK)
      // The cards still inside the window keep counting.
      expect(written).toContain('4s')
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })
})

describe('the working line while it cannot be repainted', () => {
  it('holds its clock under an approval prompt, and counts again once it closes', async () => {
    const test = await bench({ running: true, reducedMotion: true, before: composeLiveShell })
    try {
      test.terminal.resize(100, 16)
      const command = Array.from({ length: 20 }, (_, line) => `echo ${String(line)}`).join('\n')
      test.appendToolCall('c-ask', 'bash', { command })
      const asked = test.ctx.waterfall(
        'approval/request',
        { agent: test.agent, toolName: 'bash', callId: 'c-ask' as ToolCallId },
        () => Promise.resolve<ApprovalOutcome>('unavailable'),
      )
      await test.settle()
      expect(await test.screen()).toContain('Allow bash?')
      const before = test.terminal.written.length
      for (let second = 0; second < 4; second += 1) {
        test.tick(1000)
        await test.settle()
      }
      expect(test.terminal.written.slice(before)).not.toContain(CLEAR_SCROLLBACK)
      test.terminal.type('\r')
      await expect(asked).resolves.toBe('allowed-once')
      await test.settle()
      test.tick(1000)
      await test.settle()
      expect(await test.screen()).toMatch(/Running [^\n]*· 5s/u)
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })

  it('holds its clock once other rows push it above the window', async () => {
    const test = await bench({ running: true, reducedMotion: true, before: composeLiveShell })
    try {
      test.terminal.resize(100, 16)
      test.appendToolCall('c-queue', 'bash', { command: 'sleep 60' })
      for (let index = 0; index < 14; index += 1) {
        const message = createUserMessage({ content: [{ type: 'text', text: `follow-up ${String(index)}` }], source: { kind: 'user' } })
        test.agent.inbox.append('next-turn', message)
        test.agent.ctx.emit('agent/inbox/inserted', { agent: test.agent, message })
      }
      await test.settle()
      const before = test.terminal.written.length
      for (let second = 0; second < 4; second += 1) {
        test.tick(1000)
        await test.settle()
      }
      expect(test.terminal.written.slice(before)).not.toContain(CLEAR_SCROLLBACK)
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })
})

describe('the live shell tail window', () => {
  it('stays three terminal rows for long lines and carriage-return progress', async () => {
    const test = await bench({ running: true, reducedMotion: true, before: composeLiveShell })
    try {
      test.appendToolCall('c-wide', 'bash', { command: 'curl -O file' })
      const { handle } = startShellJob(test, 'c-wide')
      handle.append(`${'a'.repeat(400)}\n${'b'.repeat(400)}\n`)
      for (let percent = 1; percent <= 30; percent += 1) handle.append(`\r${String(percent)}% received`)
      await test.settle()
      const rows = bodyRows(await test.screen())
      expect(rows).toHaveLength(4)
      expect(rows[1]).toMatch(/^│ a+…$/u)
      expect(rows[2]).toMatch(/^│ b+…$/u)
      expect(rows[3]).toBe('│ 30% received')
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })

  it.each(['a job the registry no longer has', 'a job another session owns'])('keeps elapsed time only for %s', async (which) => {
    const test = await bench({ running: true, reducedMotion: true, before: composeLiveShell })
    try {
      test.appendToolCall('c-gone', 'bash', { command: 'sleep 9' })
      let jobId = 'bash-gone' as JobId
      if (which === 'a job another session owns') {
        const other = await test.createChild({ id: 'session-other-owner' })
        const job = startShellJob(test, 'c-elsewhere', other.id)
        job.handle.append('not yours\n')
        jobId = job.jobId
      }
      logRegistration(test, 'c-gone', jobId)
      test.tick(2000)
      await test.settle()
      const screen = await test.screen()
      expect(screen).toContain(TOOL_RUNNING_ROW)
      expect(screen).toMatch(/bash[^\n]* · 2s/u)
      expect(screen).not.toContain('not yours')
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })
})

describe('the job link behind a live tail', () => {
  it('reads nothing for a call that has no running shell card', async () => {
    const test = await bench({ running: true, reducedMotion: true, before: composeLiveShell })
    try {
      const readAt = vi.spyOn(test.ctx.jobs, 'readAt')
      test.appendToolCall('c-done', 'bash', { command: 'true' })
      test.appendToolResult('c-done', [{ type: 'text', text: 'ok' }])
      test.appendToolCall('c-read', 'read', { path: 'notes.md' })
      for (const callId of ['c-nowhere', 'c-done', 'c-read']) logRegistration(test, callId)
      await test.settle()
      expect(readAt).not.toHaveBeenCalled()
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })

  it('reads nothing more once the card has its result', async () => {
    const test = await bench({ running: true, reducedMotion: true, before: composeLiveShell })
    try {
      test.appendToolCall('c-bg', 'bash', { command: 'pnpm run dev' })
      const { handle } = startShellJob(test, 'c-bg')
      test.appendToolResult('c-bg', [{ type: 'text', text: 'started in the background' }])
      const readAt = vi.spyOn(test.ctx.jobs, 'readAt')
      handle.append('listening\n')
      await test.settle()
      handle.append('request served\n')
      await test.settle()
      expect(readAt).not.toHaveBeenCalled()
      expect(await test.screen()).not.toContain('request served')
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })

  it('logs a read that fails unexpectedly and reads again on the next output', async () => {
    const test = await bench({ running: true, reducedMotion: true, before: composeLiveShell })
    try {
      test.appendToolCall('c-bad', 'bash', { command: 'make' })
      const { handle } = startShellJob(test, 'c-bad')
      const warn = vi.spyOn(test.ctx.logger, 'warn')
      vi.spyOn(test.ctx.jobs, 'readAt').mockImplementationOnce(() => { throw new Error('read broke') })
      handle.append('first\n')
      await test.settle()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('read broke'))
      handle.append('second\n')
      await test.settle()
      expect(bodyRows(await test.screen())).toEqual(['│ $ make', '│ first', '│ second', '│'])
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })

  it('shows only elapsed time without a job registry', async () => {
    const test = await bench({ running: true, reducedMotion: true, before: composeShell })
    try {
      test.appendToolCall('c-bare', 'bash', { command: 'sleep 9' })
      const warn = vi.spyOn(test.ctx.logger, 'warn')
      logRegistration(test, 'c-bare')
      test.tick(2000)
      await test.settle()
      const screen = await test.screen()
      expect(screen).toContain(TOOL_RUNNING_ROW)
      expect(screen).toMatch(/bash[^\n]* · 2s/u)
      expect(warn).not.toHaveBeenCalled()
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })
})

describe('a view switch while a call runs', () => {
  it('keeps the elapsed time on the card and the working line', async () => {
    const test = await bench({ running: true, reducedMotion: true, before: composeLiveShell })
    try {
      // The log stamps events with the wall clock, which a replay reads back.
      test.setNow(Date.now())
      test.appendToolCall('c-long', 'bash', { command: 'sleep 60' })
      const started = test.session.ownEvents().find(event => event.type === 'tool/call')?.time ?? 0
      test.setNow(started + 4000)
      test.tick(1000)
      await test.settle()
      expect(await test.screen()).toMatch(/bash[^\n]* · 5s/u)
      for (const line of ['/btw', '/parent']) {
        for (const char of line) test.terminal.type(char)
        test.terminal.type('\r')
        await test.settle()
      }
      const screen = await test.screen()
      expect(screen).toContain('back in session session-tui-test')
      expect(screen).toMatch(/bash sleep 60[^\n]* · 5s|bash[^\n]* · 5s/u)
      expect(screen).toMatch(/Running sleep 60 · 5s/u)
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })
})
