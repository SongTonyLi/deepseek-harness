/** The terminal application over a scripted Agent: rendering, keys, commands, and the two interaction seams. */

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { JobHandle, JobHooks, JobOutcome } from '@deepseek-ai/dsh-jobs'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { createAssistantMessage, createSystemMessage, createToolResultMessage, createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentDescendantListEntry } from '@deepseek-ai/dsh-subagent'
import type { TodoItem } from '@deepseek-ai/dsh-tool-todo/client'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { defineTool } from '@deepseek-ai/dsh-tools'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions'
import { TOOL_RUNNING_ROW } from '../src/blocks.ts'
import { SET_TERMINAL_DEFAULT_CURSOR } from '../src/editor.ts'
import { FADE_TICK_MS } from '../src/fade.ts'
import { ENTRY_HINTS, ESCAPE_HANDOFF_MS, FOCUS_REGIONS, HINTS, KEY_LINES, QUEUE_ENTRY_HINT, REGION_LABELS, entryHints, widestHint } from '../src/keys.ts'
import { READER_HINTS, TOO_SMALL } from '../src/reader.ts'
import { PAGE_CLOSE_HINT } from '../src/screen-page.ts'
import { TEAM_PLAY_HINTS } from '../src/team-play.ts'
import { TODOS_PAGE_HINTS } from '../src/todos-page.ts'
import { ACTIVITY_SPINNERS, SPINNER_CYCLE, TOOL_SPINNERS, shimmer, spinnerFrame, type ActivityStatus } from '../src/spinner.ts'
import { createPalette } from '../src/style.ts'
import { TODO_GLYPH } from '../src/todos.ts'
import { NO_WORK } from '../src/quit.ts'
import { NOTHING_TO_READ_TOAST, QUIT_TOAST } from '../src/toast.ts'
import { foldMarker } from '../src/transcript.ts'
import { BENCH_NOW, BENCH_SPINNER_MS, KEY, bench, mountBenchTools, spinning, type Bench, type BenchChild } from './bench.ts'
import type { BoundSession } from '../src/app.ts'
import { testContextSource } from './message-sources.ts'

function typeLine(terminal: { type(data: string): void }, text: string): void {
  for (const char of text) terminal.type(char)
  terminal.type(KEY.enter)
}

/** A projection registry stub whose projection read the test controls. */
function projectionsStub(values: () => Record<string, unknown>): NonNullable<Exclude<Parameters<typeof bench>[0], undefined>['projections']> {
  return {
    getProjections: () => ({ asOfSeq: 1, values: values() }),
    onChanged() { return () => {} },
  }
}

/** Open a turn and log `next` as the current todo list. */
function writeTodos(test: Bench, next: TodoItem[], turn = 1): void {
  test.session.append('turn/start', { turn })
  test.session.append('todo/write', { todos: next })
}

/**
 * The glyph each indicator labelled `label` draws in `kind`'s animation, top to bottom.
 * @param screen - one complete frame.
 * @param label - the text after each indicator's glyph and its space.
 * @param kind - the activity status the indicators draw, or `tool` for a card, subagent row, or todo row.
 * @returns one glyph per indicator.
 */
function glyphsOf(screen: string, label: string, kind: ActivityStatus | 'tool'): string[] {
  return Array.from(screen.matchAll(new RegExp(spinning(label, kind).source, 'gu')), match => match[0].slice(0, 1))
}

/**
 * Step the spinner tick through one whole cycle and require, at every
 * instant, that the indicators on screen all draw different glyphs.
 * @param test - the bench whose screen is read.
 * @param count - how many indicators the screen draws.
 * @param glyphs - reads each indicator's glyph off one complete frame.
 */
async function expectDistinctGlyphs(test: Bench, count: number, glyphs: (screen: string) => readonly string[]): Promise<void> {
  for (let step = 0; step < SPINNER_CYCLE; step += 1) {
    const drawn = glyphs(await test.screen())
    expect(drawn, `instant ${String(step)}`).toHaveLength(count)
    expect(new Set(drawn).size, `instant ${String(step)}: ${drawn.join(' ')}`).toBe(count)
    test.runTick(BENCH_SPINNER_MS)
  }
}

/** A system prompt longer than any fold budget. */
const RULES = Array.from({ length: 6 }, (_, index) => `rule ${String(index)}`).join('\n')

