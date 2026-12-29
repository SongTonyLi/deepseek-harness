/** Pure live shell output tail accumulator over non-consuming `jobs.readAt` reads. */

import { describe, expect, it } from 'vitest'
import type { JobOutputRead } from '@deepseek-ai/dsh-jobs'
import { LIVE_SHELL_TAIL_ROWS, applyJobOutput, createLiveTailState } from '../src/live-tail.ts'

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

  it('ignores empty reads without disturbing retained rows', () => {
    const state = createLiveTailState()
    expect(applyJobOutput(state, { chunks: [{ at: 0, text: 'ready\n' }], next: 6, lossy: false })).toEqual(['ready'])
    expect(applyJobOutput(state, { chunks: [], next: 6, lossy: false })).toEqual(['ready'])
  })
})
