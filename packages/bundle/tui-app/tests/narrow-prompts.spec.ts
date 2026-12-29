/** Prompts and pickers on terminals narrower than their own lines: they wrap and the app keeps running. */

import { stripVTControlCharacters } from 'node:util'
import { visibleWidth, type Component } from '@earendil-works/pi-tui'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { describe, expect, it, onTestFinished } from 'vitest'
import { ApprovalPrompt, ModalSlot, PickPrompt, QuestionPrompt } from '../src/prompts.ts'
import { createPalette } from '../src/style.ts'
import { KEY, bench, type Bench } from './bench.ts'
import { provideTeam } from './team-bench.ts'

const palette = createPalette(true)

/** A component that draws `lines` whatever width it is given. */
function fixed(lines: string[]): Component {
  return { render: () => lines, invalidate: () => {} }
}

/** The lines of `component` drawn through the slot every prompt mounts in. */
function slotted(component: Component, width: number): string[] {
  const slot = new ModalSlot()
  slot.addChild(component)
  return slot.render(width)
}

describe('the modal slot', () => {
  it('wraps a line wider than the terminal and keeps every word', () => {
    const hint = 'Enter saves · Ctrl+E customizes · Esc cancels'
    const lines = slotted(fixed([palette.dim(hint)]), 20)
    expect(lines.every(line => visibleWidth(line) <= 20)).toBe(true)
    expect(stripVTControlCharacters(lines.join(' '))).toBe(hint)
  })

  it('wraps wide characters by the columns they take', () => {
    const question = '重试次数应该如何设置才能避免请求过多'
    const lines = slotted(fixed([question]), 10)
    expect(lines.join('')).toBe(question)
    expect(lines.every(line => visibleWidth(line) <= 10)).toBe(true)
  })

  it('leaves a line that fits exactly as it was drawn', () => {
    const drawn = [palette.accent('? Theme'), '', '  fits']
    expect(slotted(fixed(drawn), 7)).toEqual(drawn)
  })

  it('wraps a picker filter that grew past the terminal', () => {
    const picker = new PickPrompt(palette, 'Model', [{ value: 'a', label: 'alpha' }])
    const query = 'z'.repeat(70)
    for (const key of query) picker.handleInput(key)
    const lines = slotted(picker, 50)
    expect(lines.every(line => visibleWidth(line) <= 50)).toBe(true)
    const text = stripVTControlCharacters(lines.join(''))
    expect(text).toContain('filter:')
    expect(text).toContain(`${query} · 0/1`)
    expect(text).toContain('no row matches')
    expect(text).toContain(`"${query}"`)
  })

  it.each([
    ['approval', new ApprovalPrompt(palette, 'bash', 'writes outside the workspace: rm -rf ../dist', ['$ rm -rf ../dist'])],
    ['question', new QuestionPrompt(palette, {
      id: 'q',
      question: 'How should retries wait between attempts?',
      multiSelect: true,
      options: [{ label: 'Exponential', description: '200 ms, 400 ms, 800 ms' }],
    })],
  ])('draws the %s prompt within 24 columns', (_name, prompt) => {
    const lines = slotted(prompt, 24)
    expect(lines.every(line => visibleWidth(line) <= 24)).toBe(true)
  })
})

/** A terminal that starts wide enough to prepare a draft or open a prompt. */
async function open(): Promise<Bench> {
  const test = await bench({ color: true, clickableKeys: true })
  onTestFinished(() => test.app.dispose())
  return test
}

/** The new frame only, excluding text written before the resize. */
async function resize(test: Bench, columns: number): Promise<string> {
  test.terminal.output = ''
  test.terminal.resize(columns, 24)
  await test.settle()
  return test.terminal.text().trim()
}

