/** `/theme` on the assembled terminal: preview before saving, cancellation, saving, and the scrollback it must not cost. */

import { describe, expect, it } from 'vitest'
import { KEY, bench } from './bench.ts'

/** The accent of each preset at truecolor depth, which is what a repainted screen writes. */
const ACCENT = {
  tokyoNight: '\u001b[38;2;122;162;247m',
  tokyoNightDay: '\u001b[38;2;46;125;233m',
  catppuccinMocha: '\u001b[38;2;137;180;250m',
  gruvboxDark: '\u001b[38;2;131;165;152m',
  nord: '\u001b[38;2;145;178;209m',
  gruvboxLight: '\u001b[38;2;7;102;120m',
} as const

/** Type one command line and press Enter. */
function typeLine(terminal: { type(data: string): void }, text: string): void {
  for (const char of text) terminal.type(char)
  terminal.type(KEY.enter)
}

/** The presets in the order `/theme` lists them. */
const PRESET_IDS = [
  'tokyo-night', 'tokyo-night-day', 'catppuccin-mocha', 'gruvbox-dark',
  'nord', 'dracula', 'everforest-dark', 'catppuccin-latte', 'gruvbox-light',
] as const

describe('/theme on the terminal', () => {
  it('previews a highlighted preset on the screen and restores it on Escape', async () => {
    const test = await bench({ color: true, depth: 'truecolor' })
    try {
      await test.settle()
      expect(test.terminal.written).toContain(ACCENT.tokyoNight)
      test.terminal.output = ''
      typeLine(test.terminal, '/theme')
      await test.settle()
      expect(test.terminal.text()).toContain('Tokyo Night ✓')
      expect(test.terminal.text()).toContain('Nord')
      for (let n = 0; n < 4; n += 1) test.terminal.type(KEY.down)
      await test.settle()
      expect(test.terminal.output).toContain(ACCENT.nord)
      expect(test.themeSaves).toEqual([])
      test.terminal.output = ''
      test.terminal.type(KEY.escape)
      await test.settle()
      // The screen is back on the theme it opened with, and nothing was saved.
      expect(test.terminal.output).toContain(ACCENT.tokyoNight)
      expect(test.terminal.output).not.toContain(ACCENT.nord)
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })

  it('saves the highlighted preset with Enter and says which one is in force', async () => {
    const test = await bench({ color: true, depth: 'truecolor' })
    try {
      typeLine(test.terminal, '/theme')
      await test.settle()
      test.terminal.type(KEY.up) // wrap to Customize colors…
      test.terminal.type(KEY.up) // last preset
      await test.settle()
      test.terminal.type(KEY.enter)
      await test.settle()
      expect(test.themeSaves).toEqual([{ preset: 'gruvbox-light', colors: {} }])
      expect(test.terminal.text()).toContain('theme: Gruvbox Light')
      expect(test.terminal.output).toContain(ACCENT.gruvboxLight)
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })

  it('selects a preset named on the command line and refuses an unknown one', async () => {
    const test = await bench({ color: true, depth: 'truecolor' })
    try {
      typeLine(test.terminal, '/theme nord')
      await test.settle()
      expect(test.themeSaves).toEqual([{ preset: 'nord', colors: {} }])
      expect(test.terminal.output).toContain(ACCENT.nord)
      typeLine(test.terminal, '/theme nope')
      await test.settle()
      expect(test.terminal.text().replace(/\s+/gu, ' ')).toContain(`unknown theme "nope" (available: ${PRESET_IDS.join(', ')})`)
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })

  it('edits the highlighted preset without previewing other presets on the way to Customize colors', async () => {
    const test = await bench({ color: true, depth: 'truecolor' })
    try {
      typeLine(test.terminal, '/theme')
      await test.settle()
      for (let n = 0; n < 4; n += 1) test.terminal.type(KEY.down)
      test.terminal.type('\u0005') // Ctrl+E
      await test.settle()
      expect(test.terminal.text()).toContain('Save these colors')
      test.terminal.type(KEY.enter) // Accent, the row the list opens on
      await test.settle()
      for (const char of '#ff0000') test.terminal.type(char)
      await test.settle()
      expect(test.terminal.output).toContain('\u001b[38;2;255;0;0m')
      test.terminal.type(KEY.enter)
      await test.settle()
      expect(test.terminal.text()).toContain('#ff0000 · custom')
      test.terminal.type(KEY.up)
      test.terminal.type(KEY.enter)
      await test.settle()
      expect(test.themeSaves).toEqual([{ preset: 'nord', colors: { accent: '#ff0000' } }])
      expect(test.terminal.text()).toContain('theme: Nord with 1 custom color')
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })

  it('keeps the selected preset and role visible in a 12-row terminal', async () => {
    const test = await bench({ color: true, depth: 'truecolor' })
    try {
      test.terminal.resize(88, 12)
      await test.settle()
      test.terminal.output = ''
      typeLine(test.terminal, '/theme')
      await test.settle()
      expect(test.terminal.text().split('\n').slice(-12).join('\n')).toContain('→ Tokyo Night ✓')

      test.terminal.output = ''
      test.terminal.type(KEY.up)
      test.terminal.type(KEY.enter)
      await test.settle()
      const visible = test.terminal.text().split('\n').slice(-12).join('\n')
      expect(visible).toContain('Save these colors')
      expect(visible).toContain('→ Accent: focus, prompt glyph, selection')
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })

  it('keeps the theme for the run when saving it fails', async () => {
    const test = await bench({
      color: true,
      depth: 'truecolor',
      saveTheme: () => Promise.reject(new Error('settings are read-only')),
    })
    try {
      typeLine(test.terminal, '/theme tokyo-night-day')
      await test.settle()
      expect(test.terminal.output).toContain(ACCENT.tokyoNightDay)
      expect(test.terminal.text()).toContain('theme: Tokyo Night Day for this run; saving it failed: settings are read-only')
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })

  it('keeps the lines above the visible screen in the colors the terminal holds', async () => {
    const test = await bench({ color: true, depth: 'truecolor' })
    try {
      // A short terminal: the conversation outgrows the window, so most of it
      // lies above the only lines the renderer can rewrite.
      test.terminal.resize(80, 12)
      await test.settle()
      for (let n = 0; n < 30; n += 1) typeLine(test.terminal, `/theme missing-${String(n)}`)
      await test.settle()
      const before = test.terminal.written.length
      for (const preset of PRESET_IDS) {
        typeLine(test.terminal, `/theme ${preset}`)
        await test.settle()
      }
      const recolored = test.terminal.written.slice(before)
      // Repainting a line above the window would take the scrollback with it.
      expect(recolored).not.toContain('\u001b[3J')
      expect(recolored).not.toContain('\u001b[2J')
      // The window itself did recolor.
      expect(recolored).toContain(ACCENT.gruvboxDark)
    } finally {
      test.app.stop()
      await test.ctx.fiber.dispose()
    }
  })
})
