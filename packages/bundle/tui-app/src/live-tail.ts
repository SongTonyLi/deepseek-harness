/**
 * Pure line-tail accumulator for live shell cards reading non-consumingly from
 * `jobs.readAt`. Keeps absolute byte offsets and the trailing unterminated
 * fragment as written, so lines and terminal sequences split across chunk
 * boundaries render cleanly. Returned rows hold printable text and tabs only.
 * @module @deepseek-ai/dsh-tui-app/live-tail
 */

import { stripVTControlCharacters } from 'node:util'
import type { JobOutputRead } from '@deepseek-ai/dsh-jobs'

/** Rows reserved by a running shell card's live output tail window. */
export const LIVE_SHELL_TAIL_ROWS = 3

/** Most characters kept of one line, past any terminal's width, so output that never breaks a line stays bounded. */
export const LIVE_LINE_LIMIT = 4000

/** A terminal sequence still arriving at the end of a line, which a later read completes. */
const UNFINISHED_SEQUENCE = /\u001b(?:\[[0-?]*[ -/]*|\][^\u0007\u001b\r]*\u001b?|[ -/]*)?$/u

/** A move to the first column, which progress bars use as a carriage return. */
const FIRST_COLUMN_MOVE = /\u001b\[[01]?G/gu

/** Retained offset and line state for one running shell job. */
export interface LiveTailState {
  /** Absolute byte offset for the next `jobs.readAt` call. */
  offset: number
  /** Trailing unterminated line as the job wrote it, its middle dropped past twice {@link LIVE_LINE_LIMIT}. */
  partial: string
  /** True while the rest of a line torn by a gap is still arriving. */
  torn: boolean
  /** Last complete lines retained (at most {@link LIVE_SHELL_TAIL_ROWS}). */
  lines: string[]
}

/**
 * Create an empty live tail accumulator starting at byte offset 0.
 * @returns fresh accumulator state.
 */
export function createLiveTailState(): LiveTailState {
  return { offset: 0, partial: '', torn: false, lines: [] }
}

/**
 * @param line - one line as the job wrote it, without its line break.
 * @returns what a terminal row shows of it: the printable text and tabs after
 * the last carriage return that wrote anything, cut to {@link LIVE_LINE_LIMIT}.
 */
function shownLine(line: string): string {
  const whole = line.replace(UNFINISHED_SEQUENCE, '').replace(FIRST_COLUMN_MOVE, '\r')
  const written = stripVTControlCharacters(whole).replace(/(?![\t\r])\p{Cc}/gu, '').replace(/\r+$/u, '')
  const from = written.lastIndexOf('\r') + 1
  return written.slice(from, from + LIVE_LINE_LIMIT)
}

/**
 * Fold one `jobs.readAt` response into `state` and return the latest visible
 * tail rows (up to {@link LIVE_SHELL_TAIL_ROWS}). A lossy read resets prior
 * state, and a chunk marked `gapBefore` drops the line the gap tore: the
 * fragment before it and the text up to the next line break.
 * @param state - accumulator mutated in place for subsequent incremental reads.
 * @param read - non-consuming read returned by `jobs.readAt`.
 * @returns the latest complete and in-progress lines, newest last.
 */
export function applyJobOutput(state: LiveTailState, read: JobOutputRead): string[] {
  if (read.lossy) {
    state.partial = ''
    state.torn = false
    state.lines = []
  }
  for (const chunk of read.chunks) {
    let text = chunk.text
    if (chunk.gapBefore === true) {
      state.partial = ''
      state.torn = true
    }
    if (state.torn) {
      const lineBreak = /\r\n|\r|\n/u.exec(text)
      if (lineBreak === null) continue
      state.torn = false
      text = text.slice(lineBreak.index + lineBreak[0].length)
    }
    const parts = `${state.partial}${text}`.replaceAll('\r\n', '\n').split('\n')
    const rest = parts.pop() as string
    // Never stripped here: the rest of a split sequence would then show as text.
    state.partial = rest.length > 2 * LIVE_LINE_LIMIT ? `${rest.slice(0, LIVE_LINE_LIMIT)}${rest.slice(-LIVE_LINE_LIMIT)}` : rest
    state.lines = [...state.lines, ...parts.map(shownLine)].slice(-LIVE_SHELL_TAIL_ROWS)
  }
  state.offset = read.next
  const partial = shownLine(state.partial)
  const tail = partial === '' ? [...state.lines] : [...state.lines, partial]
  return tail.slice(-LIVE_SHELL_TAIL_ROWS)
}