describe('the app on a narrow terminal', () => {
  it.each([
    ['the theme picker', 40, ['/theme', KEY.enter], 'Theme'],
    ['the theme color list', 40, ['/theme', KEY.enter, '\u0005'], 'Theme colors'],
  ])('keeps running with %s open at %i columns', async (_name, columns, keys, drawn) => {
    const test = await open()
    await resize(test, columns)
    for (const key of keys) {
      test.terminal.type(key)
      await test.settle()
    }
    expect(test.terminal.text()).toContain(drawn)
  })

  it('preserves a wide draft and transcript while ignoring typing, submission and the wheel', async () => {
    const test = await open()
    test.appendPrompt('上次请求')
    test.terminal.type('重试 स्त्री')
    await test.settle()
    for (const width of [1, 2, 3, 5, 7]) {
      expect(await resize(test, width)).toBe('↔')
      for (const key of ['x', KEY.up, KEY.down, KEY.enter, '\u001b[<64;1;1M']) test.terminal.type(key)
    }
    expect(test.calls.followups).toHaveLength(0)
    expect(test.terminal.written).not.toContain('\u001b[?1049h')
    expect(await resize(test, 8)).toContain('重试')
    const restored = await resize(test, 80)
    expect(restored).toContain('上次请求')
    expect(restored).toContain('重试 स्त्री')
    expect(restored).not.toContain('स्त्रीx')
  })

  it('restores autocomplete after a resize', async () => {
    const test = await open()
    test.terminal.type('/')
    await test.settle()
    expect(await resize(test, 3)).toBe('↔')
    expect(await resize(test, 80)).toContain('/model')
  })

  it('keeps a hidden approval pending until Ctrl+C cancels it', async () => {
    const test = await open()
    const answer = test.ctx.waterfall('approval/request',
      { agent: test.agent, toolName: 'bash', reason: 'writes outside the workspace' },
      () => Promise.resolve<ApprovalOutcome>('unavailable'))
    await test.settle()
    expect(await resize(test, 1)).toBe('↔')
    test.terminal.click({ row: 0, column: 0 })
    expect(test.terminal.output).not.toContain('\u001b[6n')
    test.terminal.type(KEY.enter)
    test.terminal.type(KEY.ctrlC)
    await expect(answer).resolves.toBe('cancelled')
  })

  it('restores the same highlighted theme after a resize', async () => {
    const test = await open()
    test.terminal.type('/theme')
    test.terminal.type(KEY.enter)
    await test.settle()
    test.terminal.type(KEY.down)
    const before = await resize(test, 80)
    expect(before).toContain('Theme')
    expect(await resize(test, 2)).toBe('↔')
    test.terminal.type(KEY.down)
    test.terminal.type(KEY.enter)
    expect(await resize(test, 80)).toBe(before)
  })

  it('restores the reader without acting on hidden keys', async () => {
    const test = await open()
    test.appendPrompt('read the spec')
    test.appendAssistant([{ type: 'text', text: 'the reply' }])
    test.terminal.type(KEY.ctrlG)
    await test.settle()
    expect(await resize(test, 1)).toBe('↔')
    test.terminal.type(KEY.escape)
    expect(await resize(test, 100)).toContain('READER')
  })

  it('allows Ctrl+C to quit without drawing a toast over the resize marker', async () => {
    const test = await open()
    await test.settle()
    expect(await resize(test, 3)).toBe('↔')
    test.terminal.output = ''
    test.terminal.type(KEY.ctrlC)
    await test.settle()
    expect(test.terminal.text().trim()).toBe('')
    test.terminal.type(KEY.ctrlC)
    expect(test.quits).toHaveLength(1)
  })

  it.each(['/team-play', '/todos'])('restores %s on the alternate screen after a resize', async (command) => {
    const test = await bench({ before(ctx) {
      provideTeam(ctx, () => [], () => [{
        id: 'task-1', revision: 1, subject: 'review the lockfile', description: '', status: 'pending',
        blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [],
      }])
    } })
    onTestFinished(() => test.app.dispose())
    test.terminal.type(command)
    test.terminal.type(KEY.enter)
    await test.settle()
    expect(await resize(test, 2)).toBe('↔')
    expect(await resize(test, 100)).toContain('review the lockfile')
  })
})