describe('TuiApp', () => {
  it('draws the header, footer, and a submitted prompt, and hands the prompt to the idle Agent', async () => {
    const test = await bench()
    await test.settle()
    expect(test.terminal.started).toBe(true)
    expect(test.terminal.title).toBe('dsh · /work')
    const screen = test.terminal.text()
    expect(screen).toContain('session session-tui-test')
    expect(screen).toContain('test-model · /work')
    expect(screen).not.toContain('effort default')

    typeLine(test.terminal, 'hello there')
    await test.settle()
    expect(test.calls.followups.map(message => message.content)).toEqual([[{ type: 'text', text: 'hello there' }]])
    expect(test.terminal.text()).toContain('❯ hello there')
    // The durable echo of that same message is not drawn twice.
    const [submitted] = test.calls.followups
    test.session.append('turn/start', { turn: 1 })
    test.session.append('user/message', submitted!, { surfaceOp: 'append' })
    await test.settle()
    expect(test.terminal.text().split('❯ hello there')).toHaveLength(2)
  })

  it('shows the directory the session has moved to in the footer workspace segment', async () => {
    const test = await bench({
      before(ctx) { ctx.provide('workingDirectory', { get: () => '/moved' } as never) },
    })
    await test.settle()
    expect(test.terminal.text()).toContain('/moved')
    expect(test.terminal.title).toBe('dsh · /work')
  })

  it('ignores blank input, queues Enter for the next turn while running, and steers on Ctrl+S', async () => {
    const test = await bench()
    test.terminal.type(KEY.enter)
    test.terminal.type(' ')
    test.terminal.type(KEY.enter)
    test.terminal.type(KEY.ctrlS)
    expect(test.calls.followups).toHaveLength(0)
    test.setStatus('running')
    typeLine(test.terminal, 'also do this')
    await test.settle()
    expect(test.calls.followups).toHaveLength(1)
    expect(test.calls.steers).toHaveLength(0)
    expect(test.terminal.text()).toContain('queued for the next turn')
    for (const char of 'right now') test.terminal.type(char)
    test.terminal.type(KEY.ctrlS)
    await test.settle()
    expect(test.calls.steers).toHaveLength(1)
    expect(test.terminal.text()).toContain('steering the running turn')
    expect(test.terminal.text()).toContain('thinking')
    test.setStatus('idle')
    test.setStatus('idle')
    await test.settle()
  })

  it('focuses the framed queue to inject, steer, or edit its selected prompt', async () => {
    const test = await bench({ running: true })
    const inject = createUserMessage({ content: [{ type: 'text', text: 'context only' }], source: { kind: 'user' } })
    test.agent.inbox.append('next-turn', inject)
    test.agent.ctx.emit('agent/inbox/inserted', { agent: test.agent, message: inject })
    test.terminal.type(KEY.shiftUp)
    await test.settle()
    expect(await test.screen()).toContain('↑↓ select · Enter steer · E edit · I inject · Esc input')
    test.terminal.type('i')
    expect(test.calls.injections).toEqual([inject])
    expect(test.calls.steers).toHaveLength(0)

    const steer = createUserMessage({ content: [{ type: 'text', text: 'change course' }], source: { kind: 'user' } })
    test.agent.inbox.append('next-turn', steer)
    test.agent.ctx.emit('agent/inbox/inserted', { agent: test.agent, message: steer })
    test.terminal.type(KEY.shiftUp)
    test.terminal.type('s')
    expect(test.calls.steers).toEqual([steer])

    const edit = createUserMessage({ content: [{ type: 'text', text: 'draft answer' }], source: { kind: 'user' } })
    test.agent.inbox.append('next-turn', edit)
    test.agent.ctx.emit('agent/inbox/inserted', { agent: test.agent, message: edit })
    test.terminal.type(KEY.shiftUp)
    test.terminal.type('e')
    test.terminal.type(' revised')
    test.terminal.type(KEY.enter)
    expect(test.calls.followups.at(-1)?.content).toEqual([{ type: 'text', text: 'draft answer revised' }])
  })

  it('restores the original queued prompt when an edit is canceled', async () => {
    const test = await bench({ running: true })
    const original = createUserMessage({ content: [{ type: 'text', text: 'keep this' }], source: { kind: 'user' } })
    test.agent.inbox.append('next-turn', original)
    test.agent.ctx.emit('agent/inbox/inserted', { agent: test.agent, message: original })
    test.terminal.type(KEY.shiftUp)
    test.terminal.type('e')
    expect(test.agent.inbox.nextTurn).toEqual([])
    test.terminal.type(KEY.ctrlC)
    expect(test.agent.inbox.nextTurn).toEqual([original])
    expect(test.calls.followups).toHaveLength(0)
    await test.settle()
    expect(await test.screen()).toContain('○ keep this')
  })

  it('opens the newest queued prompt for editing on Up from an empty input, and leaves Up to a draft', async () => {
    const test = await bench({ running: true })
    const first = createUserMessage({ content: [{ type: 'text', text: 'first follow-up' }], source: { kind: 'user' } })
    const newest = createUserMessage({ content: [{ type: 'text', text: 'newest follow-up' }], source: { kind: 'user' } })
    test.agent.inbox.append('next-turn', first)
    test.agent.inbox.append('next-turn', newest)
    test.agent.ctx.emit('agent/inbox/inserted', { agent: test.agent, message: newest })
    for (const char of 'draft') test.terminal.type(char)
    test.terminal.type(KEY.up)
    expect(test.agent.inbox.nextTurn).toEqual([first, newest])
    test.terminal.type(KEY.ctrlC)

    test.terminal.type(KEY.up)
    expect(test.agent.inbox.nextTurn).toEqual([first])
    test.terminal.type(' revised')
    test.terminal.type(KEY.enter)
    expect(test.calls.followups.at(-1)?.content).toEqual([{ type: 'text', text: 'newest follow-up revised' }])
  })

  it('enters follow-ups on Shift+Up and the status bar on Shift+Down while prompts wait', async () => {
    const test = await bench({ running: true })
    const later = createUserMessage({ content: [{ type: 'text', text: 'what\'s the current progress' }], source: { kind: 'user' } })
    test.agent.inbox.append('next-turn', later)
    test.agent.ctx.emit('agent/inbox/inserted', { agent: test.agent, message: later })
    await test.settle()
    const idle = await test.screen()
    expect(idle).toContain(QUEUE_ENTRY_HINT)
    expect(idle).not.toContain('shift+↓ select')
    expect(idle).toContain('Shift+↑ select · Shift+↓ status')
    expect(idle).not.toContain('Shift+↑ read · Shift+↓ status')

    test.terminal.type(KEY.shiftDown)
    await test.settle()
    expect(test.terminal.text()).toContain('←→ segments · Enter details · Tab regions · Esc input')
    test.terminal.type(KEY.escape)
    await test.settle()

    test.terminal.type(KEY.shiftUp)
    await test.settle()
    expect(await test.screen()).toContain('↑↓ select · Enter steer · E edit · I inject · Esc input')
  })

  it('holds a queued prompt above the editor until the loop claims it, and draws it in the conversation then', async () => {
    const test = await bench({ running: true })
    // The inbox is scripted, so the bench appends what the Agent's followup
    // would have and emits the insertion the live inbox emits.
    const later = createUserMessage({ content: [{ type: 'text', text: 'later on\nsecond line' }], source: { kind: 'user' } })
    const soon = createUserMessage({ content: [{ type: 'text', text: 'right now' }], source: { kind: 'user' } })
    test.agent.inbox.append('next-turn', later)
    test.agent.inbox.append('next-step', soon)
    test.agent.ctx.emit('agent/inbox/inserted', { agent: test.agent, message: later })
    await test.settle()
    let screen = await test.screen()
    // The steer row comes first, as the loop takes it first; a multi-line
    // prompt shows its first line. Neither is a conversation block yet.
    expect(screen).toContain('follow-ups')
    expect(screen).toContain('○ right now')
    expect(screen).toContain('○ later on')
    expect(screen).not.toContain('second line')
    expect(screen).not.toContain('❯ later on')
    expect(screen.indexOf('○ right now')).toBeLessThan(screen.indexOf('○ later on'))
    // Claimed: it leaves the queue and its durable message draws the block.
    test.agent.inbox.remove(soon.id)
    test.agent.ctx.emit('agent/inbox/claimed', { agent: test.agent, message: soon, turn: 1 })
    test.session.append('user/message', soon, { surfaceOp: 'append' })
    await test.settle()
    screen = await test.screen()
    expect(screen).not.toContain('○ right now')
    expect(screen).toContain('❯ right now')
    expect(screen).toContain('○ later on')
    // Discarded: the row goes and no block is drawn for it.
    test.agent.inbox.remove(later.id)
    test.agent.ctx.emit('agent/inbox/discarded', { agent: test.agent, message: later })
    await test.settle()
    screen = await test.screen()
    expect(screen).not.toContain('follow-ups')
    expect(screen).not.toContain('later on')
    // Another Agent's inbox is not this terminal's queue, whichever way it moves.
    const other = { id: 'other' } as never
    test.agent.inbox.append('next-turn', later)
    test.agent.ctx.emit('agent/inbox/inserted', { agent: other, message: later })
    test.agent.ctx.emit('agent/inbox/claimed', { agent: other, message: later, turn: 1 })
    test.agent.ctx.emit('agent/inbox/discarded', { agent: other, message: later })
    await test.settle()
    expect(await test.screen()).not.toContain('follow-ups')
  })

  it('streams reasoning and text, then replaces them with the committed message and its usage', async () => {
    const test = await bench()
    test.stream.start()
    test.stream.chunk({ type: 'text-delta', index: 0, text: '' })
    test.stream.chunk({ type: 'reasoning-delta', index: 0, text: '' })
    test.stream.chunk({ type: 'reasoning-delta', index: 0, text: 'let me think' })
    test.stream.chunk({ type: 'text-delta', index: 1, text: 'Hello ' })
    test.stream.chunk({ type: 'text-delta', index: 1, text: '**world**' })
    test.stream.chunk({ type: 'tool-call-delta', index: 2, id: 'call-1' as never, name: 'bash', argumentsDelta: '{' })
    test.stream.chunk({ type: 'tool-call-delta', index: 2, id: 'call-1' as never, argumentsDelta: '}' })
    test.stream.chunk({ type: 'block-start', index: 3, blockType: 'text' })
    test.stream.chunk({ type: 'block-end', index: 3, block: { type: 'text', text: '' } })
    test.stream.chunk({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } })
    test.stream.chunk({ type: 'finish', reason: { kind: 'stop' } })
    await test.settle()
    expect(test.terminal.text()).toContain('let me think')
    expect(test.terminal.text()).toContain('Hello world')
    test.appendAssistant(
      [{ type: 'reasoning', text: 'final thought' }, { type: 'text', text: 'Hello **there**' }],
      { usage: { inputTokens: 1200, outputTokens: 34 } },
    )
    test.stream.end({ kind: 'committed', eventType: 'assistant/message', seq: test.session.seq as never })
    await test.settle()
    const screen = test.terminal.text()
    expect(screen).toContain('final thought')
    expect(screen).toContain('Hello there')
    test.terminal.type(KEY.shiftDown)
    await test.settle()
    expect(test.terminal.text()).toContain('↑1.2k ↓34 last prompt 1.2k')
  })

  it('drops an abandoned attempt that streamed nothing and keeps one that did', async () => {
    const test = await bench()
    test.stream.start()
    test.stream.end({ kind: 'abandoned' })
    await test.settle()
    test.stream.start()
    test.stream.chunk({ type: 'text-delta', index: 0, text: 'partial' })
    test.stream.end({ kind: 'abandoned' })
    await test.settle()
    expect(test.terminal.text()).toContain('partial')
    // A committed message with no streamed frames still renders.
    test.appendAssistant([{ type: 'text', text: 'direct' }], { interrupted: true })
    await test.settle()
    expect(test.terminal.text()).toContain('direct')
    expect(test.terminal.text()).toContain('[interrupted]')
  })

  it('shows live send and receive tokens on the spinner for each model call', async () => {
    const contextPressure = { projectedTokens: 141_100, pressureTokens: 50_000, contextWindow: 200_000 }
    const test = await bench({
      running: true,
      projections: {
        getProjections: () => ({ asOfSeq: -1, values: { contextPressure } }),
        onChanged: () => () => {},
      },
    })
    test.stream.start()
    await test.settle()
    expect(test.terminal.text()).toContain('thinking ↑141.1k tokens')
    test.stream.chunk({ type: 'text-delta', index: 0, text: 'abcd' })
    await test.settle()
    expect(test.terminal.text()).toContain('writing ↑141.1k ↓1 tokens')
    test.stream.chunk({ type: 'tool-call-delta', index: 1, id: 'call-1' as never, name: 'read', argumentsDelta: '' })
    await test.settle()
    expect(test.terminal.text()).toContain('Reading · 0s ↑141.1k ↓1 tokens')
    test.stream.chunk({ type: 'usage', usage: { inputTokens: 1200, outputTokens: 34 } })
    test.stream.chunk({ type: 'text-delta', index: 2, text: 'xxxxxxxx' })
    await test.settle()
    expect(test.terminal.text()).toContain('Reading · 0s ↑1.2k ↓34 tokens')
    expect(test.terminal.text()).not.toContain('↓36')
    test.stream.end({ kind: 'committed', eventType: 'assistant/message', seq: 1 as never })
    await test.settle()
    expect(test.terminal.text()).toContain('Reading · 0s ↑1.2k ↓34 tokens')
    test.stream.start()
    const nextCall = await test.screen()
    expect(nextCall).toContain('thinking ↑141.1k tokens')
    expect(nextCall).not.toContain('thinking ↑141.1k ↓')
    test.appendAssistant(
      [{ type: 'text', text: 'done' }],
      { usage: { inputTokens: 1200, outputTokens: 34 } },
    )
    test.terminal.type(KEY.shiftDown)
    const screen = await test.screen()
    expect(screen).toContain('↑1.2k ↓34 last prompt 1.2k')
    expect(screen).not.toContain('thinking ↑')
    test.setStatus('idle')
    const idle = await test.screen()
    expect(idle).not.toContain('thinking')
    expect(idle).toContain('↑1.2k ↓34 last prompt 1.2k')
  })

  it('seeds the next call\'s send from the last committed prompt when context is unknown', async () => {
    const test = await bench({ running: true })
    test.appendAssistant(
      [{ type: 'text', text: 'first' }],
      { usage: { inputTokens: 1200, outputTokens: 34 } },
    )
    await test.settle()
    test.stream.start()
    await test.settle()
    expect(test.terminal.text()).toContain('thinking ↑1.2k tokens')
    test.stream.chunk({ type: 'text-delta', index: 0, text: 'abcd' })
    await test.settle()
    expect(test.terminal.text()).toContain('writing ↑1.2k ↓1 tokens')
  })

  it('estimates receive from a stream that never sent start, and ignores a zero context seed', async () => {
    const test = await bench({
      running: true,
      projections: {
        getProjections: () => ({
          asOfSeq: -1,
          values: { contextPressure: { projectedTokens: 0, pressureTokens: 0, contextWindow: 128_000 } },
        }),
        onChanged: () => () => {},
      },
    })
    test.stream.chunk({ type: 'text-delta', index: 0, text: 'abcd' })
    await test.settle()
    expect(test.terminal.text()).toContain('writing ↓1 tokens')
    expect(test.terminal.text()).not.toContain('writing ↑')
  })

  it('labels the spinner from reasoning, text, unnamed tool deltas, and in-flight tools', async () => {
    const test = await bench({ running: true })
    test.stream.start()
    test.stream.chunk({ type: 'reasoning-delta', index: 0, text: 'hmm' })
    await test.settle()
    expect(await test.screen()).toContain('thinking')
    test.stream.chunk({ type: 'text-delta', index: 1, text: 'hello' })
    expect(await test.screen()).toContain('writing')
    expect(await test.screen()).not.toContain('thinking')
    test.stream.chunk({ type: 'tool-call-delta', index: 2, id: 'call-1' as never, argumentsDelta: '{' })
    expect(await test.screen()).toContain('Working')
    expect(await test.screen()).not.toContain('writing')
    expect(await test.screen()).not.toContain('thinking')
    test.stream.chunk({ type: 'text-delta', index: 3, text: 'keep the tool label' })
    expect(await test.screen()).toContain('Working')
    expect(await test.screen()).not.toContain('writing')
    test.stream.chunk({ type: 'tool-call-delta', index: 2, id: 'call-1' as never, name: 'read', argumentsDelta: '}' })
    expect(await test.screen()).toContain('Reading')
    test.stream.end({ kind: 'committed', eventType: 'assistant/message', seq: 1 as never })
    test.appendToolCall('call-1', 'read', { path: 'package.json' })
    test.appendToolCall('call-2', 'grep', { pattern: 'name' })
    expect(await test.screen()).toContain('Searching')
    test.stream.start()
    expect(await test.screen()).toContain('Searching')
    test.appendToolResult('call-2', [{ type: 'text', text: 'name' }])
    expect(await test.screen()).toContain('Reading')
    expect(await test.screen()).not.toContain('thinking')
    test.appendToolResult('call-1', [{ type: 'text', text: '{}' }])
    expect(await test.screen()).toContain('thinking')
    expect(await test.screen()).not.toContain('Reading')
  })

  it('draws a subagent call as one row that settles on its outcome', async () => {
    const test = await bench()
    await test.settle()
    test.stream.start()
    test.stream.chunk({ type: 'tool-call-delta', index: 0, id: 'call-1' as never, name: 'subagent', argumentsDelta: '{"description":"Explore' })
    expect(await test.screen()).toContain('subagent')
    test.stream.end({ kind: 'committed', eventType: 'assistant/message', seq: 1 as never })
    test.appendToolCall('call-1', 'subagent', { description: 'Explore order services', prompt: 'Read the order code.' })
    const running = await test.screen()
    expect(running).toContain('subagent  Explore order services')
    expect(running).not.toContain('Read the order code.')
    test.appendToolResult('call-1', [{ type: 'text', text: 'orders live in svc/' }])
    const settled = await test.screen()
    expect(settled).toMatch(/◆ Explore order services +\[done\]/)
    expect(settled).not.toContain('orders live in svc/')
  })

  it('draws a tool card as soon as the model names the call, then replaces the loading row with the result', async () => {
    const test = await bench({
      before: async (ctx) => {
        await mountBenchTools(ctx)
        ctx.tools.register({
          name: 'read',
          description: 'read a file',
          parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
          output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
          execute: () => Promise.resolve('unused'),
          presentCall: args => ({ card: 'generic', title: (args as { path: string }).path }),
          presentResult: (_args, result) => ({
            card: 'generic',
            content: result.content,
          }),
        })
      },
    })
    test.stream.start()
    test.stream.chunk({ type: 'tool-call-delta', index: 0, id: 'call-1' as never, name: 'read', argumentsDelta: '' })
    await test.settle()
    let screen = test.terminal.text()
    expect(screen).toMatch(spinning('read', 'tool'))
    expect(screen).toContain(TOOL_RUNNING_ROW)
    expect(screen).not.toContain('a.ts')
    test.stream.chunk({ type: 'tool-call-delta', index: 0, id: 'call-1' as never, argumentsDelta: '{"path":"a.ts"}' })
    await test.settle()
    screen = test.terminal.text()
    expect(screen).toMatch(spinning('read a.ts', 'tool'))
    expect(screen).toContain(TOOL_RUNNING_ROW)
    test.stream.end({ kind: 'committed', eventType: 'assistant/message', seq: 1 as never })
    test.appendToolCall('call-1', 'read', { path: 'a.ts' })
    await test.settle()
    expect(test.terminal.text().split(spinning('read a.ts', 'tool'))).toHaveLength(2)
    test.appendToolResult('call-1', [{ type: 'text', text: '{"ok":true,"items":[1]}' }])
    screen = await test.screen()
    expect(screen).toContain('read a.ts')
    expect(screen).toContain('├─ ok: true')
    expect(screen).toContain('╰─ items:')
    expect(screen).toContain('╰─ [0]: 1')
    expect(screen).not.toContain('{"ok":true')
    expect(screen.split('\n').some(line => line.trim() === `│ ${TOOL_RUNNING_ROW}`)).toBe(false)
  })

  it('drops a streamed tool card when the attempt is abandoned', async () => {
    const test = await bench()
    test.stream.start()
    test.stream.chunk({ type: 'tool-call-delta', index: 0, id: 'call-1' as never, name: 'write', argumentsDelta: '' })
    await test.settle()
    expect(test.terminal.text()).toMatch(spinning('write', 'tool'))
    expect(test.terminal.text()).toContain(TOOL_RUNNING_ROW)
    test.stream.end({ kind: 'abandoned' })
    const screen = await test.screen()
    expect(screen).not.toMatch(spinning('write', 'tool'))
    expect(screen.split('\n').some(line => line.trim() === `│ ${TOOL_RUNNING_ROW}`)).toBe(false)
  })

  describe('streamed arguments', () => {
    /**
     * The card rows under the header, trimmed, as `│ <row>`.
     * @param screen - the terminal's text.
     * @returns the rows the card draws behind its rule.
     */
    function cardRows(screen: string): string[] {
      return screen.split('\n').map(line => line.trim()).filter(line => line.startsWith('│ '))
    }

    it('draws a write call\'s path once it is complete, then a content size that grows while the text arrives', async () => {
      const test = await bench()
      test.stream.start()
      const delta = (argumentsDelta: string): void => {
        test.stream.chunk({ type: 'tool-call-delta', index: 0, id: 'call-1' as never, name: 'write', argumentsDelta })
      }
      delta('{"file_path":"src/gen')
      expect(cardRows(await test.screen())).toEqual([`│ ${TOOL_RUNNING_ROW}`])
      delta('.ts","content":"')
      expect(cardRows(await test.screen())).toEqual(['│ src/gen.ts', `│ ${TOOL_RUNNING_ROW}`])
      delta('x'.repeat(1500))
      expect(cardRows(await test.screen())).toEqual(['│ src/gen.ts', '│ content 2 KB', `│ ${TOOL_RUNNING_ROW}`])
      delta('x'.repeat(1500))
      expect(cardRows(await test.screen())).toEqual(['│ src/gen.ts', '│ content 3 KB', `│ ${TOOL_RUNNING_ROW}`])

      // The logged call replaces the streamed rows with the card it always drew.
      delta('"}')
      test.stream.end({ kind: 'committed', eventType: 'assistant/message', seq: 1 as never })
      test.appendToolCall('call-1', 'write', { file_path: 'src/gen.ts', content: 'short' })
      const logged = await test.screen()
      expect(logged).toContain('file_path: "src/gen.ts"')
      expect(logged).toContain('content: "short"')
      expect(logged).not.toContain('content 3 KB')
    })

    it('draws a shell command as soon as its key closes, before the arguments do', async () => {
      const test = await bench()
      test.stream.start()
      test.stream.chunk({ type: 'tool-call-delta', index: 0, id: 'call-1' as never, name: 'bash', argumentsDelta: '{"command":"pnpm test","timeout":' })
      expect(cardRows(await test.screen())).toEqual(['│ pnpm test', `│ ${TOOL_RUNNING_ROW}`])
    })

    it('draws only the running row while no key is complete', async () => {
      const test = await bench()
      test.stream.start()
      test.stream.chunk({ type: 'tool-call-delta', index: 0, id: 'call-1' as never, name: 'edit', argumentsDelta: '{"file_path":"src/a' })
      expect(cardRows(await test.screen())).toEqual([`│ ${TOOL_RUNNING_ROW}`])
    })

    it('drops the streamed rows with the card when the attempt is abandoned, and a call streamed again starts over', async () => {
      const test = await bench()
      test.stream.start()
      test.stream.chunk({ type: 'tool-call-delta', index: 0, id: 'call-1' as never, name: 'write', argumentsDelta: '{"file_path":"gone.ts","content":"xx' })
      expect(cardRows(await test.screen())).toEqual(['│ gone.ts', '│ content 1 KB', `│ ${TOOL_RUNNING_ROW}`])
      test.stream.end({ kind: 'abandoned' })
      expect(await test.screen()).not.toContain('gone.ts')
      test.stream.start()
      test.stream.chunk({ type: 'tool-call-delta', index: 0, id: 'call-1' as never, name: 'write', argumentsDelta: '{"file_path":"next' })
      expect(cardRows(await test.screen())).toEqual([`│ ${TOOL_RUNNING_ROW}`])
    })

    it('flows the streamed rows out while more of the arguments arrive every frame', async () => {
      const test = await bench({ color: true, env: { COLORTERM: 'truecolor' }, background: 'rgb:0000/0000/0000', toolRevealFrames: 2, streamPaceFrames: 4 })
      await test.settle()
      test.stream.start()
      test.stream.chunk({ type: 'tool-call-delta', index: 0, id: 'call-1' as never, name: 'write', argumentsDelta: '{"file_path":"src/gen.ts","content":"' })
      await test.settle()
      // The pace releases a share of the arguments inside every frame, ahead
      // of the card's flow, as a long content stream does; the rows change only
      // when the content passes a whole kilobyte.
      for (let tick = 0; tick < 20; tick += 1) {
        test.stream.chunk({ type: 'tool-call-delta', index: 0, id: 'call-1' as never, argumentsDelta: 'x'.repeat(104) })
        await test.settle()
        test.runTick(FADE_TICK_MS)
        await test.settle()
      }
      const drawn = test.terminal.text()
      expect(drawn).toContain('src/gen.ts')
      expect(drawn).toContain('content 2 KB')
      for (let tick = 0; tick < 20 && test.tickArmed(FADE_TICK_MS); tick += 1) {
        test.runTick(FADE_TICK_MS)
        await test.settle()
      }
      expect(cardRows(await test.screen())).toEqual(['│ src/gen.ts', '│ content 3 KB', `│ ${TOOL_RUNNING_ROW}`])
    }, 20_000)
  })

  it('ignores unnamed or id-less tool-call deltas and drops a card on an abandoned attempt retry', async () => {
    const test = await bench({ running: true })
    test.stream.start()
    test.stream.chunk({ type: 'tool-call-delta', index: 0, id: '' as never, name: 'read', argumentsDelta: '' })
    test.stream.chunk({ type: 'tool-call-delta', index: 1, id: 'call-x' as never, argumentsDelta: '{' })
    test.stream.chunk({ type: 'tool-call-delta', index: 2, id: 'call-y' as never, name: '', argumentsDelta: '' })
    await test.settle()
    expect(test.terminal.text()).toContain('Reading')
    expect(test.terminal.text()).not.toMatch(spinning('read', 'tool'))
    test.stream.chunk({ type: 'tool-call-delta', index: 3, id: 'call-2' as never, name: 'edit', argumentsDelta: '' })
    await test.settle()
    expect(test.terminal.text()).toMatch(spinning('edit', 'tool'))
    test.stream.end({ kind: 'committed', eventType: 'assistant/attempt', seq: 1 as never })
    const dropped = await test.screen()
    expect(dropped).not.toMatch(spinning('edit', 'tool'))
    test.session.append('tool/call', { turn: 1, step: 1, callId: 'call-bad' as never, name: 'mystery', arguments: '{bad' })
    await test.settle()
    expect(test.terminal.text()).toMatch(spinning('mystery', 'tool'))
    expect(test.terminal.text()).toContain('{bad')
  })

  it('renders tool cards from presenters, folds their bodies, and toggles them with Ctrl+O', async () => {
    const test = await bench({
      toolPreviewLines: 2,
      before: async (ctx) => {
        await mountBenchTools(ctx)
        ctx.tools.register({
          name: 'bash',
          description: 'run',
          parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
          output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
          execute: () => Promise.resolve('unused'),
          presentCall: args => ({ card: 'terminal', title: (args as { command: string }).command, cwd: '/work' }),
          presentResult: (_args, result) => ({ card: 'terminal', output: result.content.map(block => block.type === 'text' ? block.text : '').join(''), exitCode: result.isError ? 2 : 0 }),
        })
        ctx.tools.register({
          name: 'broken',
          description: 'throws in its presenters',
          parameters: { type: 'object', properties: {} },
          output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
          execute: () => Promise.resolve('unused'),
          presentCall: () => { throw new Error('bad call presenter') },
          presentResult: () => { throw new Error('bad result presenter') },
        })
      },
    })
    test.appendToolCall('call-1', 'bash', { command: 'ls -la' })
    await test.settle()
    // The command is drawn once, as the card's own `$` row under the header.
    expect(test.terminal.text()).toContain('$ ls -la')
    expect(test.terminal.text()).not.toContain('bash ls -la')
    expect(test.terminal.text()).toContain('cwd: /work')
    expect(test.terminal.text()).toContain('+1 row')
    test.appendToolResult('call-1', [{ type: 'text', text: 'a\nb\nc\nd\n' }], true, { extra: 1 })
    await test.settle()
    expect(test.terminal.text()).toContain('+4 earlier rows')
    expect(test.terminal.text()).toContain('exit 2')
    test.terminal.type(KEY.ctrlO)
    await test.settle()
    expect(test.terminal.text()).toContain('  │ a')
    typeLine(test.terminal, '/tools')
    await test.settle()
    // A presenter that throws falls back to the raw arguments and result text.
    test.appendToolCall('call-2', 'broken', { x: 1 })
    test.appendToolResult('call-2', [{ type: 'text', text: 'raw result' }])
    // A result for an unknown call is ignored.
    test.appendToolResult('call-9', [{ type: 'text', text: 'orphan' }])
    // A tool with no definition renders its raw arguments and raw result.
    test.appendToolCall('call-3', 'mystery', { path: 'x' })
    test.appendToolResult('call-3', [{ type: 'text', text: 'mystery output' }])
    await test.settle()
    const screen = test.terminal.text()
    expect(screen).toContain('broken')
    expect(screen).toContain('╰─ x: 1')
    expect(screen).toContain('raw result')
    expect(screen).toContain('mystery')
    expect(screen).toContain('╰─ path: "x"')
    expect(screen).toContain('mystery output')
    expect(screen).not.toContain('orphan')
  })

  it('folds every tool card and context block together with Ctrl+O and /tools', async () => {
    const history = [
      { type: 'system/message', seq: 0, time: 1, data: { turn: 0, step: 1, message: createSystemMessage(RULES) } },
    ] as never[]
    const test = await bench({ history, toolPreviewLines: 1, contextPreviewLines: 2 })
    test.appendToolCall('call-1', 'bash', { command: 'ls' })
    test.appendToolResult('call-1', [{ type: 'text', text: 'a\nb\nc' }])
    await test.settle()
    const folded = await test.screen()
    expect(folded).toContain('rule 1')
    expect(folded).not.toContain('rule 5')
    expect(folded).toContain('+4 rows')
    expect(folded).not.toContain('  │ c')

    // One key reaches every foldable block, whatever kind it is.
    test.terminal.type(KEY.ctrlO)
    await test.settle()
    const open = await test.screen()
    expect(open).toContain('rule 5')
    expect(open).toContain('  │ c')
    expect(open).not.toContain('more rows')

    typeLine(test.terminal, '/tools')
    await test.settle()
    const closed = await test.screen()
    expect(closed).not.toContain('rule 5')
    expect(closed).not.toContain('  │ c')
    expect(closed).toContain('+4 rows')
  })

  it('draws a long injected snapshot folded at the configured budget', async () => {
    const history = [
      { type: 'user/message', seq: 0, time: 1, data: createUserMessage({
        content: [{ type: 'text', text: 'assembled' }],
        source: testContextSource({ form: 'snapshot', sections: [
          { name: 'sandbox', text: 'allow python' },
          { name: 'git', text: Array.from({ length: 20 }, (_, index) => `changed file ${String(index)}`).join('\n') },
        ] }),
      }) },
    ] as never[]
    const test = await bench({ history })
    await test.settle()
    const screen = await test.screen()
    expect(screen).toContain('⬡ snapshot · tui-test-context')
    // Four rows of body, and the injection is no longer than the conversation.
    expect(screen).toContain('  sandbox')
    expect(screen).toContain('  allow python')
    expect(screen).toContain('  changed file 0')
    expect(screen).not.toContain('changed file 1')
    expect(screen).toContain('+19 rows')
  })

  it('draws resumed history, notices, and turn-end reasons', async () => {
    const history = [
      { type: 'system/message', seq: 0, time: 1, data: { turn: 0, step: 1, message: createSystemMessage('You are the agent.') } },
      { type: 'system/message', seq: 1, time: 1, data: { turn: 0, step: 1, message: createSystemMessage('') } },
      { type: 'system/message', seq: 2, time: 1, data: { turn: 0, step: 1, message: createSystemMessage('Updated prompt.') } },
      { type: 'user/message', seq: 3, time: 1, data: createUserMessage({ content: [{ type: 'text', text: 'earlier prompt' }], source: { kind: 'user' } }) },
      { type: 'user/message', seq: 4, time: 1, data: createUserMessage({ content: [{ type: 'text', text: 'full notice body' }], source: testContextSource({ form: 'notice', summary: 'skill loaded' }) }) },
      { type: 'user/message', seq: 5, time: 1, data: createUserMessage({ content: [{ type: 'text', text: '# AGENTS.md' }], source: testContextSource({ form: 'instructions' }) }) },
      { type: 'user/message', seq: 6, time: 1, data: createUserMessage({
        content: [{ type: 'text', text: 'assembled' }],
        source: testContextSource({ form: 'snapshot', sections: [{ name: 'sandbox', text: 'allow python' }, { name: 'git', text: 'clean tree' }] }),
      }) },
      { type: 'turn/end', seq: 8, time: 1, data: { turn: 1, reason: { kind: 'error', error: { code: 'E_TEST', message: 'boom' } } } },
      { type: 'turn/end', seq: 9, time: 1, data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } } },
      { type: 'step/start', seq: 10, time: 1, data: { turn: 3, step: 1 } },
      { type: 'tool/result', seq: 11, time: 1, data: { turn: 3, step: 1, message: createToolResultMessage({ callId: 'c' as ToolCallId, content: [{ type: 'text', text: 'tool text' }], isError: false }) } },
    ] as never[]
    const test = await bench({ history })
    await test.settle()
    const screen = test.terminal.text()
    expect(screen).toContain('⬡ system prompt')
    expect(screen).toContain('You are the agent.')
    expect(screen).toContain('⬡ system prompt update')
    expect(screen).toContain('Updated prompt.')
    expect(screen).toContain('❯ earlier prompt')
    expect(screen).toContain('⬡ notice · skill loaded')
    expect(screen).toContain('full notice body')
    expect(screen).toContain('⬡ instructions · tui-test-context')
    expect(screen).toContain('# AGENTS.md')
    expect(screen).toContain('⬡ snapshot · tui-test-context')
    expect(screen).toContain('sandbox')
    expect(screen).toContain('allow python')
    expect(screen).toContain('clean tree')
    expect(screen).not.toContain('hidden compact')
    expect(screen).toContain('turn failed: E_TEST: boom')
    expect(screen).toContain('turn stopped')
    expect(screen).not.toContain('tool text')
    // Events of another session are ignored.
    const other = await createLiveSession(test.ctx, { id: 'session-other' as Agent['id'] })
    other.append('turn/start', { turn: 1 })
    other.append('turn/end', { turn: 1, reason: { kind: 'blocked' } })
    await test.settle()
    expect(test.terminal.text()).not.toContain('turn blocked')
  })

  it('arms the stop on Escape and stops the running turn on a second press, clears on Ctrl+C, and quits on a double Ctrl+C or Ctrl+D', async () => {
    const test = await bench()
    test.terminal.type(KEY.escape)
    expect(test.calls.cancels).toBe(0)
    test.setStatus('running')
    // The first press only arms the stop and says so.
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(test.calls.cancels).toBe(0)
    expect(test.terminal.text()).toContain('press Esc again to stop turn 0')
    test.terminal.type(KEY.escape)
    expect(test.calls.cancels).toBe(1)
    expect(test.calls.cancelOptions).toEqual({ keepInbox: true })
    await test.settle()
    expect(test.terminal.text()).toContain('stopping the turn…')
    test.agent.inbox.append('next-turn', createUserMessage({ content: [{ type: 'text', text: 'later' }], source: { kind: 'user' } }))
    test.terminal.type(KEY.escape)
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(test.terminal.text().replaceAll(/\s+/g, ' ')).toContain('1 queued message(s) stay queued (/queue resume sends them)')
    test.terminal.type('d')
    test.terminal.type('r')
    test.terminal.type('a')
    test.terminal.type('f')
    test.terminal.type('t')
    test.terminal.type(KEY.ctrlD)
    expect(test.quits).toEqual([])
    test.terminal.type(KEY.ctrlC)
    await test.settle()
    expect(test.terminal.text()).toContain('press Ctrl+C again to quit')
    test.terminal.type(KEY.ctrlD)
    expect(test.quits).toHaveLength(1)
    expect(test.terminal.stopped).toBe(true)
    // Further stops are no-ops.
    test.app.stop()
    expect(test.quits).toHaveLength(1)
  })

  it('quits on a second Ctrl+C for as long as the line the first one put up is drawn', async () => {
    const test = await bench({ toastMs: 2000 })
    test.terminal.type(KEY.ctrlC)
    test.setNow(BENCH_NOW + 1000)
    test.terminal.type(KEY.ctrlC)
    expect(test.quits).toHaveLength(1)
    expect(test.requests).toEqual([{ work: { commands: 0, jobs: 0, subagents: 0 }, cause: 'user' }])
    // On a terminal that fades the line, the arm also covers the fade: 500 + 4 x 50.
    const fading = await bench({ color: true, background: 'rgb:0000/0000/0000', toastMs: 500, fadeSteps: 4, fadeStepMs: 50 })
    await fading.settle()
    fading.terminal.type(KEY.ctrlC)
    fading.setNow(BENCH_NOW + 699)
    fading.terminal.type(KEY.ctrlC)
    expect(fading.quits).toHaveLength(1)
  })

  it('arms the quit again instead of quitting once its line has come down', async () => {
    const test = await bench({ toastMs: 2000 })
    test.terminal.type(KEY.ctrlC)
    test.setNow(BENCH_NOW + 2000)
    test.terminal.type(KEY.ctrlC)
    await test.settle()
    expect(test.quits).toEqual([])
    expect(await test.screen()).toContain('press Ctrl+C again to quit')
    test.terminal.type(KEY.ctrlC)
    expect(test.quits).toHaveLength(1)
  })

  it('drops the quit arm and its line on any other key, Escape included', async () => {
    const test = await bench()
    test.terminal.type(KEY.ctrlC)
    test.terminal.type('a')
    test.terminal.type(KEY.ctrlC)
    expect(test.quits).toEqual([])
    await test.settle()
    expect(await test.screen()).toContain('press Ctrl+C again to quit')
    // With no turn running Escape does nothing else, so only the dropped arm takes the line down.
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(await test.screen()).not.toContain('press Ctrl+C again to quit')
    test.terminal.type(KEY.ctrlC)
    expect(test.quits).toEqual([])
    test.terminal.type(KEY.ctrlC)
    expect(test.quits).toHaveLength(1)
  })

  it('takes the stop arm back down when the editor takes another key', async () => {
    const test = await bench({ running: true })
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(test.terminal.text()).toContain('press Esc again to stop turn 0')
    // Typing takes the notice down and disarms with it, so a press at the end
    // of a sentence arms again instead of stopping the turn.
    test.terminal.type('a')
    await test.settle()
    expect(await test.screen()).not.toContain('press Esc again to stop turn')
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(test.calls.cancels).toBe(0)
    test.terminal.type(KEY.escape)
    expect(test.calls.cancels).toBe(1)
  })

  it('takes the stop arm down with the line Ctrl+C put in its place', async () => {
    const test = await bench({ running: true })
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(test.terminal.text()).toContain('press Esc again to stop turn 0')
    // Ctrl+C takes the arming line down and says something else instead, so
    // the next Escape must arm again rather than stop a turn with nothing on
    // screen that said it would.
    test.terminal.type(KEY.ctrlC)
    await test.settle()
    const shown = await test.screen()
    expect(shown).toContain('press Ctrl+C again to quit')
    expect(shown).not.toContain('press Esc again to stop turn')
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(test.calls.cancels).toBe(0)
    expect(test.terminal.text()).toContain('press Esc again to stop turn 0')
    test.terminal.type(KEY.escape)
    expect(test.calls.cancels).toBe(1)
  })

  it('arms no timer for a line the next key press took down', async () => {
    const test = await bench({ toastMs: 2000 })
    await test.settle()
    test.terminal.type(KEY.ctrlC)
    await test.settle()
    expect(test.tickArmed(FADE_TICK_MS)).toBe(true)
    test.terminal.type('a')
    await test.settle()
    expect(await test.screen()).not.toContain('press Ctrl+C again to quit')
    // The line is gone, so nothing is left to repaint for the rest of what
    // would have been its flight.
    expect(test.tickArmed(FADE_TICK_MS)).toBe(false)
  })

  it('arms again instead of stopping once the notice has come down', async () => {
    const test = await bench({ running: true, toastMs: 800 })
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(test.terminal.text()).toContain('press Esc again to stop turn 0')
    test.setNow(BENCH_NOW + 800)
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(test.calls.cancels).toBe(0)
    test.terminal.type(KEY.escape)
    expect(test.calls.cancels).toBe(1)
  })

  it('floats key feedback over the conversation, takes it down again, and arms no timer afterwards', async () => {
    const test = await bench({ toastMs: 900 })
    await test.settle()
    test.terminal.type(KEY.ctrlC)
    await test.settle()
    const shown = await test.screen()
    expect(shown).toContain('press Ctrl+C again to quit')
    // The line is an overlay, so it costs the conversation no row of its own.
    expect(shown).not.toContain('· press Ctrl+C again to quit')
    expect(test.tickArmed(FADE_TICK_MS)).toBe(true)
    test.runTick(FADE_TICK_MS, 900)
    await test.settle()
    expect(await test.screen()).not.toContain('press Ctrl+C again to quit')
    expect(test.tickArmed(FADE_TICK_MS)).toBe(false)
  })

  it('fades the line out on a terminal that draws a ramp, and holds the arm for the whole flight', async () => {
    const test = await bench({ color: true, background: 'rgb:0000/0000/0000', toastMs: 500, fadeSteps: 4, fadeStepMs: 50, running: true })
    await test.settle()
    test.terminal.type(KEY.escape)
    await test.settle()
    // Held at full strength, then recolored for the fade, then gone.
    test.runTick(FADE_TICK_MS, 500)
    await test.settle()
    expect(await test.screen()).toContain('press Esc again to stop turn 0')
    test.runTick(FADE_TICK_MS, 100)
    await test.settle()
    expect(await test.screen()).toContain('press Esc again to stop turn 0')
    // The arm covers the hold and the fade together: 500 + 4 x 50.
    test.setNow(BENCH_NOW + 699)
    test.terminal.type(KEY.escape)
    expect(test.calls.cancels).toBe(1)
  })

  it('opens the reader with the wheel and keeps the prompt pinned while scrolling both ways', async () => {
    const test = await bench({ clickableKeys: true })
    typeLine(test.terminal, 'keep this request visible')
    test.appendAssistant([{ type: 'text', text: Array.from({ length: 80 }, (_, index) => `reply line ${String(index)}`).join('\n\n') }])
    await test.settle()
    test.terminal.type('\u001b[<64;10;10M')
    await test.settle()
    expect(await test.screen()).toContain('❯ keep this request visible')
    test.terminal.type('\u001b[<65;10;10M')
    await test.settle()
    expect(await test.screen()).toContain('❯ keep this request visible')
    expect(await test.screen()).toContain('row ')
    test.terminal.type(KEY.escape)
    await test.settle()
    typeLine(test.terminal, 'back at the input')
    expect(test.calls.followups).toHaveLength(2)
  })

  it('reads the newest section full screen from the input and from /turns', async () => {
    const test = await bench()
    typeLine(test.terminal, 'read the spec')
    test.appendAssistant([{ type: 'text', text: 'the reply' }])
    await test.settle()

    test.terminal.type(KEY.ctrlG)
    await test.settle()
    const reading = await test.screen()
    expect(reading).toContain(' ● READER ')
    expect(reading).toContain('❯ 1  read the spec')
    expect(reading).toContain('the reply')
    test.terminal.type(KEY.ctrlG)
    await test.settle()
    expect(await test.screen()).not.toContain(' ● READER ')

    typeLine(test.terminal, '/turns')
    await test.settle()
    expect(await test.screen()).toContain('│ ┃ ¶ Reply')
    test.terminal.type(KEY.ctrlC)
    await test.settle()
    expect(await test.screen()).not.toContain(' ● READER ')
  })

  it('says there is nothing to read yet and opens nothing', async () => {
    const test = await bench()
    await test.settle()
    typeLine(test.terminal, '/turns')
    await test.settle()
    expect(test.terminal.text()).toContain('nothing in the transcript to read yet')
    expect(await test.screen()).not.toContain(' ● READER ')
    // The keyboard never left the input.
    typeLine(test.terminal, 'hello')
    await test.settle()
    expect(test.calls.followups.map(message => message.content)).toEqual([[{ type: 'text', text: 'hello' }]])
  })

  it('steps the reader aside for an approval and brings it back afterwards', async () => {
    const test = await bench()
    typeLine(test.terminal, 'read the spec')
    test.appendAssistant([{ type: 'text', text: 'the reply' }])
    await test.settle()
    test.terminal.type(KEY.ctrlG)
    await test.settle()
    expect(await test.screen()).toContain(' ● READER ')

    const asked = test.ctx.waterfall(
      'approval/request',
      { agent: test.agent, toolName: 'bash', reason: 'writes outside the workspace' },
      () => Promise.resolve<ApprovalOutcome>('unavailable'),
    )
    await test.settle()
    const prompted = await test.screen()
    expect(prompted).toContain('Allow bash?')
    expect(prompted).not.toContain(' ● READER ')
    test.terminal.type(KEY.enter)
    await expect(asked).resolves.toBe('allowed-once')
    await test.settle()
    // The seam is answered, so the reader has the screen and the keyboard back.
    expect(await test.screen()).toContain(' ● READER ')
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(await test.screen()).toContain('2/2 · turn 1 · reply')
  })

  it('keeps the reader aside until the last queued prompt has been answered', async () => {
    const test = await bench()
    typeLine(test.terminal, 'read the spec')
    test.appendAssistant([{ type: 'text', text: 'the reply' }])
    await test.settle()
    test.terminal.type(KEY.ctrlG)
    await test.settle()
    expect(await test.screen()).toContain(' ● READER ')

    const ask = (toolName: string): Promise<ApprovalOutcome> => test.ctx.waterfall(
      'approval/request',
      { agent: test.agent, toolName, reason: 'writes outside the workspace' },
      () => Promise.resolve<ApprovalOutcome>('unavailable'),
    )
    const first = ask('bash')
    const second = ask('write')
    await test.settle()
    expect(await test.screen()).toContain('Allow bash?')
    test.terminal.type(KEY.enter)
    await expect(first).resolves.toBe('allowed-once')
    await test.settle()
    // The queue shows the second seam next, and the reader would cover it if
    // it came back between the two.
    const queued = await test.screen()
    expect(queued).toContain('Allow write?')
    expect(queued).not.toContain(' ● READER ')
    test.terminal.type(KEY.enter)
    await expect(second).resolves.toBe('allowed-once')
    await test.settle()
    expect(await test.screen()).toContain(' ● READER ')
  })

  it('closes the reader and says so when a session switch takes the conversation', async () => {
    const gate = { release: () => {} }
    const test = await bench({ hostGate: gate })
    typeLine(test.terminal, 'read the spec')
    test.appendAssistant([{ type: 'text', text: 'the reply' }])
    await test.settle()
    typeLine(test.terminal, '/new')
    await test.settle()
    // The host is still opening the next session, so the conversation still
    // takes the keyboard and the reader still opens on it.
    test.terminal.type(KEY.shiftUp)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(await test.screen()).toContain(' ● READER ')
    const reading = test.terminal.written.length
    gate.release()
    await test.settle()
    // The reader had the terminal, so the switch gives the conversation's own
    // screen back before it draws the session that replaced it.
    expect(test.terminal.written.slice(reading)).toContain('[?1049l')
    const after = await test.screen()
    expect(after).not.toContain(' ● READER ')
    expect(after).toContain('the transcript changed · reader closed')
  })

  it('closes the reader over a switch whose session brings a history of its own', async () => {
    const gate = { release: () => {} }
    const test = await bench({
      hostGate: gate,
      openedHistory: [{
        type: 'user/message',
        seq: 0,
        time: 1,
        data: createUserMessage({ content: [{ type: 'text', text: 'earlier prompt' }], source: { kind: 'user' } }),
      }] as never[],
    })
    typeLine(test.terminal, 'read the spec')
    test.appendAssistant([{ type: 'text', text: 'the reply' }])
    await test.settle()
    typeLine(test.terminal, '/fork')
    await test.settle()
    test.terminal.type(KEY.ctrlG)
    await test.settle()
    expect(await test.screen()).toContain(' ● READER ')
    gate.release()
    await test.settle()
    // The replayed history leaves the new transcript full, so nothing but the
    // switch itself can take the reader down - and the keyboard is back in the
    // input rather than reading a conversation nobody opened.
    const after = await test.screen()
    expect(after).not.toContain(' ● READER ')
    expect(after).toContain('❯ earlier prompt')
    expect(after).toContain('the transcript changed · reader closed')
    typeLine(test.terminal, 'hello again')
    await test.settle()
    expect(test.calls.followups.map(message => message.content).at(-1)).toEqual([{ type: 'text', text: 'hello again' }])
  })

  it('takes the reader down with the terminal when the application stops', async () => {
    const test = await bench()
    typeLine(test.terminal, 'read the spec')
    test.appendAssistant([{ type: 'text', text: 'the reply' }])
    await test.settle()
    test.terminal.type(KEY.ctrlG)
    await test.settle()
    expect(await test.screen()).toContain(' ● READER ')
    test.app.stop()
    await test.settle()
    expect(test.terminal.stopped).toBe(true)
    expect(test.quits).toHaveLength(1)
  })

  it('renders progress for the selected Agent before its shared command settles', async () => {
    const finish = Promise.withResolvers<undefined>()
    const progress = Promise.withResolvers<undefined>()
    const test = await bench({
      before: async (ctx) => {
        await ctx.plugin(CommandRuntime)
        ctx.commands.register({
          name: 'probe', description: 'Probe progress',
          handler: async ({ agent }) => {
            ctx.emit('commands/progress', { agent: { ...agent }, text: 'Other Agent is connecting' })
            ctx.emit('commands/progress', { agent, text: '/probe: Connecting…' })
            progress.resolve(undefined)
            await finish.promise
            return { kind: 'success', text: 'Connection complete' }
          },
        })
      },
    })
    typeLine(test.terminal, '/probe')
    try {
      await progress.promise
      const screen = await test.screen()
      expect(screen).toContain('/probe: Connecting…')
      expect(screen).not.toContain('Other Agent is connecting')
      expect(screen).not.toContain('Connection complete')
    } finally {
      finish.resolve(undefined)
    }
    expect(await test.screen()).toContain('Connection complete')
  })

  it('answers /help, /quit, /model, and unknown commands locally', async () => {
    const test = await bench({
      before: async (ctx) => {
        await ctx.plugin(CommandRuntime)
        ctx.commands.register({
          name: 'echo',
          description: 'echo the input',
          handler: invocation => ({ kind: 'success', text: `echoed ${invocation.rawInput.trim()}` }),
        })
        ctx.commands.register({
          name: 'fail',
          description: 'fail',
          handler: () => ({ kind: 'error', text: 'nope' }),
        })
        ctx.commands.register({
          name: 'silent',
          description: 'no text',
          handler: () => ({ kind: 'success' }),
        })
        ctx.commands.register({
          name: 'throws',
          description: 'throws',
          handler: () => { throw new Error('handler exploded') },
        })
        ctx.commands.register({
          name: 'odd',
          description: 'rejects with a non-error',
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the command contract must survive a non-Error rejection.
          handler: () => Promise.reject('plain reason'),
        })
      },
    })
    typeLine(test.terminal, '/help')
    await test.settle()
    expect(test.terminal.text()).toContain('/echo')
    expect(test.terminal.text()).toContain('Esc arms the stop · Esc again stops the turn')
    expect(test.terminal.text()).toContain('@ completes paths and sessions · / completes commands')
    typeLine(test.terminal, '/echo one two')
    typeLine(test.terminal, '/fail')
    typeLine(test.terminal, '/silent')
    typeLine(test.terminal, '/throws')
    typeLine(test.terminal, '/odd')
    typeLine(test.terminal, '/nosuch')
    await test.settle()
    const screen = test.terminal.text()
    expect(screen).toContain('/echo: echoed one two')
    expect(screen).toContain('/fail: nope')
    expect(screen).toContain('/silent done')
    expect(screen).toContain('/throws failed: handler exploded')
    expect(screen).toContain('/odd failed: command handler rejected with a non-Error value: plain reason')
    expect(screen).toContain('unknown command /nosuch')
    typeLine(test.terminal, '/model broken')
    await test.settle()
    expect(test.terminal.text()).toContain('usage: /model <provider>/<model>')
    typeLine(test.terminal, '/model other/big')
    await test.settle()
    expect(test.agent.model.current()).toEqual({ provider: 'other', model: 'big' })
    expect(test.terminal.text()).toContain('other/big')
    typeLine(test.terminal, '/exit')
    expect(test.quits).toHaveLength(1)
  })

  it('groups every built-in command under a named heading', async () => {
    const test = await bench()
    typeLine(test.terminal, '/help')
    await test.settle()
    const lines = test.terminal.text().split('\n').map(line => line.trim())
    for (const heading of ['Conversation', 'Sessions', 'Model and permissions', 'Work and team', 'Setup and files']) {
      expect(lines, heading).toContain(heading)
    }
    expect(lines).not.toContain('Other')
  })

  it('answers /help <command> with that command alone and /help keys with the keys alone', async () => {
    const one = await bench()
    typeLine(one.terminal, '/help btw')
    await one.settle()
    expect(one.terminal.text()).toContain('/btw <question>')
    expect(one.terminal.text()).not.toContain('Setup and files')
    expect(one.terminal.text()).not.toContain('/theme')
    typeLine(one.terminal, '/help /new')
    typeLine(one.terminal, '/help nope')
    await one.settle()
    expect(one.terminal.text()).toContain('Start a new session')
    expect(one.terminal.text()).toContain('unknown command /nope')
    const keys = await bench()
    typeLine(keys.terminal, '/help keys')
    await keys.settle()
    expect(keys.terminal.text()).toContain('Esc arms the stop · Esc again stops the turn')
    expect(keys.terminal.text()).not.toContain('Setup and files')
    expect(keys.terminal.text()).not.toContain('/theme')
  })

  it('stacks consecutive tool cards across steps that carry no text, as they stream and once replayed', async () => {
    const test = await bench()
    test.appendPrompt('check twice')
    for (const id of ['step-one', 'step-two']) {
      // As a live step lands: the card opens from its argument stream, then the message with no text commits.
      test.stream.start()
      test.stream.chunk({ type: 'tool-call-delta', index: 0, id: id as never, name: 'bash', argumentsDelta: JSON.stringify({ command: id }) })
      await test.settle()
      test.session.append('assistant/message', {
        stream: [],
        turn: 1,
        step: 1,
        message: createAssistantMessage({ content: [], source: { provider: 'test-provider', model: 'test-model' } }),
      }, { surfaceOp: 'append' })
      test.stream.end({ kind: 'committed', eventType: 'assistant/message', seq: test.session.seq as never })
      test.appendToolCall(id, 'bash', { command: id })
      test.appendToolResult(id, [{ type: 'text', text: `ran ${id}` }])
      await test.settle()
    }
    const replayed = await bench({ history: test.session.ownEvents() })
    await replayed.settle()
    for (const shown of [test, replayed]) {
      const lines = (await shown.screen()).split('\n').map(line => line.trimEnd())
      const [first, second] = lines.flatMap((line, index) => line.includes('◆ bash') ? [index] : [])
      expect(lines[first! - 1]).toBe('')
      expect(lines[second! - 1]).not.toBe('')
    }
  })

  it('lists one /help row per focus state, in the words that state draws', async () => {
    const test = await bench()
    typeLine(test.terminal, '/help')
    await test.settle()
    const lines = test.terminal.text().split('\n').map(line => line.trimEnd())
    /** The printed row whose keys are `line`, or undefined when nothing lists it. */
    const rowOf = (line: string): string | undefined => lines.find(printed => printed.endsWith(line))
    for (const region of FOCUS_REGIONS) {
      const [first, ...rest] = KEY_LINES[region]
      // The state names itself once, on the row carrying its first line, which
      // starts at the page margin every frame is drawn inside.
      expect(rowOf(first as string)?.trimStart().startsWith(REGION_LABELS[region]), region).toBe(true)
      // Its further lines are listed under a blank name column.
      for (const line of rest) expect(rowOf(line)?.trimStart(), region).toBe(line)
    }
    // Every docked legend is the one its own surface draws, not a second copy.
    for (const region of ['transcript', 'panel', 'bar'] as const) {
      expect(rowOf(widestHint(region)), region).toBeDefined()
    }
    // The reader is a focus state of its own, with both its columns named.
    expect(rowOf(READER_HINTS.list[0])?.trimStart().startsWith('reader')).toBe(true)
    expect(rowOf(READER_HINTS.pane[0])).toBeDefined()
    const shown = lines.join('\n')
    for (const key of ['Space folds', 'Ctrl+G reader', 'Tab regions', 'PgUp PgDn turns', 'Home End ends']) {
      expect(shown, key).toContain(key)
    }
    expect(shown).toContain('Esc arms the stop · Esc again stops the turn')
    expect(shown).toContain('!cmd runs here · the next prompt can read it · !!cmd stays local')
  })

  it('writes every legend step, fold marker, and transient line in exactly one module', () => {
    /** The string literals one module declares, its comments removed. */
    const literals = (source: string): string[] => {
      const code = source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '')
      return [...code.matchAll(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/gu)].map(match => match[0].slice(1, -1))
    }
    const directory = fileURLToPath(new URL('../src', import.meta.url))
    const modules = readdirSync(directory)
      .filter(name => name.endsWith('.ts'))
      .map(name => [name, literals(readFileSync(join(directory, name), 'utf8'))] as const)
    /** Which modules declare `words`; a parameterized line is matched by its fixed head. */
    const owners = (words: string): string[] => modules
      .filter(([, declared]) => declared.some(literal => literal === words || literal.startsWith(`${words}$`)))
      .map(([name]) => name)
    const catalog: readonly (readonly [string, string])[] = [
      // The one editor line built from the entry keys is a template there, so
      // its fixed head is covered by the entry hints themselves.
      ...[...HINTS.transcript, ...HINTS.panel, ...HINTS.bar, ...ENTRY_HINTS, ...entryHints({ queue: true }),
        QUEUE_ENTRY_HINT, ...KEY_LINES.transcript,
        ...KEY_LINES.editor.filter(line => !line.startsWith(ENTRY_HINTS[0] as string))]
        .map(step => [step, 'keys.ts'] as const),
      ...[...READER_HINTS.list, ...READER_HINTS.pane].map(step => [step, 'reader.ts'] as const),
      ...TEAM_PLAY_HINTS.filter(step => step !== PAGE_CLOSE_HINT).map(step => [step, 'team-play.ts'] as const),
      ...TODOS_PAGE_HINTS.filter(step => step !== PAGE_CLOSE_HINT).map(step => [step, 'todos-page.ts'] as const),
      [PAGE_CLOSE_HINT, 'screen-page.ts'],
      ['terminal too small for the reader (needs ', 'reader.ts'],
      [QUIT_TOAST, 'toast.ts'],
      [NOTHING_TO_READ_TOAST, 'toast.ts'],
      ['above the repaint window · opened in the reader', 'app.ts'],
      ['press Esc again to stop turn ', 'toast.ts'],
      ['Ctrl+G reads it', 'transcript.ts'],
      ['stopping the turn…', 'app.ts'],
      ['the transcript changed · reader closed', 'app.ts'],
      ['wait for the session switch to finish', 'app.ts'],
    ]
    for (const [words, owner] of catalog) expect(owners(words), words).toEqual([owner])
    expect(TOO_SMALL).toContain('terminal too small for the reader (needs ')
    expect(foldMarker(1, 'marked')).toBe('+1 row')
    expect(foldMarker(41, 'transcript')).toBe('+41 rows')
    expect(foldMarker(41, 'inspector')).toBe('… 41 more rows · Ctrl+G reads it')
  })

  it('reports unknown commands when no registry is composed', async () => {
    const test = await bench()
    typeLine(test.terminal, '/nosuch')
    typeLine(test.terminal, '/help')
    await test.settle()
    expect(test.terminal.text()).toContain('unknown command /nosuch')
    expect(test.terminal.text()).toContain('/tools')
  })

  it('answers approvals through a prompt and withdraws them on abort', async () => {
    const test = await bench()
    const ask = (signal?: AbortSignal): Promise<ApprovalOutcome> => test.ctx.waterfall(
      'approval/request',
      { agent: test.agent, toolName: 'bash', reason: 'writes outside the workspace', ...signal === undefined ? {} : { signal } },
      () => Promise.resolve<ApprovalOutcome>('unavailable'),
    )
    const first = ask()
    await test.settle()
    expect(test.terminal.text()).toContain('Allow bash?')
    expect(test.terminal.text()).toContain('writes outside the workspace')
    test.terminal.type(KEY.enter)
    await expect(first).resolves.toBe('allowed-once')
    const bare = test.ctx.waterfall('approval/request', { agent: test.agent, toolName: 'edit' }, () => Promise.resolve<ApprovalOutcome>('unavailable'))
    await test.settle()
    expect(test.terminal.text()).toContain('Allow edit?')
    test.terminal.type(KEY.enter)
    await expect(bare).resolves.toBe('allowed-once')
    const again = ask()
    await test.settle()
    test.terminal.type(KEY.enter)
    await expect(again).resolves.toBe('allowed-once')
    await test.settle()
    // The outcome line is drawn from the approval service's `approval/decided` record, not by the prompt.
    expect(test.terminal.text()).not.toContain('bash: allowed once')

    const second = ask()
    await test.settle()
    test.terminal.type(KEY.down)
    test.terminal.type(KEY.enter)
    await expect(second).resolves.toBe('rejected')

    const third = ask()
    await test.settle()
    test.terminal.type(KEY.escape)
    await expect(third).resolves.toBe('rejected')

    const controller = new AbortController()
    const fourth = ask(controller.signal)
    await test.settle()
    controller.abort()
    await expect(fourth).resolves.toBe('cancelled')

    const aborted = new AbortController()
    aborted.abort()
    await expect(ask(aborted.signal)).resolves.toBe('cancelled')

    const fifth = ask()
    await test.settle()
    test.terminal.type(KEY.ctrlC)
    await expect(fifth).resolves.toBe('cancelled')

    // Another agent's request passes through untouched.
    const other = { id: 'session-other' } as Agent
    await expect(test.ctx.waterfall('approval/request', { agent: other, toolName: 'bash' }, () => Promise.resolve<ApprovalOutcome>('unavailable')))
      .resolves.toBe('unavailable')
  })

  it('answers user questions with options, multi-select, and free text', async () => {
    const test = await bench()
    const ask = (questions: unknown[], signal?: AbortSignal): Promise<AskUserQuestionAnswer> => test.ctx.waterfall(
      'user-questions/request',
      { agent: test.agent, questions: questions as never, ...signal === undefined ? {} : { signal } },
      () => Promise.reject(new Error('no answerer')),
    )
    const single = ask([{ id: 'q1', header: 'Setup', question: 'Which color?', detail: 'Pick one', options: [{ label: 'red', description: 'warm' }, { label: 'blue' }] }])
    await test.settle()
    expect(test.terminal.text()).toContain('Which color?')
    expect(test.terminal.text()).toContain('Pick one')
    test.terminal.type(KEY.down)
    test.terminal.type(KEY.enter)
    await expect(single).resolves.toEqual({ answers: [{ id: 'q1', selected: ['blue'] }] })

    const multi = ask([{ id: 'q2', question: 'Which sizes?', multiSelect: true, options: [{ label: 's' }, { label: 'm' }, { label: 'l' }] }])
    await test.settle()
    test.terminal.type(KEY.space)
    test.terminal.type(KEY.down)
    test.terminal.type(KEY.enter)
    test.terminal.type(KEY.space)
    test.terminal.type(KEY.space)
    await test.settle()
    expect(test.terminal.text()).toContain('selected: s')
    test.terminal.type(KEY.down)
    test.terminal.type(KEY.down)
    test.terminal.type(KEY.down)
    test.terminal.type(KEY.enter)
    await expect(multi).resolves.toEqual({ answers: [{ id: 'q2', selected: ['s', 'm'] }] })

    const custom = ask([{ id: 'q3', question: 'Name?', options: [{ label: 'a' }] }])
    await test.settle()
    test.terminal.type(KEY.down)
    test.terminal.type(KEY.enter)
    // An empty free-text answer is ignored; Escape returns to the options.
    test.terminal.type(KEY.enter)
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(test.terminal.text()).toContain('Type an answer')
    test.terminal.type(KEY.enter)
    test.terminal.type('z')
    test.terminal.type('q')
    test.terminal.type(KEY.enter)
    await expect(custom).resolves.toEqual({ answers: [{ id: 'q3', selected: [], custom: 'zq' }] })

    const free = ask([{ id: 'q4', question: 'Anything?' }])
    await test.settle()
    test.terminal.type('o')
    test.terminal.type('k')
    test.terminal.type(KEY.enter)
    await expect(free).resolves.toEqual({ answers: [{ id: 'q4', selected: [], custom: 'ok' }] })

    const dismissedFree = ask([{ id: 'q5', question: 'Anything?' }])
    await test.settle()
    expect(test.terminal.text()).toContain('Esc back to the options')
    test.terminal.type(KEY.escape)
    test.terminal.type(KEY.escape)
    await expect(dismissedFree).rejects.toMatchObject({ name: 'UserQuestionError', code: 'ASK_CANCELLED' })

    const dismissed = ask([{ id: 'q6', question: 'Pick', options: [{ label: 'a' }] }])
    await test.settle()
    test.terminal.type(KEY.escape)
    await expect(dismissed).rejects.toMatchObject({ name: 'UserQuestionError', code: 'ASK_CANCELLED' })

    const controller = new AbortController()
    const withdrawn = ask([{ id: 'q7', question: 'Pick', options: [{ label: 'a' }] }], controller.signal)
    await test.settle()
    controller.abort()
    await expect(withdrawn).rejects.toMatchObject({ name: 'UserQuestionError', code: 'ASK_ABORTED' })

    const other = { id: 'session-other' } as Agent
    await expect(test.ctx.waterfall('user-questions/request', { agent: other, questions: [] }, () => Promise.reject(new Error('no answerer'))))
      .rejects.toThrow('no answerer')
  })

  it('submits an initial prompt and keeps the loader when the Agent is already running', async () => {
    const test = await bench({ initialPrompt: 'first task', color: true, running: true })
    await test.settle()
    expect(test.calls.followups).toHaveLength(1)
    // The running turn has not claimed the prompt, so it is not yet a
    // transcript block; it enters through its `user/message` when claimed.
    expect(test.terminal.text()).not.toContain('❯ first task')
    expect(test.terminal.text()).toContain('queued for the next turn')
    expect(test.terminal.text()).toContain('thinking')
    test.setStatus('running')
    test.terminal.resize(60)
    await test.settle()
  })

  it('ignores frames and status of other Agents', async () => {
    const test = await bench()
    const other = { id: 'session-other' } as Agent
    test.agent.ctx.emit('agent/assistant-stream', { agent: other, frame: { type: 'start', attemptId: 'x' as never, revision: 1, turn: 1, step: 1 } })
    test.agent.ctx.emit('agent/status', { agent: other, status: 'running' })
    await test.settle()
    expect(test.terminal.text()).not.toContain('thinking')
  })

  it('falls back to the logged request header and then the Agent options for the footer model', async () => {
    const unselected = await bench({ unselected: true })
    await unselected.settle()
    expect(unselected.terminal.text()).toContain('default/default')
    unselected.session.append('turn/start', { turn: 1 })
    unselected.session.append('step/start', { turn: 1, step: 1 })
    unselected.session.append('request/header', { header: { config: { provider: 'logged', model: 'header-model' } }, reason: 'initial' })
    unselected.appendAssistant([{ type: 'text', text: 'x' }], { usage: { inputTokens: 1, outputTokens: 1 } })
    await unselected.settle()
    expect(unselected.terminal.text()).toContain('logged/header-model')
  })

  it('completes slash commands from the editor', async () => {
    const test = await bench()
    test.terminal.type('/')
    await test.settle()
    expect(test.terminal.text()).toContain('/model')
    for (const char of 'qui') test.terminal.type(char)
    await test.settle()
    test.terminal.type(KEY.enter)
    await test.settle()
    // Completion keeps `/quit` in the editor; Enter then submits it.
    test.terminal.type(KEY.enter)
    expect(test.quits).toHaveLength(1)
  })

  it('lets Escape close the completion list instead of arming the stop', async () => {
    const test = await bench({ running: true })
    // A command prefix keeps the list on one page as the command table grows.
    test.terminal.type('/sess')
    await test.settle()
    expect(test.terminal.text()).toContain('/sessions')
    test.terminal.type(KEY.escape)
    await test.settle()
    const closed = await test.screen()
    expect(closed).not.toContain('/sessions')
    expect(closed).not.toContain('press Esc again to stop turn')
    expect(test.calls.cancels).toBe(0)
  })

  it('picks a model from the composed providers', async () => {
    const test = await bench({
      before: (ctx) => {
        ctx.provide('llm', {
          listProviders: () => [{ id: 'p1', name: 'One' }, { id: 'p2', name: 'Two' }, { id: 'p3', name: 'Three' }],
          resolveModelInfo: () => Promise.resolve({}),
          listModels: (provider: string) => {
            if (provider === 'p3') return Promise.reject(new Error('offline'))
            return Promise.resolve(provider === 'p1'
              ? [{ provider, id: 'a', name: 'A', description: 'first' }]
              : [{ provider, id: 'b', name: 'B' }])
          },
        } as never)
      },
    })
    typeLine(test.terminal, '/model')
    await test.settle()
    const screen = test.terminal.text()
    expect(screen).toContain('p3: offline')
    expect(screen).toContain('p1/a')
    expect(screen).toContain('p2/b')
    test.terminal.type(KEY.down)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.agent.model.current()).toEqual({ provider: 'p2', model: 'b' })
    typeLine(test.terminal, '/model')
    await test.settle()
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(test.agent.model.current()).toEqual({ provider: 'p2', model: 'b' })
  })

  it('lists models sorted by provider and model id with numeric parts in order', async () => {
    const test = await bench({
      before: (ctx) => {
        ctx.provide('llm', {
          listProviders: () => [{ id: 'zed', name: 'Zed' }, { id: 'alpha', name: 'Alpha' }],
          resolveModelInfo: () => Promise.resolve({}),
          listModels: (provider: string) => Promise.resolve(provider === 'zed'
            ? [{ provider, id: 'm', name: 'M' }]
            : ['m-10', 'm-9'].map(id => ({ provider, id, name: id }))),
        } as never)
      },
    })
    typeLine(test.terminal, '/model')
    await test.settle()
    const screen = test.terminal.text()
    expect(screen.indexOf('alpha/m-9')).toBeGreaterThan(-1)
    expect(screen.indexOf('alpha/m-9')).toBeLessThan(screen.indexOf('alpha/m-10'))
    expect(screen.indexOf('alpha/m-10')).toBeLessThan(screen.indexOf('zed/m'))
  })

  it('reports when no provider offers a model', async () => {
    const test = await bench()
    typeLine(test.terminal, '/model')
    await test.settle()
    expect(test.terminal.text()).toContain('no models are available')
    typeLine(test.terminal, '/help')
    typeLine(test.terminal, '/quit')
    expect(test.quits).toHaveLength(1)
  })
})

