/**
 * Shared terminal state, selection, fold, and tool-outcome markers. Every list,
 * card, reader, and panel imports these glyphs and helpers so the same meaning
 * renders identically across the surface and stays legible with `NO_COLOR`.
 * @module @deepseek-ai/dsh-tui-app/markers
 */

import type { ToolResultView } from '@deepseek-ai/dsh-tools'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { Palette } from './style.ts'

/** State glyphs shared across todo rows, descendant rows, team rows, and panels. */
export const STATE_GLYPH = {
  pending: '○',
  running: '●',
  done: '✓',
  failed: '✗',
  blocked: '⊘',
  deferred: '◌',
  background: '◇',
} as const

/** Identity glyph for a successful or warning tool call header. */
export const TOOL_GLYPH = '◆'

/** Selection marker drawn on the held row of every selectable list. */
export const SELECTION_MARK = '❯'

/** Two-column selected-row prefix. */
export const SELECTION_PREFIX = `${SELECTION_MARK} `

/** Two-column unselected gutter matching {@link SELECTION_PREFIX}. */
export const SELECTION_BLANK = '  '

/** Fold glyphs reserved strictly for expandable and collapsible tree nodes. */
export const FOLD_GLYPH = {
  open: '▾',
  folded: '▸',
} as const

/** Structured settlement state carried by a tool card and its navigable sections. */
export type ToolOutcome =
  | { readonly kind: 'running' }
  | { readonly kind: 'done' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'exit'; readonly code: number }
  | { readonly kind: 'signal'; readonly name: string }
  | { readonly kind: 'background' }

/** Palette role used to paint a tool outcome glyph and suffix. */
export type ToolOutcomeRole = 'warning' | 'success' | 'error' | 'accent'

/** Display mapping for one {@link ToolOutcome}. */
export interface ToolOutcomePresentation {
  /** Leading status glyph for the call header or folded row. */
  readonly glyph: string
  /** Semantic palette role for the glyph and suffix. */
  readonly role: ToolOutcomeRole
  /** Short outcome label without separator; empty for `done`. */
  readonly label: string
  /** Suffix appended to a transcript card header; empty when none applies. */
  readonly suffix: string
  /** Suffix appended to a reader, outline, or inspector heading. */
  readonly readerSuffix: string
}

/** Leading prefix pi-tui 0.85.1 `SelectList.renderItem` passes into `selectedText`. */
const SELECT_LIST_ARROW_PREFIX = '→ '

/**
 * Derive a settled {@link ToolOutcome} from error flags and the tool's
 * terminal presenter view. Output text is never parsed for exit codes or signals.
 * @param view - the tool's `presentResult` view, when available.
 * @param isError - whether the tool reported `isError: true`.
 * @param stopped - whether a patch call reported `meta.stopped: true`.
 * @returns the structured outcome.
 */
export function toolOutcomeFromResult(
  view: ToolResultView | undefined,
  isError: boolean,
  stopped: boolean,
): ToolOutcome {
  if (isError || stopped) return { kind: 'failed' }
  if (view?.card === 'terminal') {
    if (view.signal !== undefined) return { kind: 'signal', name: view.signal }
    if (view.exitCode !== undefined && view.exitCode !== 0) return { kind: 'exit', code: view.exitCode }
  }
  return { kind: 'done' }
}

/**
 * Map a {@link ToolOutcome} to its shared glyph, palette role, and suffixes.
 * @param outcome - the tool's current outcome.
 * @returns the presentation fields for transcript and reader headers.
 */
export function toolOutcomePresentation(outcome: ToolOutcome): ToolOutcomePresentation {
  switch (outcome.kind) {
    case 'running':
      return { glyph: STATE_GLYPH.running, role: 'warning', label: 'running', suffix: '', readerSuffix: ' · running' }
    case 'done':
      return { glyph: TOOL_GLYPH, role: 'success', label: '', suffix: '', readerSuffix: '' }
    case 'failed':
      return { glyph: STATE_GLYPH.failed, role: 'error', label: 'failed', suffix: ' · failed', readerSuffix: ' · failed' }
    case 'exit': {
      const label = `exit ${String(outcome.code)}`
      const suffix = ` · ${label}`
      return { glyph: TOOL_GLYPH, role: 'warning', label, suffix, readerSuffix: suffix }
    }
    case 'signal': {
      const label = `signal ${outcome.name}`
      const suffix = ` · ${label}`
      return { glyph: TOOL_GLYPH, role: 'warning', label, suffix, readerSuffix: suffix }
    }
    case 'background':
      return { glyph: STATE_GLYPH.background, role: 'accent', label: 'background', suffix: ' · background', readerSuffix: ' · background' }
    /* v8 ignore next 2 -- closed-union exhaustiveness guard */
    default:
      return assertNever(outcome, 'tool outcome')
  }
}

/**
 * Format the reserved two-column selection gutter for one list row.
 * @param selected - whether the row holds selection.
 * @param palette - the active terminal palette.
 * @returns bold accent `❯ ` when selected, or two spaces otherwise.
 */
export function selectedPrefix(selected: boolean, palette: Palette): string {
  return selected ? `${palette.bold(palette.accent(SELECTION_MARK))} ` : SELECTION_BLANK
}

/**
 * Rewrite only the leading `'→ '` prefix emitted by pi-tui 0.85.1
 * `SelectList.renderItem` into {@link SELECTION_PREFIX}, then style the row
 * bold accent. Couples to pi-tui 0.85.1 leaving `theme.selectedPrefix` unused
 * and passing the literal leading `'→ '` into `theme.selectedText` for both
 * `SelectList` and `Editor` autocomplete; inner arrows and ANSI swatches stay
 * untouched.
 * @param text - the selected row string passed to `SelectListTheme.selectedText`.
 * @param palette - the active terminal palette.
 * @returns the styled row with `❯ ` replacing a leading `'→ '`.
 */
export function rewriteSelectListPrefix(text: string, palette: Palette): string {
  const row = text.startsWith(SELECT_LIST_ARROW_PREFIX)
    ? `${SELECTION_PREFIX}${text.slice(SELECT_LIST_ARROW_PREFIX.length)}`
    : text
  return palette.bold(palette.accent(row))
}
