/** Specs for the grouped `/help` command list and the single-command page. */

import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it } from 'vitest'
import type { CompletableCommand } from '../src/completion.ts'
import { formatHelpCommand, formatHelpCommands, HelpBlock } from '../src/help.ts'
import { createPalette } from '../src/style.ts'

const palette = createPalette(false)

const LONG = 'Browse bundles and plugins with what each does, and turn them on or off (Space toggles, Tab switches list)'

const COMMANDS: readonly CompletableCommand[] = [
  { name: 'theme', description: 'Pick the color theme' },
  { name: 'echo', description: 'echo the\ninput' },
  { name: 'retry', description: 'Continue a failed turn' },
  { name: 'plugins', description: LONG },
  { name: 'btw', description: 'Open a temporary side agent', hint: '<question>' },
]

/**
 * @param lines - drawn rows.
 * @returns the rows as read on screen, without styling or trailing padding.
 */
function plain(lines: readonly string[]): string[] {
  return lines.map(line => stripTerminalSequences(line).trimEnd())
}

describe('formatHelpCommands', () => {
  it('lists the groups in a fixed order, skips empty ones, and puts unlisted commands under Other', () => {
    expect(plain(formatHelpCommands(COMMANDS, 100, palette))).toEqual([
      'Conversation',
      '  /retry    Continue a failed turn',
      '  /btw      Open a temporary side agent',
      '',
      'Setup and files',
      '  /theme    Pick the color theme',
      `  /plugins  ${LONG.slice(0, 87)}…`,
      '',
      'Other',
      '  /echo     echo the input',
    ])
  })

  it('keeps every command on one line no wider than the terminal', () => {
    const withLongName = [...COMMANDS, { name: 'a-plugin-command-with-a-very-long-name', description: 'Does one thing' }]
    for (const width of [40, 60, 80, 100]) {
      const lines = plain(formatHelpCommands(withLongName, width, palette))
      expect(lines, String(width)).toHaveLength(11)
      for (const line of lines) expect(visibleWidth(line), line).toBeLessThanOrEqual(width)
      expect(lines.find(line => line.startsWith('  /retry')), String(width)).toContain('Continue')
    }
  })
})

describe('formatHelpCommand', () => {
  it('prints one command in full: its name, input hint, and whole description', () => {
    const [, , , plugins, btw] = COMMANDS
    expect(plain(formatHelpCommand(btw!, palette))).toEqual(['/btw <question>', 'Open a temporary side agent'])
    expect(plain(formatHelpCommand(plugins!, palette))).toEqual(['/plugins', LONG])
  })
})

describe('HelpBlock', () => {
  it('draws the commands then the keys, and cuts them again for a new width', () => {
    const block = new HelpBlock(COMMANDS, ['editor  Enter sends'], palette)
    const row = (width: number): string => plain(block.render(width)).find(line => line.startsWith('  /plugins')) ?? ''
    // Nothing is cached, so invalidating changes no row.
    block.invalidate()
    expect(row(40)).toMatch(/…$/u)
    expect(visibleWidth(row(40))).toBe(40)
    expect(visibleWidth(row(80))).toBe(80)
    const lines = plain(block.render(40))
    expect(lines[0]).toBe('')
    expect(lines.slice(-4)).toEqual(['  /echo     echo the input', '', 'editor  Enter sends', ''])
  })
})