describe('the status bar', () => {
  /** A bench whose context projection gives the bar a segment between the model and the workspace. */
  function benchWithContext(): Promise<Awaited<ReturnType<typeof bench>>> {
    const contextPressure = { projectedTokens: 54_000, pressureTokens: 50_000, contextWindow: 128_000 }
    return bench({
      projections: {
        getProjections: () => ({ asOfSeq: -1, values: { contextPressure } }),
        onChanged: () => () => {},
      },
    })
  }

  it('advertises the status-bar entry key on the one unfocused footer line', async () => {
    const test = await bench()
    await test.settle()
    expect(test.terminal.text()).toContain('Shift+↓')
    expect(test.terminal.text()).not.toContain('Shift+↑ transcript')
    expect(test.terminal.text()).not.toContain('Enter sends')
    expect(test.terminal.text()).not.toContain('←→ segments')
  })

  it('takes focus on Shift+Down, swaps the hints, and types a printable key back into the editor', async () => {
    const test = await bench()
    test.terminal.type(KEY.shiftDown)
    await test.settle()
    expect(test.terminal.text()).toContain('←→ segments · Enter details · Tab regions · Esc input')
    // The first printable key hands the keyboard back and lands at the caret.
    for (const char of 'zzz') test.terminal.type(char)
    await test.settle()
    expect(test.terminal.text()).toContain('Shift+↓')
    expect(test.calls.followups).toHaveLength(0)
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.ctrlO)
    await test.settle()
    test.terminal.type(KEY.escape)
    await test.settle()
    typeLine(test.terminal, ' hello')
    await test.settle()
    expect(test.calls.followups.map(message => message.content)).toEqual([[{ type: 'text', text: 'zzz hello' }]])
  })

  it('leaves a running turn alone while Esc returns focus to the editor, and for the whole handoff window after it', async () => {
    const test = await bench({ running: true })
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(test.calls.cancels).toBe(0)
    // A habitual second press lands inside the handoff window and does nothing
    // at all: it does not even arm the stop.
    test.terminal.type(KEY.escape)
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(test.calls.cancels).toBe(0)
    expect(test.terminal.text()).not.toContain('press Esc again to stop turn')
    test.setNow(BENCH_NOW + ESCAPE_HANDOFF_MS)
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(test.calls.cancels).toBe(0)
    expect(test.terminal.text()).toContain('press Esc again to stop turn 0')
    test.terminal.type(KEY.escape)
    await test.settle()
    expect(test.calls.cancels).toBe(1)
  })

  it('moves the selection with Left and Right, wrapping at both ends', async () => {
    const test = await benchWithContext()
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.right)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.terminal.text()).toContain('reasoning effort: the model\'s own default')
    test.terminal.type(KEY.right)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.terminal.text()).toContain('context: ~54k / 128k (42%)')
    test.terminal.type(KEY.right)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.terminal.text()).toContain('workspace: /work')
    // Past the last segment the selection wraps to the model.
    test.terminal.type(KEY.right)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.terminal.text()).toContain('model: test-model')
    // And before the first one it wraps to the workspace again.
    test.terminal.type(KEY.left)
    await test.settle()
    expect(await test.screen()).toContain('workspace: /work · ←→ segments')
    test.terminal.type(KEY.left)
    await test.settle()
    expect(await test.screen()).toContain('context: ~54k / 128k (42%) · ←→ segments')
  })

  it('lands Right from context on the todo details instead of jumping to the workspace', async () => {
    const contextPressure = { projectedTokens: 54_000, pressureTokens: 50_000, contextWindow: 128_000 }
    const test = await bench({
      projections: {
        getProjections: () => ({
          asOfSeq: -1,
          values: {
            contextPressure,
            todos: [
              { content: 'read the spec', status: 'completed' },
              { content: 'write the data layer', status: 'in_progress' },
              { content: 'wire the picker', status: 'pending' },
            ],
          },
        }),
        onChanged: () => () => {},
      },
    })
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.right)
    test.terminal.type(KEY.right)
    await test.settle()
    expect(await test.screen()).toContain('context: ~54k / 128k (42%) · ←→ segments')
    test.terminal.type(KEY.right)
    await test.settle()
    const screen = await test.screen()
    expect(screen).toContain('todos: 1 done · 1 active · 1 pending')
    expect(screen).not.toContain('workspace: /work · ←→ segments')
  })

  it('opens the effort picker with Shift+Tab only while the editor has focus', async () => {
    const test = await bench({
      before: (ctx) => {
        ctx.provide('llm', {
          resolveModelInfo: () => Promise.resolve({ reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } }),
        } as never)
      },
    })
    test.terminal.type(KEY.shiftTab)
    await test.settle()
    expect(test.terminal.text()).toContain('Reasoning effort · test-provider/test-model')
    expect(test.agent.model.current()).toEqual({ provider: 'test-provider', model: 'test-model' })
    test.terminal.type(KEY.down)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.agent.model.current()).toEqual({ provider: 'test-provider', model: 'test-model', reasoningEffort: 'low' })
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.shiftTab)
    await test.settle()
    // At the bar the same key walks the regions instead, leaving the effort
    // in force; this session draws no panel and has nothing to read, so the
    // walk comes back to the bar itself.
    expect(test.agent.model.current()).toEqual({ provider: 'test-provider', model: 'test-model', reasoningEffort: 'low' })
    test.terminal.type(KEY.left)
    test.terminal.type(KEY.enter)
    await test.settle()
    // Backward from the model wraps to the last segment, not the effort one.
    expect(test.terminal.text()).toContain('workspace: /work')
  })

  it('prints the details of the selected segment and keeps the bar focused', async () => {
    const test = await bench()
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.enter)
    await test.settle()
    const screen = test.terminal.text()
    expect(screen).toContain('provider: test-provider')
    expect(screen).toContain('reasoning effort: the model\'s own default')
    expect(screen).toContain('/model picks the provider and model for the next request')
    expect(test.terminal.text()).toContain('←→ segments · Enter details · Tab regions · Esc input')
  })

  it('keeps the bar when an empty transcript cannot take the keyboard, and leaves it for the editor', async () => {
    const test = await bench()
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.shiftUp)
    await test.settle()
    expect(test.terminal.text()).toContain('nothing in the transcript to read yet')
    expect(test.terminal.text()).toContain('←→ segments · Enter details · Tab regions · Esc input')
    // With no panel between them, Up at the bar reaches the editor, where the
    // next character is typed.
    test.terminal.type(KEY.up)
    await test.settle()
    expect(await test.screen()).not.toContain('←→ segments · Enter details · Tab regions · Esc input')
    typeLine(test.terminal, 'hello')
    await test.settle()
    expect(test.calls.followups.map(message => message.content)).toEqual([[{ type: 'text', text: 'hello' }]])
  })

  it('returns the selection to the first segment on Shift+Down', async () => {
    const test = await benchWithContext()
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.right)
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.terminal.text()).toContain('model: test-model')
  })

  it('keeps Ctrl+C and Ctrl+D global and hands focus back to the editor', async () => {
    const test = await bench()
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.ctrlC)
    await test.settle()
    expect(test.terminal.text()).toContain('press Ctrl+C again to quit')
    expect(test.terminal.text()).toContain('Shift+↓')
    const quitting = await bench()
    quitting.terminal.type(KEY.shiftDown)
    quitting.terminal.type(KEY.ctrlD)
    await quitting.settle()
    expect(quitting.quits).toHaveLength(1)
  })

  it('gives the keyboard to the editor after a modal opened while the bar held it', async () => {
    const test = await bench()
    test.terminal.type(KEY.shiftDown)
    await test.settle()
    const answered = test.ctx.waterfall(
      'approval/request',
      { agent: test.agent, toolName: 'bash' },
      () => Promise.resolve<ApprovalOutcome>('unavailable'),
    )
    await test.settle()
    expect(test.terminal.text()).toContain('Allow bash?')
    test.terminal.type(KEY.enter)
    await expect(answered).resolves.toBe('allowed-once')
    await test.settle()
    expect(test.terminal.text()).toContain('Shift+↓')
    typeLine(test.terminal, 'after the modal')
    await test.settle()
    expect(test.calls.followups.map(message => message.content)).toEqual([[{ type: 'text', text: 'after the modal' }]])
  })

  it('keeps the bar usable after the fact behind the selection disappears', async () => {
    const test = await bench()
    test.appendAssistant([{ type: 'text', text: 'done' }], { usage: { inputTokens: 10, outputTokens: 4 } })
    await test.settle()
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.shiftRight)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.terminal.text()).toContain('this terminal: ↑10 ↓4 last prompt 10')
    // A session switch drops the terminal's own totals, so the usage segment goes with them.
    test.terminal.type(KEY.escape)
    typeLine(test.terminal, '/new')
    await test.settle()
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.terminal.text()).toContain('model: opened-model')
  })

  it('reaches the last segment on Shift+Right and the first on Shift+Left', async () => {
    const test = await bench()
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.shiftRight)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.terminal.text()).toContain('workspace: /work')
    expect(test.terminal.text()).not.toContain('provider: test-provider')
    test.terminal.type(KEY.shiftLeft)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.terminal.text()).toContain('provider: test-provider')
  })

  it('lands Right on the effort picked through Shift+Tab', async () => {
    const test = await bench({
      before: (ctx) => {
        ctx.provide('llm', {
          resolveModelInfo: () => Promise.resolve({ reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } }),
        } as never)
      },
    })
    test.terminal.type(KEY.shiftTab)
    await test.settle()
    expect(test.terminal.text()).toContain('Reasoning effort · test-provider/test-model')
    test.terminal.type(KEY.down)
    test.terminal.type(KEY.enter)
    await test.settle()
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.right)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.terminal.text()).toContain('reasoning effort: low')
    expect(test.terminal.text()).toContain('Shift+Tab or /effort opens the effort list')
    expect(test.terminal.text()).not.toContain('provider: test-provider')
    expect(test.agent.model.current()).toEqual({ provider: 'test-provider', model: 'test-model', reasoningEffort: 'low' })
  })

  it('treats a Shift+Right sequence as one move, whatever the bar draws between the ends', async () => {
    const test = await benchWithContext()
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.shiftRight)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(test.terminal.text()).toContain('workspace: /work')
    expect(test.terminal.text()).not.toContain('context: ~54k / 128k (42%)')
    test.terminal.type(KEY.shiftLeft)
    await test.settle()
    expect(await test.screen()).toContain('provider: test-provider · ←→ segments')
    // One step back from the first segment wraps to the last one, which is
    // where Shift+Right had already landed.
    test.terminal.type(KEY.left)
    await test.settle()
    expect(await test.screen()).toContain('workspace: /work · ←→ segments')
  })

  it('moves by words with Shift+Left and Shift+Right while the editor has the keyboard', async () => {
    const test = await bench()
    for (const char of 'I want to do') test.terminal.type(char)
    test.terminal.type(KEY.shiftLeft)
    for (const char of 'quickly ') test.terminal.type(char)
    test.terminal.type(KEY.shiftRight)
    test.terminal.type('!')
    await test.settle()
    expect(test.terminal.text()).not.toContain('←→ segments')
    typeLine(test.terminal, '')
    await test.settle()
    expect(test.calls.followups.map(message => message.content)).toEqual([[{ type: 'text', text: 'I want to quickly do!' }]])
  })
})

