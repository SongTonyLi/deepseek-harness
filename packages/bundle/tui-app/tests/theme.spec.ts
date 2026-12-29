/** Themes: the presets, the color each role resolves to, its SGR encoding, and the stored selection. */

import { describe, expect, it } from 'vitest'
import { createPalette } from '../src/style.ts'
import { DEFAULT_THEME, isHexColor, resolveTheme, THEME_PRESETS, THEME_ROLES, themeColor, ThemeSelectionSchema, type ThemeSelection } from '../src/theme.ts'

/** Roles drawn as a background tint. */
const BACKGROUND_ROLES = new Set(['band', 'injectedBand', 'addedBand', 'removedBand'])

describe('the default theme', () => {
  it('draws the codes the preset names on a 256-color terminal', () => {
    const palette = createPalette(true, false, 'ansi256')
    expect(palette.accent('x')).toBe('\u001b[38;5;111mx\u001b[39m')
    expect(palette.heading('x')).toBe('\u001b[38;5;215mx\u001b[39m')
    expect(palette.link('x')).toBe('\u001b[38;5;141mx\u001b[39m')
    expect(palette.tool('x')).toBe('\u001b[38;5;117mx\u001b[39m')
    expect(palette.subject('x')).toBe('\u001b[38;5;80mx\u001b[39m')
    expect(palette.model('x')).toBe('\u001b[38;5;140mx\u001b[39m')
    expect(palette.hue.blue('x')).toBe('\u001b[38;5;111mx\u001b[39m')
  })

  it('keeps the preset colors exact on a truecolor terminal and prompt bands indexed', () => {
    const palette = createPalette(true, false, 'truecolor')
    expect(palette.accent('x')).toBe('\u001b[38;2;122;162;247mx\u001b[39m')
    expect(palette.band('x')).toBe('\u001b[48;5;236mx\u001b[49m')
    expect(palette.injectedBand('x')).toBe('\u001b[48;5;234mx\u001b[49m')
    expect(palette.addedBand('x')).toBe('\u001b[48;2;32;48;59mx\u001b[49m')
    expect(palette.removedBand('x')).toBe('\u001b[48;2;55;34;44mx\u001b[49m')
    const ansi = createPalette(true, false, 'ansi256')
    expect(ansi.addedBand('x')).toBe('\u001b[48;5;22mx\u001b[49m')
    expect(ansi.removedBand('x')).toBe('\u001b[48;5;52mx\u001b[49m')
  })
})

describe('a recolored palette', () => {
  it('recolors a role in place, so a role captured earlier draws the new color', () => {
    const palette = createPalette(true, false, 'truecolor')
    const accent = palette.accent
    expect(accent('x')).toBe('\u001b[38;2;122;162;247mx\u001b[39m')
    palette.setTheme({ preset: 'tokyo-night', colors: { accent: '#ff0000' } })
    expect(accent('x')).toBe('\u001b[38;2;255;0;0mx\u001b[39m')
    expect(palette.theme()).toEqual({ preset: 'tokyo-night', colors: { accent: '#ff0000' } })
  })

  it('leaves every role without an override at its preset color', () => {
    const palette = createPalette(true, false, 'ansi256')
    palette.setTheme({ preset: 'tokyo-night', colors: { accent: '#ff0000' } })
    // The 256-color table's bright red, which is what `38;5;9` names.
    expect(palette.accent('x')).toBe('\u001b[38;5;9mx\u001b[39m')
    expect(palette.heading('x')).toBe('\u001b[38;5;215mx\u001b[39m')
    expect(palette.band('x')).toBe('\u001b[48;5;236mx\u001b[49m')
  })

  it('takes the category hues from the preset, not from a role override', () => {
    const palette = createPalette(true, false, 'truecolor')
    palette.setTheme({ preset: 'catppuccin-mocha', colors: { accent: '#ff0000' } })
    expect(palette.hue.blue('x')).toBe('\u001b[38;2;137;180;250mx\u001b[39m')
    expect(palette.accent('x')).toBe('\u001b[38;2;255;0;0mx\u001b[39m')
  })

  it('draws a swatch of any color, and neither it nor a role styles text when color is off', () => {
    const on = createPalette(true, false, 'truecolor')
    expect(on.swatch('#ff0000')).toBe('\u001b[38;2;255;0;0m██\u001b[39m')
    const off = createPalette(false, false, 'truecolor', { preset: 'gruvbox-dark', colors: { accent: '#ff0000' } })
    expect(off.accent('x')).toBe('x')
    expect(off.band('x')).toBe('x')
    expect(off.swatch('#ff0000')).toBe('██')
    expect(off.roleSwatch('band')).toBe('██')
  })
})

