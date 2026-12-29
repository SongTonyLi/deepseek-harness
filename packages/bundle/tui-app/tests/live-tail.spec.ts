/** Pure live shell output tail accumulator over non-consuming `jobs.readAt` reads. */

import { describe, expect, it } from 'vitest'
import type { JobOutputRead } from '@deepseek-ai/dsh-jobs'
import { LIVE_LINE_LIMIT, LIVE_SHELL_TAIL_ROWS, applyJobOutput, createLiveTailState } from '../src/live-tail.ts'

describe('live shell output tail', () => {
  it('joins lines split across chunks, strips CR, and keeps the last three rows', () => {
    const state = createLiveTailState()
    const first: JobOutputRead = {
      chunks: [{ at: 0, text: 'line 1\r\nlin' }],
      next: 11,
      lossy: false,
    }
    expect(applyJobOutput(state, first)).toEqual(['line 1', 'lin'])
    expect(state.offset).toBe(11)

    const second: JobOutputRead = {
      chunks: [{ at: 11, text: 'e 2\nline 3\nline 4\n' }],
      next: 29,
      lossy: false,
    }
    expect(applyJobOutput(state, second)).toEqual(['line 2', 'line 3', 'line 4'])
    expect(state.offset).toBe(29)
    expect(LIVE_SHELL_TAIL_ROWS).toBe(3)
  })

  it('drops a partial leading fragment on lossy gapBefore reads and handles UTF-8 text cleanly', () => {
    const state = createLiveTailState()
    applyJobOutput(state, { chunks: [{ at: 0, text: 'stale partial' }], next: 13, lossy: false })
    const read: JobOutputRead = {
      chunks: [{ at: 400, text: 'runcated\n✓ 中文测试\nlast\n', gapBefore: true }],
      next: 430,
      lossy: true,
    }
    expect(applyJobOutput(state, read)).toEqual(['✓ 中文测试', 'last'])
    expect(state.offset).toBe(430)
  })

  it('preserves clean whole-chunk lossy reads when gapBefore is absent', () => {
    const state = createLiveTailState()
    const read: JobOutputRead = {
      chunks: [{ at: 200, text: 'a\nb\nc\nd\n' }],
      next: 208,
      lossy: true,
    }
    expect(applyJobOutput(state, read)).toEqual(['b', 'c', 'd'])
  })

  it('splices no fragment across a gap the producer reports on a read that lost nothing here', () => {
    const state = createLiveTailState()
    applyJobOutput(state, { chunks: [{ at: 0, text: 'kept\nHEAD-OF-OLD' }], next: 16, lossy: false })
    expect(applyJobOutput(state, { chunks: [{ at: 16, text: 'TAIL-OF-NEW', gapBefore: true }], next: 27, lossy: false }))
      .toEqual(['kept'])
    // The torn line runs on into the next chunk, which is still its remainder.
    expect(applyJobOutput(state, { chunks: [{ at: 27, text: ' REST\nwhole\n' }], next: 39, lossy: false }))
      .toEqual(['kept', 'whole'])
  })

  it('shows what a carriage return last wrote over a line', () => {
    const state = createLiveTailState()
    const read = (text: string): string[] => applyJobOutput(state, { chunks: [{ at: 0, text }], next: 0, lossy: false })
    expect(read('10%\r')).toEqual(['10%'])
    expect(read('20%\r30%')).toEqual(['30%'])
    expect(read('\r')).toEqual(['30%'])
    expect(read('\ndone\r\n')).toEqual(['30%', 'done'])
  })

  it('bounds the text it keeps for a line that never ends', () => {
    const state = createLiveTailState()
    for (let count = 0; count < 50; count += 1) {
      applyJobOutput(state, { chunks: [{ at: 0, text: 'x'.repeat(1000) }], next: 0, lossy: false })
    }
    expect(state.partial.length).toBeLessThanOrEqual(2 * LIVE_LINE_LIMIT)
    expect(applyJobOutput(state, { chunks: [{ at: 0, text: '\nnext\n' }], next: 0, lossy: false })[0]).toHaveLength(LIVE_LINE_LIMIT)
  })

  it('keeps only printable text and tabs', () => {
    const state = createLiveTailState()
    const text = '\u001b[31mred\u001b[0m\tbell\u0007 back\b del\u007f c1\u0085 nul\u0000 lone\u001b\n\u001b]0;title\u0007plain\u000b\n'
    expect(applyJobOutput(state, { chunks: [{ at: 0, text }], next: 0, lossy: false }))
      .toEqual(['red\tbell back del c1 nul lone', 'plain'])
  })

  it('shows the latest rewrite of a line a progress bar redraws with cursor moves', () => {
    const state = createLiveTailState()
    const read = (text: string): string[] => applyJobOutput(state, { chunks: [{ at: 0, text }], next: 0, lossy: false })
    expect(read('\u001b[2K\u001b[1G10%\u001b[2K\u001b[G20%')).toEqual(['20%'])
    expect(read('\u001b[0G30%\r\u001b[0m')).toEqual(['30%'])
  })

  it.each(['\u001b[2J', '\u001b[38;2;10;20;30m', '\u001b]8;;url\u001b\\', '\u001b(B'])(
    'shows nothing of %j, however two reads split it',
    (sequence) => {
      for (let cut = 1; cut < sequence.length; cut += 1) {
        const state = createLiveTailState()
        const read = (text: string): string[] => applyJobOutput(state, { chunks: [{ at: 0, text }], next: 0, lossy: false })
        expect(read(`before${sequence.slice(0, cut)}`), `cut at ${String(cut)}`).toEqual(['before'])
        expect(read(`${sequence.slice(cut)}after\n`), `cut at ${String(cut)}`).toEqual(['beforeafter'])
      }
    },
  )

  it('ignores empty reads without disturbing retained rows', () => {
    const state = createLiveTailState()
    expect(applyJobOutput(state, { chunks: [{ at: 0, text: 'ready\n' }], next: 6, lossy: false })).toEqual(['ready'])
    expect(applyJobOutput(state, { chunks: [], next: 6, lossy: false })).toEqual(['ready'])
  })
})