/**
 * Open a turn on the bound session and put the bench clock `elapsedMs` past
 * the start the log recorded, so the readout is the spec's own number.
 * @param test - the running bench.
 * @param turn - the turn number the event carries.
 * @param elapsedMs - how far past the start the clock sits.
 */
function startTurn(test: Awaited<ReturnType<typeof bench>>, turn: number, elapsedMs: number): void {
  test.session.append('turn/start', { turn })
  const started = test.session.ownEvents().at(-1)?.time ?? 0
  test.setNow(started + elapsedMs)
}

describe('the running-turn counter', () => {
  it('appears on turn/start, advances on a tick, and goes away on turn/end', async () => {
    const test = await bench()
    await test.settle()
    expect(await test.screen()).not.toContain('turn 0s')
    startTurn(test, 4, 0)
    await test.settle()
    expect(test.terminal.text()).toContain('turn 0s')
    expect(test.tickArmed()).toBe(true)
    // One period with nothing else happening still moves the readout.
    test.tick()
    await test.settle()
    expect(test.terminal.text()).toContain('turn 1s')
    test.session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })
    await test.settle()
    expect(await test.screen()).not.toContain('turn 1s')
    expect(test.tickArmed()).toBe(false)
  })

  it('details the turn, when it started, and what is queued behind it', async () => {
    const test = await bench({ running: true })
    startTurn(test, 4, 72_000)
    const later = createUserMessage({ content: [{ type: 'text', text: 'later' }], source: { kind: 'user' } })
    test.agent.inbox.append('next-turn', later)
    test.agent.ctx.emit('agent/inbox/inserted', { agent: test.agent, message: later })
    await test.settle()
    // Follow-ups are drawn; Shift+Down still reaches the bar, not the list.
    test.terminal.type(KEY.shiftDown)
    test.terminal.type(KEY.right)
    test.terminal.type(KEY.right)
    test.terminal.type(KEY.enter)
    await test.settle()
    const screen = test.terminal.text()
    expect(screen).toContain('turn 4')
    expect(screen).toContain('elapsed: 1m12s')
    expect(screen).toContain('queued: 1 for the next turn · 0 for the next step')
    expect(screen).toMatch(/started: \d{4}-\d{2}-\d{2} \d{2}:\d{2}/u)
  })
})