describe('theme colors', () => {
  it('reports the preset color until a role is overridden', () => {
    expect(themeColor(DEFAULT_THEME, 'accent')).toBe('#7aa2f7')
    expect(themeColor({ preset: 'gruvbox-dark', colors: {} }, 'model')).toBe('#b16286')
    expect(themeColor({ preset: 'gruvbox-dark', colors: { model: '#ABCDEF' } }, 'model')).toBe('#abcdef')
  })

  it('encodes every role on the layer it draws in, for every preset', () => {
    for (const { id } of THEME_PRESETS) {
      for (const depth of ['truecolor', 'ansi256'] as const) {
        const { roles } = resolveTheme({ preset: id, colors: {} }, depth)
        for (const { role } of THEME_ROLES) {
          expect(roles[role]).toMatch(BACKGROUND_ROLES.has(role) ? /^48;[25];/u : /^38;[25];/u)
        }
      }
    }
  })

  it.each(['nord', 'dracula', 'everforest-dark'] as const)('keeps green and red diff fills on a 256-color terminal in %s', (preset) => {
    const { roles } = resolveTheme({ preset, colors: {} }, 'ansi256')
    expect(roles.addedBand).toBe('48;5;22')
    expect(roles.removedBand).toBe('48;5;52')
  })

  it('resolves the hues a preset names', () => {
    const { hues } = resolveTheme({ preset: 'tokyo-night', colors: {} }, 'truecolor')
    expect(hues.orange).toBe('38;2;255;158;100')
    expect(hues.green).toBe('38;2;158;206;106')
    const indexed = resolveTheme({ preset: 'gruvbox-dark', colors: { addedSign: '#ff0000' } }, 'ansi256')
    expect(indexed.roles.addedSign).toBe('38;5;9')
  })
})

/**
 * Validate raw stored data, as the settings service does at its boundary: a
 * hand-edited or older file may hold anything, so these calls are not typed.
 * @param input - the stored value.
 * @returns the validated selection.
 */
function parse(input: unknown): ThemeSelection {
  return (ThemeSelectionSchema as (input: unknown) => ThemeSelection)(input)
}

describe('the stored theme selection', () => {
  it('parses a selection and defaults what it leaves out', () => {
    expect(parse(undefined)).toEqual({ preset: 'tokyo-night', colors: {} })
    expect(parse({ preset: 'gruvbox-dark' })).toEqual({ preset: 'gruvbox-dark', colors: {} })
  })

  it.each(['nord', 'dracula', 'everforest-dark', 'catppuccin-latte', 'gruvbox-light'])(
    'loads a saved %s preset with a role override', (preset) => {
      const stored = { preset, colors: { accent: '#AABBCC' } }
      expect(parse(stored)).toEqual(stored)
    },
  )

  it('keeps an override either case', () => {
    expect(parse({ preset: 'tokyo-night', colors: { accent: '#AABBCC' } }).colors.accent).toBe('#AABBCC')
  })

  it('rejects an unknown preset, a malformed color, and an unknown role', () => {
    expect(() => parse({ preset: 'nope' })).toThrow()
    expect(() => parse({ preset: 'tokyo-night', colors: { accent: 'red' } })).toThrow()
    expect(() => parse({ preset: 'tokyo-night', colors: { noise: '#ffffff' } })).toThrow()
  })
})

describe('hex colors', () => {
  it('accepts six digits and nothing else', () => {
    expect(isHexColor('#7aa2f7')).toBe(true)
    expect(isHexColor('#7AA2F7')).toBe(true)
    expect(isHexColor('#7aa2f')).toBe(false)
    expect(isHexColor('7aa2f7')).toBe(false)
    expect(isHexColor('#7aa2f7z')).toBe(false)
    expect(isHexColor('#gggggg')).toBe(false)
  })
})
