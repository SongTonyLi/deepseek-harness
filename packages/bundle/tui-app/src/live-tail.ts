/**
 * Pure line-tail accumulator for live shell cards reading non-consumingly from
 * `jobs.readAt`. Keeps absolute byte offsets and the trailing unterminated
 * fragment so lines split across chunk boundaries render cleanly.
 * @module @deepseek-ai/dsh-tui-app/live-tail
 */

import type { JobOutputRead } from '@deepseek-ai/dsh-jobs'

/** Rows reserved by a running shell card's live output tail window. */
export const LIVE_SHELL_TAIL_ROWS = 3

/** Retained offset and line state for one running shell job. */
export interface LiveTailState {
  /** Absolute byte offset for the next `jobs.readAt` call. */
  offset: number
  /** Trailing unterminated line fragment carried across reads. */
  partial: string
  /** Last complete lines retained (at most {@link LIVE_SHELL_TAIL_ROWS}). */
  lines: string[]
}

/**
 * Create an empty live tail accumulator starting at byte offset 0.
 * @returns fresh accumulator state.
 */
export function createLiveTailState(): LiveTailState {
  return { offset: 0, partial: '', lines: [] }
}

/**
 * Fold one `jobs.readAt` response into `state` and return the latest visible
 * tail rows (up to {@link LIVE_SHELL_TAIL_ROWS}). On lossy reads, resets prior
 * state and discards a leading mid-line fragment when the chunk marks
 * `gapBefore`.
 * @param state - accumulator mutated in place for subsequent incremental reads.
 * @param read - non-consuming read returned by `jobs.readAt`.
 * @returns the latest complete and in-progress lines, newest last.
 */
export function applyJobOutput(state: LiveTailState, read: JobOutputRead): string[] {
  if (read.lossy) {
    state.partial = ''
    state.lines = []
  }
  for (const [index, chunk] of read.chunks.entries()) {
    let text = chunk.text
    if (index === 0 && read.lossy && chunk.gapBefore === true) {
      const nl = text.indexOf('\n')
      if (nl === -1) continue
      text = text.slice(nl + 1)
    }
    const combined = `${state.partial}${text}`.replaceAll('\r\n', '\n')
    const parts = combined.split('\n')
    state.partial = parts.pop() ?? ''
    for (const part of parts) {
      state.lines.push(part.endsWith('\r') ? part.slice(0, -1) : part)
    }
    if (state.lines.length > LIVE_SHELL_TAIL_ROWS) {
      state.lines = state.lines.slice(-LIVE_SHELL_TAIL_ROWS)
    }
  }
  state.offset = read.next
  const tail = state.partial === '' ? [...state.lines] : [...state.lines, state.partial]
  return tail.slice(-LIVE_SHELL_TAIL_ROWS)
}
