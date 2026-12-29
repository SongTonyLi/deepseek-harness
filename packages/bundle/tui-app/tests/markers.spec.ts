/** Shared state, selection, fold, and tool-outcome markers for the terminal surface. */

import { visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it } from 'vitest'
import {
  FOLD_GLYPH,
  SELECTION_BLANK,
  SELECTION_MARK,
  SELECTION_PREFIX,
  STATE_GLYPH,
  TOOL_GLYPH,
  rewriteSelectListPrefix,
  selectedPrefix,
  toolOutcomeFromResult,
  toolOutcomePresentation,
  type ToolOutcome,
} from '../src/markers.ts'
import { createPalette } from '../src/style.ts'

describe('markers', () => {
  it('uses single-column glyphs across state, selection, tool, and fold markers', () => {
    expect(STATE_GLYPH).toEqual({
      pending: '○',
      running: '●',
      done: '✓',
      failed: '✗',
      blocked: '⊘',
      deferred: '◌',
      background: '◇',
    })
    expect(TOOL_GLYPH).toBe('◆')
    expect(SELECTION_MARK).toBe('❯')
    expect(SELECTION_PREFIX).toBe('❯ ')
    expect(SELECTION_BLANK).toBe('  ')
    expect(FOLD_GLYPH).toEqual({ open: '▾', folded: '▸' })
    for (const glyph of [...Object.values(STATE_GLYPH), ...Object.values(FOLD_GLYPH), TOOL_GLYPH, SELECTION_MARK]) {
      expect(visibleWidth(glyph), glyph).toBe(1)
    }
    expect(visibleWidth(SELECTION_PREFIX)).toBe(2)
    expect(visibleWidth(SELECTION_BLANK)).toBe(2)
  })

  it('derives tool outcomes from flags and TerminalResultView without parsing output text', () => {
    expect(toolOutcomeFromResult(undefined, false, false)).toEqual({ kind: 'done' })
    expect(toolOutcomeFromResult(undefined, true, false)).toEqual({ kind: 'failed' })
    expect(toolOutcomeFromResult({ card: 'terminal', exitCode: 2, output: 'boom' }, true, false)).toEqual({ kind: 'failed' })
    expect(toolOutcomeFromResult({ card: 'terminal', exitCode: 0, output: 'ok' }, false, true)).toEqual({ kind: 'failed' })
    expect(toolOutcomeFromResult({ card: 'terminal', exitCode: 0, output: 'ok' }, false, false)).toEqual({ kind: 'done' })
    expect(toolOutcomeFromResult({ card: 'terminal', exitCode: 2, output: 'err' }, false, false)).toEqual({ kind: 'exit', code: 2 })
    expect(toolOutcomeFromResult({ card: 'terminal', signal: 'SIGTERM', output: '' }, false, false)).toEqual({ kind: 'signal', name: 'SIGTERM' })
    // Text markers inside non-terminal views must never be parsed as exit codes or signals.
    expect(toolOutcomeFromResult({ card: 'generic', content: [{ type: 'text', text: '[exit code: 2]\n[killed by signal: SIGTERM]' }] }, false, false))
      .toEqual({ kind: 'done' })
  })

  it('maps every tool outcome variant to its glyph, palette role, and suffixes', () => {
    const cases: readonly [ToolOutcome, ReturnType<typeof toolOutcomePresentation>][] = [
      [{ kind: 'running' }, { glyph: '●', role: 'warning', label: 'running', suffix: '', readerSuffix: ' · running' }],
      [{ kind: 'done' }, { glyph: '◆', role: 'success', label: '', suffix: '', readerSuffix: '' }],
      [{ kind: 'failed' }, { glyph: '✗', role: 'error', label: 'failed', suffix: ' · failed', readerSuffix: ' · failed' }],
      [{ kind: 'exit', code: 2 }, { glyph: '◆', role: 'warning', label: 'exit 2', suffix: ' · exit 2', readerSuffix: ' · exit 2' }],
      [{ kind: 'signal', name: 'SIGTERM' }, { glyph: '◆', role: 'warning', label: 'signal SIGTERM', suffix: ' · signal SIGTERM', readerSuffix: ' · signal SIGTERM' }],
      [{ kind: 'background' }, { glyph: '◇', role: 'accent', label: 'background', suffix: ' · background', readerSuffix: ' · background' }],
    ]
    for (const [outcome, expected] of cases) {
      expect(toolOutcomePresentation(outcome)).toEqual(expected)
    }
  })

  it('keeps the selected prefix visible with color disabled and aligned with unselected rows', () => {
    const color = createPalette(true)
    const plain = createPalette(false)
    expect(selectedPrefix(true, color)).toBe(`${color.bold(color.accent('❯'))} `)
    expect(selectedPrefix(false, color)).toBe('  ')
    expect(selectedPrefix(true, plain)).toBe('❯ ')
    expect(selectedPrefix(false, plain)).toBe('  ')
  })

  it('rewrites only a leading select-list arrow prefix and leaves inner arrows and ANSI swatches intact', () => {
    const color = createPalette(true)
    const plain = createPalette(false)
    const swatch = color.roleSwatch('accent')
    expect(rewriteSelectListPrefix('→ Migrate → v2   a → b', plain)).toBe('❯ Migrate → v2   a → b')
    expect(rewriteSelectListPrefix('→ accent   ' + swatch + ' Focus', color))
      .toBe(color.bold(color.accent(`❯ accent   ${swatch} Focus`)))
    expect(rewriteSelectListPrefix('  plain → arrow', plain)).toBe('  plain → arrow')
  })
})