/**
 * Log one assistant message on a child session, as the child's model call
 * commits it.
 * @param child - the child that speaks.
 * @param content - the message's content blocks.
 */
function narrate(child: BenchChild, content: Parameters<typeof createAssistantMessage>[0]['content']): void {
  child.session.append('assistant/message', {
    stream: [],
    turn: 1,
    step: 1,
    message: createAssistantMessage({ content, source: { provider: 'test-provider', model: 'test-model' } }),
  }, { surfaceOp: 'append' })
}

/**
 * The activity-board row of a child that has said nothing yet: its spinner
 * glyph and label, and nothing after the label.
 * @param label - the child's label.
 * @returns a pattern matching that one screen row.
 */
function boardRow(label: string): RegExp {
  return new RegExp(`^\\s*\\S ${label.replaceAll(/[()]/gu, String.raw`\$&`)}\\s*$`, 'mu')
}

describe('the activity board', () => {
  it('mounts todo rows above the editor, scratches a completed item, and leaves with turn/end', async () => {
    let todos: TodoItem[] = []
    const test = await bench({ color: true, projections: projectionsStub(() => ({ todos })) })
    todos = [
      { content: 'read the spec', status: 'pending' },
      { content: 'write the layer', status: 'in_progress' },
    ]
    writeTodos(test, todos)
    const later = createUserMessage({ content: [{ type: 'text', text: 'later on' }], source: { kind: 'user' } })
    test.agent.inbox.append('next-turn', later)
    test.agent.ctx.emit('agent/inbox/inserted', { agent: test.agent, message: later })
    let screen = await test.screen()
    expect(screen).toContain('○ read the spec')
    expect(screen).toMatch(spinning('write the layer', 'tool'))
    expect(screen.indexOf('follow-ups')).toBeLessThan(screen.indexOf('○ read the spec'))
    expect(screen.indexOf('○ read the spec')).toBeLessThan(screen.indexOf('test-model'))

    todos = [
      { content: 'read the spec', status: 'completed' },
      { content: 'write the layer', status: 'in_progress' },
    ]
    test.session.append('todo/write', { todos })
    screen = await test.screen()
    expect(screen).toContain('✓ read the spec')
    expect(test.terminal.output).toContain('\u001b[9m')

    test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    screen = await test.screen()
    expect(screen).not.toContain('read the spec')
    expect(screen).not.toContain('write the layer')
  })

  it('draws a descendant from its own narration, and only from catalog membership, ignoring fork lineage', async () => {
    const entries: SubagentDescendantListEntry[] = [{
      kind: 'child',
      id: 'session-kid' as SessionId,
      activity: 'running',
      mode: 'one-shot',
      hasChildren: false,
      parentId: 'session-tui-test' as SessionId,
      depth: 1,
    }]
    const test = await bench({ subagents: () => Promise.resolve(entries) })
    const kid = await test.createChild({ id: 'session-kid' })
    test.tick()
    await test.settle()
    test.ctx.emit('subagent/start', { runId: 'run-kid', provider: 'test', id: kid.id, local: true } as never)
    let screen = await test.screen()
    expect(screen).toMatch(boardRow('session-kid'))

    kid.session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: 'call-1' as ToolCallId,
      name: 'bash',
      arguments: '{"command":"ls"}',
    })
    kid.session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId: 'call-1' as ToolCallId,
        content: [{ type: 'text', text: 'listed files' }],
        isError: false,
      }),
    }, { surfaceOp: 'append' })
    screen = await test.screen()
    expect(screen).toMatch(boardRow('session-kid'))
    expect(screen).not.toContain('listed files')
    expect(screen).not.toContain('session-kid › calling bash')

    narrate(kid, [{ type: 'text', text: 'I read the config. Now merging the sandbox profile.' }])
    screen = await test.screen()
    expect(screen).toContain('session-kid › Now merging the sandbox profile.')

    narrate(kid, [{ type: 'reasoning', text: 'Considering whether to rewrite the hook.' }])
    narrate(kid, [{ type: 'text', text: '' }])
    screen = await test.screen()
    expect(screen).toContain('session-kid › Now merging the sandbox profile.')
    expect(screen).not.toContain('Considering whether')

    kid.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    screen = await test.screen()
    expect(screen).toContain('✓ session-kid › done')
    expect(screen).not.toContain('Now merging the sandbox profile.')

    const stranger = await test.createChild({ id: 'session-stranger', parent: 'session-other' as SessionId })
    test.ctx.emit('subagent/start', { runId: 'run-stranger', provider: 'test', id: stranger.id, local: true } as never)
    narrate(stranger, [{ type: 'text', text: 'Stranger narration.' }])
    screen = await test.screen()
    expect(screen).not.toContain('session-stranger')
    expect(screen).not.toContain('Stranger narration.')
    expect(screen).toContain('✓ session-kid › done')

    const orphan = await test.createChild({ id: 'session-orphan' })
    narrate(orphan, [{ type: 'text', text: 'Orphan narration.' }])
    screen = await test.screen()
    expect(screen).not.toContain('Orphan narration.')
  })

  it('gives every running child its own row, and settles one without touching the others', async () => {
    const entries: SubagentDescendantListEntry[] = ['resolver', 'writer', 'silent'].map(label => ({
      kind: 'child',
      id: `session-${label}` as SessionId,
      activity: 'running',
      mode: 'one-shot',
      hasChildren: false,
      parentId: 'session-tui-test' as SessionId,
      depth: 1,
      label,
    }))
    const test = await bench({ subagents: () => Promise.resolve(entries) })
    const resolver = await test.createChild({ id: 'session-resolver' })
    const writer = await test.createChild({ id: 'session-writer' })
    const silent = await test.createChild({ id: 'session-silent' })
    test.tick()
    await test.settle()
    for (const child of [resolver, writer]) {
      child.session.append('turn/start', { turn: 1 })
    }
    narrate(resolver, [{ type: 'text', text: 'Merging the sandbox profile now.' }])
    narrate(writer, [{ type: 'text', text: 'Reconciling the README sections.' }])
    narrate(silent, [{ type: 'text', text: '' }])
    let screen = await test.screen()
    expect(screen).toMatch(boardRow('silent'))
    expect(screen).toContain('resolver › Merging the sandbox profile now.')
    expect(screen).toContain('writer › Reconciling the README sections.')

    narrate(resolver, [{ type: 'text', text: 'Resolving the auth-review hook.' }])
    resolver.session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'E_TEST', message: 'boom' } } })
    screen = await test.screen()
    expect(screen).toContain('✗ resolver › turn failed: E_TEST: boom')
    expect(screen).toContain('writer › Reconciling the README sections.')
    expect(screen).toMatch(boardRow('silent'))
    expect(screen.indexOf('writer ›')).toBeLessThan(screen.indexOf('resolver ›'))
  })

  it('labels catalog-confirmed external lifecycle work without opening a local child session', async () => {
    const entries: SubagentDescendantListEntry[] = [{
      kind: 'child',
      id: 'external-run' as SessionId,
      activity: 'inactive',
      mode: 'external',
      hasChildren: false,
      parentId: 'session-tui-test' as SessionId,
      depth: 1,
      label: 'code review',
    }]
    const test = await bench({ subagents: () => Promise.resolve(entries) })
    test.ctx.emit('subagent/start', { runId: 'run-external', provider: 'codex', id: 'external-run', local: false } as never)
    test.tick()
    await test.settle()
    expect(await test.screen()).toMatch(boardRow('code review (external task)'))
    test.ctx.emit('subagent/end', { runId: 'run-external', provider: 'codex', id: 'external-run', local: false, stopReason: 'completed' } as never)
    expect(await test.screen()).toContain('✓ code review (external task) › done')
  })

  it('names a candidate the listing could not read by its id on the activity line', async () => {
    const entries: SubagentDescendantListEntry[] = [{
      kind: 'diagnostic',
      id: 'session-broken' as SessionId,
      reason: 'corrupt',
      parentId: 'session-tui-test' as SessionId,
      depth: 1,
    }]
    const test = await bench({ subagents: () => Promise.resolve(entries) })
    test.tick()
    await test.settle()
    test.ctx.emit('subagent/start', { runId: 'run-broken', provider: 'test', id: 'session-broken', local: true } as never)
    expect(await test.screen()).toMatch(boardRow('session-broken'))
  })

  it('names a listed descendant and a bound-parent stop reason without the last assistant message', async () => {
    const entries: SubagentDescendantListEntry[] = []
    const test = await bench({ subagents: () => Promise.resolve(entries) })
    const listed = await test.createChild({ id: 'session-listed', parent: 'session-other' as SessionId })
    entries.push({
      kind: 'child',
      id: listed.id,
      activity: 'running',
      mode: 'one-shot',
      hasChildren: false,
      parentId: 'session-other' as SessionId,
      depth: 1,
      label: 'reviewer',
    })
    listed.setStatus('running')
    test.tick()
    await test.settle()
    listed.session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: 'call-2' as ToolCallId,
      name: 'read',
      arguments: '{',
    })
    let screen = await test.screen()
    expect(screen).not.toMatch(boardRow('reviewer'))

    const start = { runId: 'run-1', provider: 'test', id: listed.id, local: true }
    test.ctx.emit('subagent/start', start as never)
    test.ctx.emit('subagent/start', start as never)
    screen = await test.screen()
    expect(screen).toMatch(boardRow('reviewer'))
    expect(screen).not.toContain('reviewer › calling read')

    test.ctx.emit('subagent/end', {
      runId: 'run-1',
      provider: 'test',
      id: listed.id,
      local: true,
      stopReason: 'aborted',
      lastAssistantMessage: [{ type: 'text', text: 'secret child reply' }],
    } as never)
    screen = await test.screen()
    expect(screen).toContain('✗ reviewer › aborted')
    expect(screen).not.toContain('secret child reply')

    test.ctx.emit('subagent/end', {
      runId: 'run-2',
      provider: 'test',
      id: 'session-elsewhere',
      local: true,
      stopReason: 'error',
      lastAssistantMessage: [{ type: 'text', text: 'other parent reply' }],
    } as never)
    screen = await test.screen()
    expect(screen).not.toContain('other parent reply')
    expect(screen).toContain('✗ reviewer › aborted')
  })

  it('leaves the board unmounted after replaying a finished session', async () => {
    const todos: TodoItem[] = [{ content: 'replayed task', status: 'pending' }]
    const test = await bench({
      projections: projectionsStub(() => ({ todos })),
      history: [
        { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
        { type: 'todo/write', seq: 1, time: 2, data: { todos } },
        { type: 'todo/write', seq: 2, time: 3, data: { todos } },
        { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } },
      ] as never[],
    })
    const screen = await test.screen()
    expect(screen).not.toContain('replayed task')
  })

  it('repaints a fading board row on the shared fade tick', async () => {
    let todos: TodoItem[] = []
    const test = await bench({
      color: true,
      env: { COLORTERM: 'truecolor' },
      background: 'rgb:0000/0000/0000',
      projections: projectionsStub(() => ({ todos })),
      subagents: () => Promise.resolve([{
        kind: 'child',
        id: 'session-fade' as SessionId,
        activity: 'running',
        mode: 'one-shot',
        hasChildren: false,
        parentId: 'session-tui-test' as SessionId,
        depth: 1,
      }]),
    })
    todos = [{ content: 'fade me', status: 'pending' }]
    writeTodos(test, todos)
    const kid = await test.createChild({ id: 'session-fade' })
    test.tick()
    await test.settle()
    narrate(kid, [{ type: 'text', text: 'Rebuilding the fixtures.' }])
    await test.settle()
    expect(test.tickArmed(FADE_TICK_MS)).toBe(true)
    test.runTick(FADE_TICK_MS)
    const screen = await test.screen()
    expect(screen).toContain('○ fade me')
    expect(screen).toContain('session-fade › Rebuilding the fixtures.')
  })

  it('draws no todo rows when the projection has not published the list', async () => {
    const test = await bench({ projections: projectionsStub(() => ({ todos: null })) })
    test.session.append('turn/start', { turn: 1 })
    test.session.append('todo/write', { todos: [{ content: 'hidden until projected', status: 'pending' }] })
    expect(await test.screen()).not.toContain('hidden until projected')
  })

  it('spins an in-progress todo on the spinner tick and stops once none is in progress', async () => {
    let todos: TodoItem[] = [{ content: 'write the layer', status: 'in_progress' }]
    const test = await bench({ projections: projectionsStub(() => ({ todos })) })
    writeTodos(test, todos)
    await test.settle()
    expect(test.tickArmed(BENCH_SPINNER_MS)).toBe(true)
    expect((await test.screen()).match(spinning('write the layer', 'tool'))?.[0]).toBe(`${TOOL_SPINNERS.todo[0]} write the layer`)
    test.runTick(BENCH_SPINNER_MS)
    expect((await test.screen()).match(spinning('write the layer', 'tool'))?.[0]).toBe(`${TOOL_SPINNERS.todo[1]} write the layer`)
    todos = [{ content: 'write the layer', status: 'completed' }]
    test.session.append('todo/write', { todos })
    await test.settle()
    expect(test.tickArmed(BENCH_SPINNER_MS)).toBe(false)
  })

  it('staggers an in-progress todo against a running card, and parallel in-progress todos against each other', async () => {
    let todos: TodoItem[] = []
    const withCard = await bench({ projections: projectionsStub(() => ({ todos })) })
    withCard.appendToolCall('call-1', 'todo_write', { todos: [] })
    todos = [{ content: 'build the client', status: 'in_progress' }]
    writeTodos(withCard, todos)
    await expectDistinctGlyphs(withCard, 2, screen => [...glyphsOf(screen, 'todo_write', 'tool'), ...glyphsOf(screen, 'build the client', 'tool')])

    let parallelTodos: TodoItem[] = []
    const parallel = await bench({ projections: projectionsStub(() => ({ todos: parallelTodos })) })
    parallelTodos = [
      { content: 'build the client', status: 'in_progress' },
      { content: 'build the server', status: 'in_progress' },
    ]
    writeTodos(parallel, parallelTodos)
    await expectDistinctGlyphs(parallel, 2, screen => [...glyphsOf(screen, 'build the client', 'tool'), ...glyphsOf(screen, 'build the server', 'tool')])
  })
})

