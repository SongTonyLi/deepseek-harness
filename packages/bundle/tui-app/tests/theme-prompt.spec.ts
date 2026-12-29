/** The `/theme` picker: preset preview, color entry, cancellation, and the selection it settles with. */

import { visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it } from 'vitest'
import { createPalette, type PaletteDepth } from '../src/style.ts'
import { DEFAULT_THEME, THEME_PRESETS, type ThemeSelection } from '../src/theme.ts'
import { ThemePrompt } from '../src/theme-prompt.ts'

const KEY = {
  up: '\u001b[A',
  down: '\u001b[B',
  enter: '\r',
  escape: '\u001b',
  backspace: '\u007f',
} as const


interface Opened {
  prompt: ThemePrompt
  /** The theme the picker opened with. */
  readonly initial: ThemeSelection
  /** Every selection the prompt asked the screen to show, in order. */
  readonly seen: ThemeSelection[]
  /** The picker's lines, without the styling. */
  screen(): string
}

function open(initial: ThemeSelection = DEFAULT_THEME, depth: PaletteDepth = 'truecolor'): Opened {
  const seen: ThemeSelection[] = []
  const palette = createPalette(true, false, depth, initial)
  const prompt = new ThemePrompt(palette, initial, (selection) => {
    seen.push(selection)
    palette.setTheme(selection)
  }, () => 40)
  return { prompt, initial, seen, screen: () => prompt.render(80).join('\n') }
}

/**
 * Press one key `times` over.
 * @param opened - the picker under test.
 * @param key - the key to press.
 * @param times - how many presses.
 */
function press(opened: Opened, key: string, times = 1): void {
  for (let index = 0; index < times; index += 1) opened.prompt.handleInput(key)
}

/**
 * Reach `Customize colors…`, the row after every preset. Wrapping up from the
 * first row keeps the theme in force; walking down over the presets previews
 * each one, so the sheet it opens holds the last preset the screen showed.
 * @param opened - the picker under test.
 */
function customize(opened: Opened): void {
  const from = THEME_PRESETS.findIndex(preset => preset.id === opened.initial.preset)
  if (from === 0) press(opened, KEY.up)
  else press(opened, KEY.down, THEME_PRESETS.length - from)
  press(opened, KEY.enter)
}

/** Open the role list, then the hex field of one role. */
function editRole(opened: Opened, role: number): void {
  customize(opened)
  press(opened, KEY.down, role - 1)
  press(opened, KEY.enter)
}

