/**
 * The `/help` command list: commands under named groups on one line each, and
 * one command in full for `/help <command>`. The group table belongs to the
 * terminal; the shared command registry carries no grouping.
 * @module @deepseek-ai/dsh-tui-app/help
 */

import { stripTerminalSequences, Text, truncateToWidth, visibleWidth, type Component } from '@earendil-works/pi-tui'
import type { CompletableCommand } from './completion.ts'
import { paintKeys } from './key-chips.ts'
import type { Palette } from './style.ts'

/** The headings `/help` lists commands under, in the order it draws them. */
export const HELP_GROUPS = ['Conversation', 'Sessions', 'Model and permissions', 'Work and team', 'Setup and files', 'Other'] as const

/** One `/help` heading. */
export type HelpGroup = (typeof HELP_GROUPS)[number]

/** The commands of each named group, in row order; a command in none of them is listed under `Other`. */
const GROUP_COMMANDS: Readonly<Record<Exclude<HelpGroup, 'Other'>, readonly string[]>> = {
  'Conversation': ['retry', 'queue', 'btw', 'parent', 'turns', 'outline', 'tools', 'attach', 'compact', 'status', 'context'],
  'Sessions': ['new', 'clear', 'resume', 'sessions', 'delete', 'fork', 'title', 'quit', 'exit'],
  'Model and permissions': ['model', 'effort', 'preset', 'permission', 'login', 'signin'],
  'Work and team': ['todos', 'jobs', 'subagents', 'team', 'team-play', 'team-panel', 'team-tools', 'changes', 'deliverables'],
  'Setup and files': ['help', 'theme', 'settings', 'search', 'plugins', 'plugin', 'sandbox', 'skills', 'export'],
}

/** Columns before a command name. */
const INDENT = '  '

/** Fewest columns between a command name and its description. */
const NAME_GAP = 2

/**
 * Lay the commands out under their headings, one row each. A row wider than
 * the terminal ends in `…`; a group with no command is left out.
 * @param commands - the commands available now.
 * @param width - columns each row must fit.
 * @param palette - the active palette.
 * @returns the headings, rows, and the blank lines between groups.
 */
export function formatHelpCommands(commands: readonly CompletableCommand[], width: number, palette: Palette): string[] {
  const byName = new Map(commands.map(command => [command.name, command]))
  const listed = new Set(Object.values(GROUP_COMMANDS).flat())
  // Capped at half the width, so one long plugin command name cannot push every description off the row.
  const column = Math.min(
    Math.max(0, ...commands.map(command => visibleWidth(`/${command.name}`))) + NAME_GAP,
    Math.floor(width / 2),
  )
  const lines: string[] = []
  for (const group of HELP_GROUPS) {
    const members = group === 'Other'
      ? commands.filter(command => !listed.has(command.name))
      : GROUP_COMMANDS[group].flatMap(name => byName.get(name) ?? [])
    if (members.length === 0) continue
    if (lines.length > 0) lines.push('')
    lines.push(palette.bold(group), ...members.map(command => commandRow(command, column, width, palette)))
  }
  return lines
}

/**
 * @param command - the command to draw.
 * @param column - columns the padded name takes when it fits them.
 * @param width - columns the row must fit.
 * @param palette - the active palette.
 * @returns the name and as much of the description as the row holds.
 */
function commandRow(command: CompletableCommand, column: number, width: number, palette: Palette): string {
  const name = `/${command.name}`
  const head = `${INDENT}${name}${' '.repeat(Math.max(NAME_GAP, column - visibleWidth(name)))}`
  const room = width - visibleWidth(head)
  if (room <= 0) return cut(`${INDENT}${name}`, width)
  // Cut before painting, so a cut never leaves part of a key chip behind.
  return `${head}${paintKeys(palette, cut(command.description.replaceAll(/\s+/gu, ' '), room), palette.dim, 'prose')}`
}

/**
 * @param text - unstyled text.
 * @param width - columns it must fit.
 * @returns the text, ending in `…` when it did not fit.
 */
function cut(text: string, width: number): string {
  return stripTerminalSequences(truncateToWidth(text, width, '…'))
}

/**
 * The full page for one command: its name and input hint, then its whole
 * description.
 * @param command - the command to print.
 * @param palette - the active palette.
 * @returns the two rows.
 */
export function formatHelpCommand(command: CompletableCommand, palette: Palette): string[] {
  return [
    `${palette.bold(`/${command.name}`)}${command.hint === undefined ? '' : ` ${command.hint}`}`,
    paintKeys(palette, command.description, palette.dim, 'prose'),
  ]
}

/** The `/help` transcript entry: the grouped commands, then the key lines, laid out again at every width. */
export class HelpBlock implements Component {
  private readonly commands: readonly CompletableCommand[]
  private readonly keyLines: readonly string[]
  private readonly palette: Palette

  /**
   * @param commands - the commands available when `/help` ran.
   * @param keyLines - the key rows, unstyled.
   * @param palette - the active palette.
   */
  constructor(commands: readonly CompletableCommand[], keyLines: readonly string[], palette: Palette) {
    this.commands = commands
    this.keyLines = keyLines
    this.palette = palette
  }

  /** Nothing is cached between frames. */
  invalidate(): void {}

  /**
   * @param width - terminal columns the block is drawn in.
   * @returns the rows, with one blank line above and below.
   */
  render(width: number): string[] {
    const keys = this.keyLines.map(line => paintKeys(this.palette, line))
    return new Text([...formatHelpCommands(this.commands, width, this.palette), '', ...keys].join('\n'), 0, 1).render(width)
  }
}