describe('working indicators', () => {
  it('retires the spinner once the running card scrolls out of the repaint window', async () => {
    const test = await bench()
    test.terminal.resize(80, 10)
    test.appendToolCall('offscreen', 'bash', { command: 'ls' })
    await test.settle()
    expect(test.tickArmed(BENCH_SPINNER_MS)).toBe(true)
    typeLine(test.terminal, '/help')
    await test.screen()
    test.runTick(BENCH_SPINNER_MS)
    expect(test.tickArmed(BENCH_SPINNER_MS)).toBe(false)
  })

  it('spins a running tool card one frame per spinner tick and disarms the tick when the result lands', async () => {
    const test = await bench()
    await test.settle()
    test.appendToolCall('call-1', 'bash', { command: 'ls' })
    await test.settle()
    expect(test.tickArmed(BENCH_SPINNER_MS)).toBe(true)
    expect((await test.screen()).match(spinning('bash', 'tool'))?.[0]).toBe(`${TOOL_SPINNERS.shell[0]} bash`)
    test.runTick(BENCH_SPINNER_MS)
    expect((await test.screen()).match(spinning('bash', 'tool'))?.[0]).toBe(`${TOOL_SPINNERS.shell[1]} bash`)
    test.appendToolResult('call-1', [{ type: 'text', text: 'ok' }])
    test.runTick(BENCH_SPINNER_MS)
    expect(await test.screen()).toContain('◆ bash')
    expect(test.tickArmed(BENCH_SPINNER_MS)).toBe(false)
  })

  it('steps the activity glyph on the spinner tick and keeps the beat as the label changes animation', async () => {
    const test = await bench({ running: true })
    await test.settle()
    expect(test.tickArmed(BENCH_SPINNER_MS)).toBe(true)
    expect(await test.screen()).toContain(`${ACTIVITY_SPINNERS.thinking[0]} thinking`)
    test.runTick(BENCH_SPINNER_MS)
    expect(await test.screen()).toContain(`${ACTIVITY_SPINNERS.thinking[1]} thinking`)
    test.stream.start()
    test.stream.chunk({ type: 'text-delta', index: 0, text: 'hello' })
    expect(await test.screen()).toContain(`${ACTIVITY_SPINNERS.writing[1]} writing`)
    test.runTick(BENCH_SPINNER_MS)
    expect(await test.screen()).toContain(`${ACTIVITY_SPINNERS.writing[2]} writing`)
    test.stream.chunk({ type: 'tool-call-delta', index: 1, id: 'call-1' as never, name: 'bash', argumentsDelta: '' })
    let screen = await test.screen()
    expect(screen).toContain(`${ACTIVITY_SPINNERS.calling[2]} Running command`)
    expect(screen).toContain(`${TOOL_SPINNERS.shell[2]} bash`)
    test.runTick(BENCH_SPINNER_MS)
    screen = await test.screen()
    expect(screen).toContain(`${ACTIVITY_SPINNERS.calling[3]} Running command`)
    expect(screen).toContain(`${TOOL_SPINNERS.shell[3]} bash`)
  })

  it('never draws the glyph of the running card the activity line names', async () => {
    const test = await bench({ running: true })
    test.appendToolCall('call-1', 'bash', { command: 'ls' })
    await expectDistinctGlyphs(test, 2, screen => [...glyphsOf(screen, 'Running command', 'calling'), ...glyphsOf(screen, 'bash', 'tool')])
  })

  it('staggers running cards of every tool so no two draw the same glyph at any instant', async () => {
    const test = await bench()
    test.appendToolCall('call-1', 'bash', { command: 'ls' })
    test.appendToolCall('call-2', 'bash', { command: 'pwd' })
    test.appendToolCall('call-3', 'edit', { path: 'a.ts' })
    test.appendToolCall('call-4', 'read', { path: 'b.ts' })
    await expectDistinctGlyphs(test, 4, screen => ['bash', 'edit', 'read'].flatMap(label => glyphsOf(screen, label, 'tool')))
  })

  it('draws each running tool card and folded subagent row in that tool\'s family animation', async () => {
    const test = await bench()
    await test.settle()
    test.appendToolCall('call-1', 'bash', { command: 'ls' })
    test.appendToolCall('call-2', 'edit', { path: 'src/app.ts' })
    test.appendToolCall('call-3', 'read', { path: 'package.json' })
    test.appendToolCall('call-4', 'plugin_manager', {})
    test.appendToolCall('call-5', 'subagent', { description: 'Explore order services', prompt: 'Read the order code.' })
    const screen = await test.screen()
    expect(screen).toContain(`${TOOL_SPINNERS.shell[0]} bash`)
    expect(screen).toContain(`${TOOL_SPINNERS.edit[0]} edit`)
    expect(screen).toContain(`${TOOL_SPINNERS.search[0]} read`)
    expect(screen).toContain(`${TOOL_SPINNERS.other[0]} plugin_manager`)
    expect(screen).toContain(`${TOOL_SPINNERS.subagent[0]} subagent`)
  })

  it('runs one spinner tick for the activity line, the cards, and the board, and none once nothing animates', async () => {
    let todos: TodoItem[] = [{ content: 'write the layer', status: 'in_progress' }]
    const test = await bench({ running: true, projections: projectionsStub(() => ({ todos })) })
    writeTodos(test, todos)
    test.appendToolCall('call-1', 'bash', { command: 'ls' })
    await test.settle()
    expect(test.tickDelaysMs().filter(delayMs => delayMs === BENCH_SPINNER_MS)).toHaveLength(1)
    test.runTick(BENCH_SPINNER_MS)
    const screen = await test.screen()
    expect(screen).toContain(`${ACTIVITY_SPINNERS.calling[1]} Running command`)
    // The card and the todo row are different families, so both draw that family's second frame.
    expect(new Set([...glyphsOf(screen, 'bash', 'tool'), ...glyphsOf(screen, 'write the layer', 'tool')])).toEqual(new Set([TOOL_SPINNERS.shell[1], TOOL_SPINNERS.todo[1]]))
    test.appendToolResult('call-1', [{ type: 'text', text: 'ok' }])
    todos = [{ content: 'write the layer', status: 'completed' }]
    test.session.append('todo/write', { todos })
    expect(test.tickDelaysMs().filter(delayMs => delayMs === BENCH_SPINNER_MS)).toHaveLength(1)
    test.setStatus('idle')
    expect(test.tickArmed(BENCH_SPINNER_MS)).toBe(false)
  })

  it('steps every working animation on the configured frame period', async () => {
    const test = await bench({ running: true, spinnerMs: 240 })
    test.appendToolCall('call-1', 'bash', { command: 'ls' })
    expect(test.tickDelaysMs().filter(delayMs => delayMs === 240)).toHaveLength(1)
    expect(test.tickArmed(BENCH_SPINNER_MS)).toBe(false)
    for (let step = 0; step < 3; step += 1) {
      const now = BENCH_NOW + step * 240
      const screen = await test.screen()
      expect(screen).toContain(`${spinnerFrame(ACTIVITY_SPINNERS.calling, now, 240)} Running command`)
      expect(screen).toContain(`${spinnerFrame(TOOL_SPINNERS.shell, now, 240)} bash`)
      test.runTick(240)
    }
  })

  it('draws no animated glyph and arms no spinner tick under reduced motion', async () => {
    const todos: TodoItem[] = [{ content: 'write the layer', status: 'in_progress' }]
    const test = await bench({ running: true, reducedMotion: true, projections: projectionsStub(() => ({ todos })) })
    writeTodos(test, todos)
    test.appendToolCall('call-1', 'bash', { command: 'ls' })
    const screen = await test.screen()
    expect(screen).toContain('● bash')
    expect(screen).toContain(`${TODO_GLYPH.in_progress} write the layer`)
    expect(screen).toMatch(/^ *Running command/mu)
    expect(screen).not.toMatch(/[\u2800-\u28ff]/u)
    expect(test.tickArmed(BENCH_SPINNER_MS)).toBe(false)
  })

  it('draws a static glyph and arms no spinner tick for a replayed card', async () => {
    const history = [
      { type: 'tool/call', seq: 1, time: 1, data: { turn: 1, step: 1, callId: 'c', name: 'bash', arguments: '{"command":"ls"}' } },
    ] as never[]
    const replayed = await bench({ history })
    expect(await replayed.screen()).toContain('● bash')
    expect(replayed.tickArmed(BENCH_SPINNER_MS)).toBe(false)
  })

  it('renders terminal exit codes, signals, errors, and ok outcomes from TerminalResultView live and on replay', async () => {
    const before: NonNullable<Parameters<typeof bench>[0]>['before'] = async (ctx) => {
      await mountBenchTools(ctx)
      ctx.tools.register({
        name: 'bash',
        description: 'shell',
        parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] },
        execute: () => Promise.resolve('unused'),
        presentCall: args => ({ card: 'terminal', command: (args as { command: string }).command, title: (args as { command: string }).command }),
        presentResult: (_args, result) => {
          const text = result.content[0]?.type === 'text' ? result.content[0].text : ''
          if (text === 'EXIT2') return { card: 'terminal', output: 'boom', exitCode: 2 }
          if (text === 'SIGTERM') return { card: 'terminal', output: '', signal: 'SIGTERM' }
          if (text === 'EXIT0') return { card: 'terminal', output: 'ok', exitCode: 0 }
          return { card: 'generic', content: [...result.content] }
        },
      })
    }
    const live = await bench({ before, color: false, reducedMotion: true })
    live.appendToolCall('c-ok', 'bash', { command: 'true' })
    live.appendToolResult('c-ok', [{ type: 'text', text: 'EXIT0' }], false)
    live.appendToolCall('c-exit', 'bash', { command: 'false' })
    live.appendToolResult('c-exit', [{ type: 'text', text: 'EXIT2' }], false)
    live.appendToolCall('c-sig', 'bash', { command: 'killme' })
    live.appendToolResult('c-sig', [{ type: 'text', text: 'SIGTERM' }], false)
    live.appendToolCall('c-err', 'bash', { command: 'denied' })
    live.appendToolResult('c-err', [{ type: 'text', text: 'permission denied' }], true)
    const history = live.session.ownEvents()
    const check = (screen: string): void => {
      expect(screen).toMatch(/◆ bash\r?\n/)
      expect(screen).not.toContain('bash · exit 0')
      expect(screen).toContain('◆ bash · exit 2')
      expect(screen).not.toContain('✗ bash · exit 2')
      expect(screen).toContain('◆ bash · signal SIGTERM')
      expect(screen).toContain('✗ bash · failed')
    }
    try {
      check(await live.screen())
    } finally {
      live.app.stop()
      await live.ctx.fiber.dispose()
    }
    const replay = await bench({ before, history, color: false, reducedMotion: true })
    try {
      check(await replay.screen())
    } finally {
      replay.app.stop()
      await replay.ctx.fiber.dispose()
    }
  })

  it('streams a running shell tail via non-consuming jobs.readAt and shows plain working phrase with elapsed time', async () => {
    let handleRef: JobHandle | undefined
    const test = await bench({
      running: true,
      reducedMotion: true,
      before: async (ctx) => {
        await mountBenchTools(ctx)
        await ctx.plugin(LocalJobRegistry)
        await ctx.plugin(ToolJobs)
        ctx.tools.register({
          name: 'bash',
          description: 'shell',
          parameters: { type: 'object', properties: { command: { type: 'string' }, description: { type: 'string' } } },
          output: { schema: { type: 'string' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
          execute: () => Promise.resolve('ok'),
          presentCall: (args) => {
            const { command, description } = args as { command: string; description: string }
            return { card: 'terminal', title: command, description }
          },
        })
      },
    })
    try {
      test.appendToolCall('c-live', 'bash', { command: 'pnpm test src/api', description: 'Run the API tests' })
      const jobId = test.ctx.jobs.start({
        kind: 'bash',
        label: 'pnpm test src/api',
        owner: test.agent.id,
        toolCall: { callId: 'c-live' as ToolCallId, rootCallId: 'c-live' as ToolCallId },
        run: (handle) => {
          handleRef = handle
          let resolveDone!: (outcome: JobOutcome) => void
          const done = new Promise<JobOutcome>((resolve) => { resolveDone = resolve })
          return {
            cancel: () => { resolveDone({ status: 'killed' }) },
            done,
          }
        },
      })
      handleRef?.append('line 1\nline 2\nline 3\nline 4\n')
      await test.settle()
      const screen = await test.screen()
      expect(screen).toContain('Running the API tests · 0s')
      expect(screen).not.toContain('line 1')
      expect(screen).toContain('line 2')
      expect(screen).toContain('line 3')
      expect(screen).toContain('line 4')
      // Model-facing read must still receive the complete unconsumed stream.
      expect(test.ctx.jobs.read(jobId, test.agent.id).chunks.map(chunk => chunk.text).join('')).toBe('line 1\nline 2\nline 3\nline 4\n')
      test.tick(4000)
      await test.settle()
      expect(await test.screen()).toContain('● bash Run the API tests · 4s')
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })

  it('keeps timing a tool whose description is shown as written', async () => {
    const test = await bench({
      running: true,
      reducedMotion: true,
      before: async (ctx) => {
        await mountBenchTools(ctx)
        ctx.tools.register({
          name: 'bash',
          description: 'shell',
          parameters: { type: 'object', properties: {} },
          output: { schema: { type: 'string' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
          execute: () => Promise.resolve('ok'),
          presentCall: () => ({ card: 'terminal', title: 'ls', description: 'List files' }),
        })
      },
    })
    test.appendToolCall('c-list', 'bash', {})
    test.tick(2000)
    await test.settle()
    expect(await test.screen()).toContain('List files · 2s')
    expect(await test.screen()).not.toContain('Running List files')
  })

  it('shows elapsed time only on a running shell card when no job registry is mounted', async () => {
    const test = await bench({ running: true, reducedMotion: true })
    try {
      test.appendToolCall('c-no-jobs', 'bash', { command: 'sleep 5' })
      test.tick(3000)
      await test.settle()
      const screen = await test.screen()
      expect(screen).toContain('● bash')
      expect(screen).toContain('· 3s')
      expect(screen).toContain(TOOL_RUNNING_ROW)
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })

  it('paints the activity glyph in the accent color beside the shimmered word, and only the dim word under reduced motion', async () => {
    const test = await bench({ running: true, color: true })
    await test.settle()
    const on = createPalette(true)
    // The sweep rests past the word's end at the bench instant; two frames
    // later it is back on the first character.
    const now = BENCH_NOW + 2 * BENCH_SPINNER_MS
    const sweep = shimmer(on, 'thinking', now, BENCH_SPINNER_MS)
    expect(sweep).toBe(`${on.bold('t')}h${on.dim('inking')}`)
    test.runTick(BENCH_SPINNER_MS, 2 * BENCH_SPINNER_MS)
    await test.settle()
    expect(test.terminal.output).toContain(`${on.accent(ACTIVITY_SPINNERS.thinking[2])} ${sweep}`)
    const reduced = await bench({ running: true, color: true, reducedMotion: true })
    await reduced.settle()
    expect(reduced.terminal.output).toContain('\u001b[2mthinking\u001b[22m')
    expect(reduced.terminal.text()).not.toMatch(/[\u2800-\u28ff]/u)
  })

  it('draws a prompt steered into a stepped turn on the darker band, and the turn-opening prompt on the ordinary one', async () => {
    const test = await bench({ color: true })
    const opening = createUserMessage({ content: [{ type: 'text', text: 'open the turn' }], source: { kind: 'user' } })
    const steered = createUserMessage({ content: [{ type: 'text', text: 'change course' }], source: { kind: 'user' } })
    test.session.append('turn/start', { turn: 1 })
    test.session.append('user/message', opening, { surfaceOp: 'append' })
    test.session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createAssistantMessage({ content: [{ type: 'text', text: 'working' }], source: { provider: 'test-provider', model: 'test-model' } }),
    }, { surfaceOp: 'append' })
    test.session.append('user/message', steered, { surfaceOp: 'append' })
    await test.settle()
    const output = test.terminal.output
    expect(output).toMatch(/\u001b\[48;5;236m[^\n]*open the turn/u)
    expect(output).toMatch(/\u001b\[48;5;234m[^\n]*change course/u)
    expect(output).not.toMatch(/\u001b\[48;5;234m[^\n]*open the turn/u)
  })
})

/** Hooks of a job that runs until something stops it. */
function unending(): JobHooks {
  return { cancel() {}, done: new Promise<JobOutcome>(() => {}) }
}

/**
 * Mount the tool runtime, the local job registry with the job tools that
 * serve its owners, and a `bash` tool whose call registers a process job of
 * its own and holds it, as the shell tools do.
 * @param ctx - the bench context.
 */
async function composeShellCalls(ctx: Context): Promise<void> {
  await mountBenchTools(ctx)
  await ctx.plugin(LocalJobRegistry)
  await ctx.plugin(ToolJobs)
  ctx.tools.register(defineTool({
    name: 'bash',
    description: 'Held shell.',
    parameters: { command: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    presentCall: args => ({ card: 'generic', title: `run ${args.command}` }),
    execute: (args, exec) => new Promise<string>(() => {
      ctx.jobs.start({ kind: 'bash', label: args.command, ...exec.agent === undefined ? {} : { owner: exec.agent.id }, run: unending })
    }),
  }))
}

/**
 * Dispatch one foreground `bash` call for `agent`, as the loop dispatches a model's call.
 * @param test - the bench.
 * @param agent - the Agent the call runs for.
 * @param command - the call's command.
 */
function runShellCall(test: Bench, agent: Agent, command: string): void {
  void executeToolFixture(test.ctx, { callId: `call-${command}` as ToolCallId, name: 'bash', arguments: { command }, agent, signal: new AbortController().signal })
}

/** A listed child that finished and is not resident, so viewing it resumes it through the host. */
const FINISHED_CHILD = {
  kind: 'child',
  id: 'session-done',
  activity: 'inactive',
  mode: 'one-shot',
  hasChildren: false,
  parentId: 'session-tui-test',
  depth: 1,
  label: 'finished',
}

describe('quitting', () => {
  it('counts the commands, background jobs, and running subagents of the session tree, and names them on the quit line', async () => {
    const test = await bench({ running: true, before: composeShellCalls })
    test.terminal.type(KEY.ctrlC)
    await test.settle()
    expect(test.terminal.text()).toContain('press Ctrl+C again to quit')
    expect(test.terminal.text()).not.toContain('· stops')
    test.terminal.type(KEY.right)

    const child = await test.createChild({ owner: test.agent })
    const grandchild = await test.createChild({ owner: child.agent, parent: child.id, depth: 2 })
    const idle = await test.createChild({ owner: test.agent })
    const stranger = await test.createChild()
    for (const running of [child, grandchild, stranger]) running.setStatus('running')
    runShellCall(test, test.agent, 'make')
    runShellCall(test, child.agent, 'make test')
    const { jobs } = test.ctx
    jobs.start({ kind: 'bash', label: 'serve', owner: test.agent.id, run: unending })
    // Every member's listing returns an unowned job; the census counts it once.
    jobs.start({ kind: 'bash', label: 'shared', run: unending })
    jobs.start({ kind: 'bash', label: 'grandchild job', owner: grandchild.id, run: unending })
    jobs.start({ kind: 'bash', label: 'idle child job', owner: idle.id, run: unending })
    jobs.start({ kind: 'bash', label: 'finished', owner: test.agent.id, run: () => ({ cancel() {}, done: Promise.resolve<JobOutcome>({ status: 'completed' }) }) })
    jobs.start({ kind: 'bash', label: 'elsewhere', owner: stranger.id, run: unending })
    await test.settle()
    const work = { commands: 2, jobs: 4, subagents: 2 }
    expect(test.app.liveWork()).toEqual(work)

    test.terminal.type(KEY.ctrlC)
    await test.settle()
    expect(test.terminal.text()).toContain('press Ctrl+C again to quit · stops 2 commands, 4 background jobs, 2 subagents')
    test.terminal.type(KEY.ctrlC)
    expect(test.requests).toEqual([{ work, cause: 'user' }])
  })

  it('counts under the root session from inside a subagent view, and still does once the quit released the views', async () => {
    const test = await bench({
      subagents: () => Promise.resolve([{ ...FINISHED_CHILD, id: 'session-kid', activity: 'running', label: 'explorer' }] as never),
    })
    const child = await test.createChild({ id: 'session-kid', owner: test.agent })
    child.setStatus('running')
    typeLine(test.terminal, '/subagents')
    await test.settle()
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(await test.screen()).toContain('subagent explorer')
    const work = { commands: 0, jobs: 0, subagents: 1 }
    expect(test.app.liveWork()).toEqual(work)
    test.terminal.type(KEY.ctrlD)
    expect(test.quits.map(bound => bound.agent.session.id)).toEqual(['session-tui-test'])
    expect(test.requests).toEqual([{ work, cause: 'user' }])
    expect(test.app.liveWork()).toEqual(work)
  })

  it('counts only the root session\'s own work once the agent registry left the composition', async () => {
    const test = await bench({ before: composeShellCalls })
    const child = await test.createChild({ owner: test.agent })
    child.setStatus('running')
    test.ctx.jobs.start({ kind: 'bash', label: 'serve', run: unending })
    expect(test.app.liveWork()).toEqual({ commands: 0, jobs: 1, subagents: 1 })
    // The host keeps reading the census while the composition tears down.
    await test.agentRegistry.dispose()
    expect(test.app.liveWork()).toEqual({ commands: 0, jobs: 1, subagents: 0 })
  })

  it('quits once for a hangup, handing the host the census and the cause', async () => {
    const test = await bench()
    test.app.hangup()
    expect(test.quits).toHaveLength(1)
    expect(test.requests).toEqual([{ work: NO_WORK, cause: 'hangup' }])
    expect(test.terminal.stopped).toBe(true)
    test.app.hangup()
    test.app.stop()
    expect(test.requests).toHaveLength(1)
  })

  it('ignores a timer period that was already due when the terminal was disposed', async () => {
    const test = await bench({ toastMs: 2000 })
    test.session.append('turn/start', { turn: 1 })
    test.setStatus('running')
    test.terminal.type(KEY.ctrlC)
    await test.settle()
    // The live refresh, the working spinner, and the fading notice each hold a timer.
    expect(new Set(test.tickDelaysMs()).size).toBe(3)
    const due = test.armedTicks()
    await test.app.dispose()
    const drawn = test.terminal.output
    for (const tick of due) tick()
    await test.settle()
    expect(test.terminal.output).toBe(drawn)
    expect(test.tickDelaysMs()).toEqual([])
  })

  it('has no view release failure to report before teardown', async () => {
    const test = await bench()
    await expect(test.app.disposeViews()).resolves.toEqual([])
  })

  it.each([new Error('handle gone'), 'handle gone'])('rejects with an Error, once, when a session release throws %s', async (thrown) => {
    const test = await bench()
    const target: BoundSession = { agent: test.agent, history: [], dispose: () => { throw thrown } }
    const released = test.app.disposeSession(target)
    expect(test.app.disposeSession(target)).toBe(released)
    await expect(released).rejects.toBeInstanceOf(Error)
    await expect(released).rejects.toMatchObject({ message: 'handle gone' })
  })

  it('logs a view that fails to release while the terminal is disposed', async () => {
    const options: Parameters<typeof bench>[0] & object = { subagents: () => Promise.resolve([FINISHED_CHILD] as never) }
    const test = await bench(options)
    typeLine(test.terminal, '/subagents')
    await test.settle()
    test.terminal.type(KEY.enter)
    await test.settle()
    options.disposeFailure = 'still busy'
    const warn = vi.spyOn(test.ctx.logger, 'warn')
    await test.app.dispose()
    expect(warn).toHaveBeenCalledWith('tui-app: releasing a subagent view failed: still busy')
  })

  it('finishes a hangup quit on a terminal that already went away, with the reader open', async () => {
    const test = await bench()
    test.appendPrompt('read the spec')
    test.appendAssistant([{ type: 'text', text: 'the reply' }])
    await test.settle()
    test.terminal.type(KEY.ctrlG)
    await test.settle()
    expect(test.terminal.text()).toContain(' ● READER ')
    const attempted: string[] = []
    test.terminal.write = (data) => {
      attempted.push(data)
      throw new Error('write EIO')
    }
    test.app.hangup()
    // Leaving the reader failed first, and the caret write and the host still followed.
    expect(attempted).toContain(SET_TERMINAL_DEFAULT_CURSOR)
    expect(test.requests).toEqual([{ work: NO_WORK, cause: 'hangup' }])

    // pi-tui's teardown restores raw mode last, which a hung-up terminal also refuses.
    const raw = await bench()
    let stops = 0
    raw.terminal.stop = () => {
      stops += 1
      throw new Error('setRawMode EIO')
    }
    raw.app.hangup()
    expect(stops).toBe(1)
    expect(raw.requests).toEqual([{ work: NO_WORK, cause: 'hangup' }])
  })

  it('drops the failed-release report of a view a hangup released, which the gone terminal cannot take', async () => {
    const options: Parameters<typeof bench>[0] & object = { subagents: () => Promise.resolve([FINISHED_CHILD] as never) }
    const test = await bench(options)
    typeLine(test.terminal, '/subagents')
    await test.settle()
    test.terminal.type(KEY.enter)
    await test.settle()
    options.disposeFailure = 'still busy'
    const attempted: string[] = []
    test.terminal.write = (data) => {
      attempted.push(data)
      throw new Error('write EIO')
    }
    test.app.hangup()
    await test.settle()
    expect(test.opened.find(entry => entry.bound.agent.session.id === 'session-done')?.disposed).toBe(1)
    expect(attempted).toContain('releasing a subagent view failed: still busy\n')
    expect(test.quits.map(bound => bound.agent.session.id)).toEqual(['session-tui-test'])
  })
})