describe('the theme picker', () => {
  it('opens on the preset in force', () => {
    const opened = open()
    expect(opened.screen()).toContain('Tokyo Night ✓')
    expect(opened.screen()).toContain('Customize colors…')
    expect(opened.seen).toEqual([])
  })

  it('previews the highlighted preset on the screen without saving it', () => {
    const opened = open()
    press(opened, KEY.down)
    expect(opened.seen.at(-1)).toEqual({ preset: 'tokyo-night-day', colors: {} })
    press(opened, KEY.down)
    expect(opened.seen.at(-1)).toEqual({ preset: 'catppuccin-mocha', colors: {} })
  })

  it('keeps the overrides of the preset it opened on when the highlight returns to it', () => {
    const opened = open({ preset: 'tokyo-night', colors: { accent: '#ff0000' } })
    press(opened, KEY.down)
    press(opened, KEY.up)
    expect(opened.seen.at(-1)).toEqual({ preset: 'tokyo-night', colors: { accent: '#ff0000' } })
  })

  it('settles with the highlighted preset on Enter', async () => {
    const opened = open()
    press(opened, KEY.down)
    press(opened, KEY.enter)
    opened.prompt.withdraw()
    await expect(opened.prompt.settled).resolves.toEqual({ preset: 'tokyo-night-day', colors: {} })
  })

  it('settles with nothing on Escape', async () => {
    const opened = open()
    press(opened, KEY.escape)
    await expect(opened.prompt.settled).resolves.toBeUndefined()
  })

  it('lists every role behind Customize colors', () => {
    const opened = open()
    customize(opened)
    expect(opened.screen()).toContain('Save these colors')
    expect(opened.screen()).toContain('Accent: focus, prompt glyph, selection')
    // The color in force, with a swatch of it.
    expect(opened.screen()).toContain('\u001b[38;2;122;162;247m██\u001b[39m #7aa2f7')
    // Every role is reachable, the background tints included.
    press(opened, KEY.down, 14)
    expect(opened.screen()).toContain('Diff removed background')
  })

  it('shows the displayed ANSI color for a role with an indexed fallback', () => {
    const opened = open({ preset: 'gruvbox-light', colors: {} }, 'ansi256')
    customize(opened)
    press(opened, KEY.down, 14)
    expect(opened.screen()).toContain('\u001b[38;5;224m██\u001b[39m #f3d8bc')
  })

  it('previews a typed color as soon as it is complete and keeps it on Enter', async () => {
    const opened = open()
    editRole(opened, 1)
    expect(opened.screen()).toContain('#7aa2f7 (current)')
    for (const char of '#ff0000') press(opened, char)
    expect(opened.seen.at(-1)).toEqual({ preset: 'tokyo-night', colors: { accent: '#ff0000' } })
    press(opened, KEY.enter)
    expect(opened.screen()).toContain('#ff0000 · custom')
    press(opened, KEY.up)
    press(opened, KEY.enter)
    await expect(opened.prompt.settled).resolves.toEqual({ preset: 'tokyo-night', colors: { accent: '#ff0000' } })
  })

  it('accepts the six digits without the hash', () => {
    const opened = open()
    editRole(opened, 1)
    for (const char of '00ff00') press(opened, char)
    expect(opened.seen.at(-1)).toEqual({ preset: 'tokyo-night', colors: { accent: '#00ff00' } })
  })

  it('holds the preview until the typed color is complete', () => {
    const opened = open()
    editRole(opened, 1)
    for (const char of '#ff00') press(opened, char)
    expect(opened.seen).toEqual([])
  })

  it('restores the previous color when editing a preview and keeps it on empty Enter', () => {
    const opened = open()
    editRole(opened, 1)
    for (const char of '#112233') press(opened, char)
    press(opened, '4')
    press(opened, KEY.down)
    expect(opened.seen).toEqual([{ preset: 'tokyo-night', colors: { accent: '#112233' } }])
    press(opened, KEY.backspace)
    expect(opened.seen.at(-1)).toEqual(DEFAULT_THEME)
    press(opened, '\u0015')
    press(opened, KEY.enter)
    expect(opened.screen()).toContain('Save these colors')
    press(opened, KEY.backspace)
    press(opened, KEY.up)
    press(opened, KEY.backspace)
    expect(opened.seen).toHaveLength(2)
  })

  it('reports a malformed color and stays in the field', () => {
    const opened = open()
    editRole(opened, 1)
    for (const char of 'zz') press(opened, char)
    press(opened, KEY.enter)
    expect(opened.screen()).toContain('enter a color as #rrggbb')
    expect(opened.screen()).toContain('Color for Accent')
  })

  it('discards the color typed so far on Escape', () => {
    const opened = open()
    editRole(opened, 1)
    for (const char of '#ff0000') press(opened, char)
    press(opened, KEY.escape)
    expect(opened.seen.at(-1)).toEqual(DEFAULT_THEME)
    expect(opened.screen()).toContain('Save these colors')
  })

  it('drops one role override with Backspace, leaving the others', () => {
    const opened = open({ preset: 'tokyo-night', colors: { accent: '#ff0000', heading: '#00ff00' } })
    customize(opened)
    press(opened, KEY.backspace)
    expect(opened.seen.at(-1)).toEqual({ preset: 'tokyo-night', colors: { heading: '#00ff00' } })
    expect(opened.screen()).not.toContain('#ff0000')
    expect(opened.screen()).toContain('#7aa2f7')
  })

  it('settles with the edited colors from Save these colors', async () => {
    const selection: ThemeSelection = { preset: 'gruvbox-light', colors: { link: '#123456' } }
    const opened = open(selection)
    customize(opened)
    press(opened, KEY.up)
    press(opened, KEY.enter)
    await expect(opened.prompt.settled).resolves.toEqual(selection)
  })

  it('returns to the presets from the role list and withdraws with the prompt', async () => {
    const opened = open()
    customize(opened)
    press(opened, KEY.escape)
    expect(opened.screen()).toContain('Customize colors…')
    opened.prompt.withdraw()
    await expect(opened.prompt.settled).resolves.toBeUndefined()
  })

  it('keeps the highlighted role when the role list is resized', () => {
    let rows = 40
    const palette = createPalette(true, false, 'truecolor', DEFAULT_THEME)
    const prompt = new ThemePrompt(palette, DEFAULT_THEME, (selection) => { palette.setTheme(selection) }, () => rows)
    const highlighted = (): string | undefined => prompt.render(80).find(line => line.includes('❯'))
    // Up from the first preset reaches `Customize colors…`; then move to the third role.
    for (const key of [KEY.up, KEY.enter, KEY.down, KEY.down]) prompt.handleInput(key)
    const before = highlighted()
    expect(before).toBeDefined()
    expect(before).toContain('██')
    const tall = prompt.render(80).length

    rows = 10
    expect(prompt.render(80).length).toBeLessThan(tall)
    expect(highlighted()).toBe(before)
  })

  it('counts the rows its key line wraps to, so a narrow short terminal keeps the whole list', () => {
    const palette = createPalette(true, false, 'truecolor', DEFAULT_THEME)
    const prompt = new ThemePrompt(palette, DEFAULT_THEME, () => {}, () => 9)
    const lines = prompt.render(40)
    expect(lines.length).toBeLessThanOrEqual(9)
    expect(lines.every(line => visibleWidth(line) <= 40)).toBe(true)
    expect(lines.join(' ')).toContain('cancels')
  })
})
