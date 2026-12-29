/**
 * The reader: the whole conversation read full screen, one turn at a time —
 * the turn being read drawn as the main panel, and a narrow list of every turn
 * beside it that steps between them.
 *
 * The transcript above the editor is the terminal's own scrollback and is
 * never rewritten; this surface is the opposite — free geometry over the
 * viewport, so a turn can be read end to end and a query can narrow the list.
 * Rows are never folded here: the docked inspector shows a budget of each
 * section, and this is where the rest of it is.
 *
 * Everything in this module is plain data: it reads the transcript's own
 * blocks and one {@link ReaderState} and returns lines. No pi-tui tree, no
 * clock, and no terminal — the pane component owns those. Each
 * {@link ReaderCache} owns a WeakMap keyed by transcript block that retains
 * each section's row count and its most recent cached drawing; this module
 * holds no mutable cache state. A drawing is reused when its content, header,
 * width, and look match.
 * A paint measures the held turn but draws only sections in view. A reveal is drawn
 * from the age the pane passes in, and changes only the colors of the rows it
 * covers, never how many rows anything draws.
 * @module @deepseek-ai/dsh-tui-app/reader
 */

import { Markdown, fuzzyFilter, truncateToWidth, visibleWidth, wrapTextWithAnsi, type RgbColor } from '@earendil-works/pi-tui'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { mixFadeColor, nearestAnsi256, recolorLines, type FadeStyle } from './fade.ts'
import { bottomRule, chip, fitLegend, legendRule, ruleRoom, topRule } from './frame.ts'
import { paintJsonRows, type JsonRowStyle } from './json-tree.ts'
import { paintKeys } from './key-chips.ts'
import { SELECTION_MARK, toolOutcomePresentation } from './markers.ts'
import {
  cursorAt,
  sectionLabel,
  turnIndexOf,
  type MoveTarget,
  type SectionPart,
  type SectionSource,
  type TranscriptCursor,
  type TurnGroup,
  type TurnMarkers,
} from './navigation.ts'
import { PROMPT_GLYPH, pinnedPromptRow } from './pinned-prompt.ts'
import { createPalette, markdownTheme, type CodeHighlighter, type Palette, type Style } from './style.ts'
import { paintCodeRows, type CodeSpan } from './transcript.ts'

/** Columns the reader needs before it draws the held turn beside the turn list. */
export const READER_MIN_COLUMNS = 60

/** Narrowest terminal the reader draws its frame in at all. */
export const READER_MIN_WIDTH = 24

/** Shortest terminal the reader draws its frame in at all. */
export const READER_MIN_ROWS = 8

/** Narrowest turn list. */
const LIST_MIN_WIDTH = 18

/** Widest turn list. */
const LIST_MAX_WIDTH = 28

/** Share of the terminal the turn list asks for between its two bounds. */
const LIST_SHARE = 0.25

/** Rows the frame itself takes: the top rule, the legend rule, and the bottom rule. */
const CHROME_ROWS = 3

/** Columns one body column spends on the border before it and the space after it. */
const COLUMN_MARGIN = 2

/** Columns a body row spends closing the frame: the space and the right border. */
const CLOSE_MARGIN = 2

/** What the chip names this mode. */
const READER_CHIP = 'READER'

/** What ends a line the width cut short; one column, so the mark itself fits. */
const ELLIPSIS = '…'

/** The left and right borders of a body row and the border between the two panels. */
const SIDE = '│'

/** Marks the listed section the keyboard holds. */
const LIST_MARK = SELECTION_MARK

/** The gutter beside every row of the section the reader holds: the conversation walk's own mark. */
const HELD_GUTTER = '┃ '

/** The gutter beside every other row of the panel. */
const GUTTER = '  '

/** Columns a section's rows are indented by under its header. */
const BODY_INDENT = '  '

/** Columns a tool result's header is indented by, so it reads as the answer to the call above it. */
const RESULT_INDENT = '  '

/** What a Markdown bullet of a reply is drawn as. */
const BULLET = '• '

/** The marker pi-tui's Markdown draws an unordered list item with. */
const MARKDOWN_BULLET = '- '

/** What opens a source row a diff adds. */
const ADDED_PREFIX = '+ '

/** What opens a source row a diff removes. */
const REMOVED_PREFIX = '- '

/** Share of the way from the terminal background toward the foreground the prompt band is mixed at. */
const PROMPT_TINT = 0.12

/** Share of the way from the terminal background toward green or red a diff band is mixed at. */
const DIFF_TINT = 0.22

/** The color the added band is mixed toward: the palette's own `success` green. */
const ADDED_RGB: RgbColor = { r: 0, g: 205, b: 0 }

/** The color the removed band is mixed toward: the palette's own `error` red. */
const REMOVED_RGB: RgbColor = { r: 205, g: 0, b: 0 }

/** Control Sequence Introducer. */
const CSI = '\u001b['

/** Ends a background a band set, and nothing else. */
const RESET_BACKGROUND = `${CSI}49m`

/** What the reader says on a terminal it cannot draw its frame in. */
export const TOO_SMALL = `terminal too small for the reader (needs ${String(READER_MIN_WIDTH)}×${String(READER_MIN_ROWS)})`

/**
 * The legend of each keyboard owner inside the reader, in declared
 * degradation steps, widest first: the turn list, and the turn beside it. The
 * query line borrows the list's half of the legend rule, so it declares none
 * of its own. `/help` lists the widest step of each, so the reader's keys are
 * named in one place.
 */
export const READER_HINTS: Record<'list' | 'pane', readonly [string, ...string[]]> = {
  list: [
    '↑↓ jk sections · PgUp PgDn [ ] turns · → opens · / filters · Esc q closes',
    '↑↓ sections · PgUp PgDn turns · → opens · / filters · Esc closes',
    '↑↓ sections · → opens · Esc closes',
    'Esc closes',
  ],
  pane: [
    '↑↓ jk scrolls · PgUp PgDn Space b pages · [ ] turns · ← list · Esc q closes',
    '↑↓ scrolls · PgUp PgDn pages · ← turns · Esc closes',
    '↑↓ scrolls · ← turns · Esc closes',
    'Esc closes',
  ],
}

/**
 * Which part of the reader owns the keyboard: the turn list, the turn beside
 * it, or the query line the list is narrowed by.
 */
export type ReaderColumn = 'list' | 'pane' | 'filter'

/** Where the reader is: what it shows, what it reads, and what it is narrowed to. */
export interface ReaderState {
  /**
   * The section being read, which is also where the transcript resumes. The
   * list selects a turn by holding its first section, and scrolling the turn
   * moves the cursor to the section the top row belongs to.
   */
  cursor: TranscriptCursor
  /** Which part of the reader answers keys. */
  column: ReaderColumn
  /** First visible row of the turn panel. */
  offset: number
  /** The query the list is narrowed by; absent while the list names every turn. */
  query?: string
}

/** Where each section of the held turn begins in the turn panel, and how many rows it has in all. */
export interface PaneMeasure {
  /** The panel row each section's first row is drawn on, in reading order. */
  headers: readonly number[]
  /** Rows the panel has in all, headers and the blank rows between sections included. */
  total: number
}

/** A panel with nothing in it, for a reader with no turn to show. */
const EMPTY_MEASURE: PaneMeasure = { headers: [], total: 0 }

/** How the reader's body splits the terminal, and what it can draw there. */
export interface ReaderGeometry {
  /** Columns the turn list takes; 0 while it is not drawn. */
  list: number
  /** Columns the turn panel takes; 0 while it is not drawn. */
  pane: number
  /** Rows between the top rule and the legend rule. */
  body: number
  /** Whether the terminal is too small for the frame at all. */
  tiny: boolean
  /** The turn panel's rows, which the scroll keys move over. */
  measure: PaneMeasure
}

/** What one key press means inside the reader. */
export type ReaderIntent =
  /** Step the list's selection along the sections, crossing turns at their ends. */
  | { kind: 'section'; to: MoveTarget }
  /** Step the list's selection to the first section of the turn either side. */
  | { kind: 'turn'; step: 1 | -1 }
  /** Move the turn panel one row, or to either of its ends. */
  | { kind: 'scroll'; to: MoveTarget }
  /** A page of the panel's rows, with one row of overlap. */
  | { kind: 'page'; step: 1 | -1 }
  /** Give the keyboard to the list or to the turn beside it. */
  | { kind: 'column'; to: 'list' | 'pane' }
  /** Open the query line. */
  | { kind: 'filter' }
  /** Extend the query. */
  | { kind: 'query'; text: string }
  /** Drop the query's last character, or all of it. */
  | { kind: 'erase'; all: boolean }
  /** Keep the narrowed list and close the query line. */
  | { kind: 'commit' }
  /** Clear the query, then close the query line. */
  | { kind: 'escape' }
  /** Put the section being read back in view after the panel was rewrapped. */
  | { kind: 'anchor' }

/**
 * The background bands the turn panel lays under the prompt and under the
 * rows a diff adds or removes. Each wraps text that already fills its columns.
 */
export interface ReaderTints {
  /** The band under the prompt that opens the turn. */
  prompt: Style
  /** The band under a row a diff adds. */
  added: Style
  /** The band under a row a diff removes. */
  removed: Style
}

/** A reveal in flight: the rows it covers are drawn floating out toward their settled colors. */
export interface ReaderReveal {
  /** Elapsed time in fade periods; `style.ramp.length` is the settled end. */
  age: number
  /** The capability and the ramp the float-out is encoded with. */
  style: FadeStyle
  /** The one section whose rows float out; absent floats out the whole turn. */
  section?: TranscriptCursor
}

/** How the reader is drawn. */
export interface ReaderRender {
  /** The palette the frame, the list, and the headers are styled with. */
  palette: Palette
  /** The blocks the cursors index into, for each section's own rows and label. */
  blocks: readonly SectionSource[]
  /** Columns the frame fits exactly. */
  width: number
  /** Rows the frame fills exactly. */
  rows: number
  /** Columns the reader needs before it draws the held turn beside the list. */
  minColumns: number
  /** Turn groups the transcript has before a query narrowed the list. */
  totalTurns: number
  /** The bands under the prompt and the diff rows; absent draws no band. */
  tints?: ReaderTints | undefined
  /** The reveal in flight; absent draws the settled turn. */
  reveal?: ReaderReveal | undefined
  /** Colours fenced code in replies and the code rows of tool cards; absent draws them plain. */
  highlight?: CodeHighlighter | undefined
}

/**
 * Encode one band color as a background under the capability that reads it.
 * @param capability - `truecolor` writes the color itself, `ansi256` the nearest index.
 * @param color - the band color.
 * @returns the style that lays the band under a text.
 */
function band(capability: 'truecolor' | 'ansi256', color: RgbColor): Style {
  const open = capability === 'truecolor'
    ? `${CSI}48;2;${String(color.r)};${String(color.g)};${String(color.b)}m`
    : `${CSI}48;5;${String(nearestAnsi256(color))}m`
  return text => `${open}${text}${RESET_BACKGROUND}`
}

/**
 * The bands the turn panel lays under the prompt and the diff rows, mixed from
 * the terminal's own background so they stay a shade off it on any theme.
 * @param style - the fade drawing settings, whose capability says how far the
 * terminal encodes a color and whose ramp ends on the assumed foreground.
 * @param background - the terminal background, as the terminal reported it.
 * @returns the bands, or undefined on a terminal that encodes no color, that
 * reported no background, or that has no ramp to read the foreground from.
 */
export function readerTints(style: FadeStyle, background: RgbColor | undefined): ReaderTints | undefined {
  const capability = style.capability
  const foreground = style.ramp.at(-1)
  if (capability !== 'truecolor' && capability !== 'ansi256') return undefined
  if (background === undefined || foreground === undefined) return undefined
  return {
    prompt: band(capability, mixFadeColor(background, foreground, PROMPT_TINT)),
    added: band(capability, mixFadeColor(background, ADDED_RGB, DIFF_TINT)),
    removed: band(capability, mixFadeColor(background, REMOVED_RGB, DIFF_TINT)),
  }
}

/**
 * Hold one index inside a list.
 * @param value - the wanted index.
 * @param min - the lowest allowed value.
 * @param max - the highest allowed value.
 * @returns the value, moved to the nearest bound when it falls outside.
 */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max))
}

/**
 * Whether two cursors name the same section.
 * @param left - one cursor.
 * @param right - the other.
 * @returns true when both name the same block and part.
 */
export function sameSection(left: TranscriptCursor, right: TranscriptCursor): boolean {
  return left.block === right.block && left.part === right.part
}

/**
 * Which turn the reader holds.
 * @param state - where the reader is.
 * @param groups - the turns the list names.
 * @returns the index into `groups`, and 0 when no listed turn holds the cursor.
 */
function groupIndex(state: ReaderState, groups: readonly TurnGroup[]): number {
  const index = turnIndexOf(state.cursor, groups)
  return index === -1 ? 0 : index
}

/**
 * The turn the panel shows.
 * @param state - where the reader is.
 * @param groups - the turns the list names.
 * @returns the turn holding the cursor, the first listed turn when none
 * holds it, and undefined for a list naming no turn.
 */
export function readerTurn(state: ReaderState, groups: readonly TurnGroup[]): TurnGroup | undefined {
  return groups[groupIndex(state, groups)]
}

/**
 * Which section of its turn the reader is reading.
 * @param state - where the reader is.
 * @param group - the turn that holds the cursor.
 * @returns the index into the turn's sections, and 0 when the turn no longer carries it.
 */
function sectionIndex(state: ReaderState, group: TurnGroup): number {
  const index = group.sections.findIndex(section => sameSection(section, state.cursor))
  return index === -1 ? 0 : index
}

/**
 * The block and part one cursor names.
 * @param cursor - the section.
 * @param blocks - the navigable blocks.
 * @returns both, or undefined when the cursor points past the transcript.
 */
function sectionAt(cursor: TranscriptCursor, blocks: readonly SectionSource[]): { block: SectionSource; part: SectionPart } | undefined {
  const block = blocks[cursor.block]
  const part = block?.parts()[cursor.part]
  if (block === undefined || part === undefined) return undefined
  return { block, part }
}

/**
 * The glyph a section opens with, in the list and in its panel header: the
 * glyph the conversation draws that kind of block with, so a section reads the
 * same on both surfaces.
 * @param block - the block the section belongs to.
 * @param part - the section.
 * @returns the glyph.
 */
function sectionGlyph(block: SectionSource, part: SectionPart): string {
  switch (block.blockKind) {
    case 'user':
      return PROMPT_GLYPH
    case 'context':
      return '⬡'
    case 'assistant':
      return part.kind === 'reasoning' ? '✻' : '¶'
    case 'tool':
      return part.kind === 'result' ? '⎿' : toolOutcomePresentation(block.outcome).glyph
    /* v8 ignore next 2 -- closed-union exhaustiveness guard */
    default:
      return assertNever(block, 'tui reader block kind')
  }
}

/**
 * What a section is named after its glyph: `Prompt`, `Thinking`, and `Reply`
 * for a message, the tool and its headline for a call, `Result` for its
 * answer, and the injected context's own label. A tool call appends its
 * outcome suffix (`· running`, `· failed`, `· exit N`, `· signal S`, `· background`).
 * @param block - the block the section belongs to.
 * @param part - the section.
 * @returns the name, unstyled.
 */
function sectionName(block: SectionSource, part: SectionPart): string {
  switch (block.blockKind) {
    case 'user':
      return 'Prompt'
    case 'context':
      return sectionLabel(block, part)
    case 'assistant':
      return part.kind === 'reasoning' ? 'Thinking' : 'Reply'
    case 'tool': {
      if (part.kind === 'result') return 'Result'
      const card = block.title === '' ? block.name : `${block.name} ${block.title}`
      return `${card}${toolOutcomePresentation(block.outcome).readerSuffix}`
    }
    /* v8 ignore next 2 -- closed-union exhaustiveness guard */
    default:
      return assertNever(block, 'tui reader block kind')
  }
}

/**
 * One section's header as it is drawn at rest, styled the way the
 * conversation draws that kind of block: a call's glyph and suffix in its
 * outcome role with the tool name in bold and its headline in the link blue,
 * and a reasoning, a result, and an injected context recessed.
 * @param block - the block the section belongs to.
 * @param part - the section.
 * @param palette - the palette the header is styled with.
 * @returns the styled glyph and name.
 */
function restingHeader(block: SectionSource, part: SectionPart, palette: Palette): string {
  const glyph = sectionGlyph(block, part)
  const name = sectionName(block, part)
  if (block.blockKind === 'tool' && part.kind === 'call') {
    const presentation = toolOutcomePresentation(block.outcome)
    const paint = palette[presentation.role]
    const title = block.title === '' ? '' : ` ${palette.subject(block.title)}`
    const suffix = presentation.readerSuffix === '' ? '' : paint(presentation.readerSuffix)
    return `${paint(glyph)} ${palette.bold(palette.tool(block.name))}${title}${suffix}`
  }
  if (block.blockKind === 'assistant' && part.kind === 'reply') return `${palette.accent(glyph)} ${name}`
  return palette.dim(`${glyph} ${name}`)
}

/** How a section's source rows are tinted in the panel. */
type RowTone = 'plain' | 'dim' | 'thought' | 'added' | 'removed'

/**
 * The tone one source row draws in.
 * @param block - the block the section belongs to.
 * @param part - the section.
 * @param row - the source row.
 * @returns the tone: a tool's diff rows by their prefix, a reasoning or a
 * call recessed, and everything else plain.
 */
function rowTone(block: SectionSource, part: SectionPart, row: string): RowTone {
  if (block.blockKind === 'tool') {
    if (row.startsWith(ADDED_PREFIX)) return 'added'
    if (row.startsWith(REMOVED_PREFIX)) return 'removed'
  }
  if (part.kind === 'reasoning') return 'thought'
  return part.kind === 'call' ? 'dim' : 'plain'
}

/** An unstyled palette, which is all measuring needs: styling never changes a row count. */
const MEASURING = createPalette(false)

/** A section's body rows, and the code span behind each. */
interface BodySource {
  rows: readonly string[]
  code?: readonly (CodeSpan | undefined)[] | undefined
  json?: readonly (JsonRowStyle | undefined)[] | undefined
  shellOutput?: boolean | undefined
}

/**
 * The source rows a section's body draws. A call whose first row repeats the
 * headline the header already names starts after it; every other row is the
 * model-facing text as is.
 * @param block - the block the section belongs to.
 * @param part - the section.
 * @returns the rows, unwrapped, with their code spans.
 */
function bodySource(block: SectionSource, part: SectionPart): BodySource {
  if (block.blockKind === 'tool' && part.kind === 'call' && block.title !== '' && part.rows[0] === block.title) {
    return { rows: part.rows.slice(1), code: part.code?.slice(1), json: part.json?.slice(1) }
  }
  return { rows: part.rows, code: part.code, json: part.json, shellOutput: part.shellOutput }
}

/**
 * A reply drawn as the conversation draws it: Markdown, with fenced code in
 * syntax colour, except that an unordered list item is marked `•`. The rows
 * depend on the text and the width alone, since every theme role keeps the
 * text it is given.
 * @param rows - the reply's source rows.
 * @param width - the columns the reply lays out in.
 * @param look - the palette and the highlighter.
 * @returns the rows, trailing padding removed.
 */
function replyRows(rows: readonly string[], width: number, look: SectionLook): string[] {
  const theme = markdownTheme(look.palette, look.highlight)
  const listBullet = theme.listBullet
  theme.listBullet = marker => listBullet(marker === MARKDOWN_BULLET ? BULLET : marker)
  return new Markdown(rows.join('\n'), 0, 0, theme).render(width).map(line => line.trimEnd())
}

/** How the rows of one section are painted. */
export interface SectionLook {
  /** The palette the rows are styled with. */
  palette: Palette
  /** The bands under the prompt and the diff rows; absent draws none. */
  tints?: ReaderTints | undefined
  /** Whether the reader holds this section. */
  held: boolean
  /** Colours fenced code and the code rows of tool cards; absent draws them plain. */
  highlight?: CodeHighlighter | undefined
}

/**
 * Cut one styled text to at most a number of columns, as `truncateToWidth`
 * does, without walking its graphemes when it already fits: the width of a
 * row drawn again unchanged is answered from pi-tui's width cache.
 * @param text - the text, already styled.
 * @param width - the columns it may take; at least 1.
 * @returns the text itself when it fits, and otherwise cut with an ellipsis.
 */
function fit(text: string, width: number): string {
  return visibleWidth(text) <= width ? text : truncateToWidth(text, width, ELLIPSIS)
}

/**
 * Fit one styled text to an exact number of columns.
 * @param text - the text, already styled.
 * @param width - the columns the cell takes.
 * @returns the text cut and padded to exactly `width`.
 */
function cell(text: string, width: number): string {
  const cut = fit(text, Math.max(1, width))
  return `${cut}${' '.repeat(Math.max(0, width - visibleWidth(cut)))}`
}

/**
 * The prompt that opens a turn: every wrapped row on one band across the
 * panel, the first led by `❯`, as the conversation draws a prompt.
 * @param rows - the prompt's source rows.
 * @param width - the columns right of the gutter.
 * @param look - the palette, the bands, and whether the reader holds the prompt.
 * @returns the rows, each exactly `width` columns.
 */
function promptRows(rows: readonly string[], width: number, look: SectionLook): string[] {
  const { palette, tints, held } = look
  const room = Math.max(1, width - visibleWidth(BODY_INDENT))
  const glyph = held ? palette.bold(palette.accent(PROMPT_GLYPH)) : palette.accent(PROMPT_GLYPH)
  const wrapped = rows.flatMap(row => wrapTextWithAnsi(row, room))
  return wrapped.map((line, index) => {
    const lead = index === 0 ? `${glyph} ` : BODY_INDENT
    const text = cell(`${lead}${palette.bold(line)}`, width)
    return tints === undefined ? text : tints.prompt(text)
  })
}

/**
 * One section's header row: its glyph and name, accented end to end while the
 * reader holds the section.
 * @param block - the block the section belongs to.
 * @param part - the section.
 * @param width - the columns right of the gutter.
 * @param look - the palette and whether the reader holds the section.
 * @returns the header, no wider than `width`.
 */
function headerRow(block: SectionSource, part: SectionPart, width: number, look: SectionLook): string {
  const { palette, held } = look
  const indent = part.kind === 'result' ? RESULT_INDENT : ''
  const text = held
    ? palette.bold(palette.accent(`${sectionGlyph(block, part)} ${sectionName(block, part)}`))
    : restingHeader(block, part, palette)
  return fit(`${indent}${text}`, Math.max(1, width))
}

/**
 * One wrapped body row, painted in its tone.
 * @param line - the wrapped text.
 * @param tone - how the source row it came from is tinted.
 * @param indent - the columns before it.
 * @param width - the columns right of the gutter.
 * @param look - the palette and the bands.
 * @returns the row; a diff row on a band fills the panel to its last column.
 */
function bodyRow(line: string, tone: RowTone, indent: string, width: number, look: SectionLook): string {
  const { palette, tints } = look
  switch (tone) {
    case 'plain':
      return `${indent}${line}`
    case 'dim':
      return `${indent}${palette.dim(line)}`
    case 'thought':
      return `${indent}${palette.dim(palette.italic(line))}`
    case 'added':
    case 'removed': {
      const paint = tone === 'added' ? palette.success : palette.error
      const tint = tints === undefined ? undefined : tone === 'added' ? tints.added : tints.removed
      if (tint === undefined) return `${indent}${paint(line)}`
      return `${indent}${tint(cell(paint(line), Math.max(1, width - visibleWidth(indent))))}`
    }
    /* v8 ignore next 2 -- closed-union exhaustiveness guard */
    default:
      return assertNever(tone, 'tui reader row tone')
  }
}

/**
 * One section's rows as the panel draws them: the prompt band, or a header
 * and the section's rows wrapped under it, every row behind the gutter that
 * carries the conversation walk's `┃` while the reader holds the section.
 * Never folded, because folding is a decision the transcript makes and this
 * is where the rest of the text is. How many rows come back depends on the
 * text and the width alone, never on the palette, the bands, or whether the
 * section is held.
 * @param block - the block the section belongs to.
 * @param part - the section.
 * @param width - the panel's columns, the gutter included.
 * @param look - the palette, the bands, the highlighter, and whether the reader holds the section.
 * @param header - the section's header row, unused for a prompt.
 * @returns the rows.
 */
function drawSection(block: SectionSource, part: SectionPart, width: number, look: SectionLook, header: string): string[] {
  const content = Math.max(1, width - visibleWidth(GUTTER))
  let rows: string[]
  if (block.blockKind === 'user') {
    rows = promptRows(part.rows, content, look)
  } else {
    const indent = part.kind === 'result' ? `${RESULT_INDENT}${BODY_INDENT}` : BODY_INDENT
    const room = Math.max(1, content - visibleWidth(indent))
    if (block.blockKind === 'assistant' && part.kind === 'reply') {
      rows = [header, ...replyRows(part.rows, room, look).map(line => `${indent}${line}`)]
    } else {
      const source = bodySource(block, part)
      const highlighted = paintCodeRows(source.rows, source.code, look.highlight)
      const output = source.shellOutput === true ? source.rows.map(() => true) : undefined
      const painted = paintJsonRows(highlighted, source.json, output, look.palette)
      // The tone is read from the plain row, which `painted` aligns with by index.
      rows = [header, ...painted.flatMap((row, index) => {
        const tone = rowTone(block, part, source.rows[index] as string)
        return wrapTextWithAnsi(row, room).map(line => bodyRow(line, tone, indent, content, look))
      })]
    }
  }
  const gutter = look.held ? look.palette.accent(HELD_GUTTER) : GUTTER
  return rows.map(row => `${gutter}${row}`)
}

/** One section as it was last drawn, with everything its rows were drawn from. */
interface DrawnSection {
  width: number
  kind: SectionPart['kind']
  look: SectionLook
  highlightRevision: number | undefined
  header: string
  rows: readonly string[]
  code: readonly (CodeSpan | undefined)[] | undefined
  json: readonly (JsonRowStyle | undefined)[] | undefined
  shellOutput: boolean | undefined
  lines: string[]
}

/** A measured section keeps its row count, not the expanded rows themselves. */
interface MeasuredSection {
  width: number
  kind: SectionPart['kind']
  rows: readonly string[]
  code: readonly (CodeSpan | undefined)[] | undefined
  json: readonly (JsonRowStyle | undefined)[] | undefined
  shellOutput: boolean | undefined
  count: number
}

/** The reusable measurements and most recent drawing of one section. */
interface SectionRowsCache {
  measured?: MeasuredSection | undefined
  drawn?: DrawnSection | undefined
}

/**
 * Measurement keeps row counts instead of expanded output. Drawn rows use a
 * bounded LRU, so reading a long turn does not retain a second full rendering.
 */
const MAX_CACHED_DRAWN_ROWS = 4096
const MAX_CACHED_DRAWN_SECTIONS = 256

/**
 * Whether two lists hold the same entries in the same order.
 * @param left - one list.
 * @param right - the other.
 * @returns true when every entry is identical to its counterpart.
 */
function sameEntries<T>(left: readonly T[] | undefined, right: readonly T[] | undefined): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined || left.length !== right.length) return false
  return left.every((entry, index) => entry === right[index])
}

/**
 * Per-instance cache of section row-count measurements and a bounded LRU of
 * drawn section rows. Pass one instance to each reader surface so independent
 * surfaces neither share mutable state nor evict each other's drawings.
 */
export class ReaderCache {
  /** Each block's measurements, indexed by its part number. */
  private sectionRowsCaches = new WeakMap<SectionSource, Map<number, SectionRowsCache>>()

  /** A bounded LRU; values contain no reference to their source block. */
  private readonly drawnSections = new Map<DrawnSection, SectionRowsCache>()
  private cachedDrawnRows = 0

  /**
   * Drop every cached section measurement and drawn row.
   */
  clear(): void {
    this.sectionRowsCaches = new WeakMap()
    this.drawnSections.clear()
    this.cachedDrawnRows = 0
  }

  /**
   * The cache for one section of a block.
   * @param block - the transcript block.
   * @param part - the section's index in the block.
   * @returns the cache, creating it when this section has not been read before.
   */
  private sectionRowsCache(block: SectionSource, part: number): SectionRowsCache {
    let parts = this.sectionRowsCaches.get(block)
    if (parts === undefined) {
      parts = new Map()
      this.sectionRowsCaches.set(block, parts)
    }
    let cache = parts.get(part)
    if (cache === undefined) {
      cache = {}
      parts.set(part, cache)
    }
    return cache
  }

  /**
   * Remove one section's rendered rows from this cache's LRU.
   * @param cache - the section cache whose drawn entry should be removed.
   */
  private forgetDrawn(cache: SectionRowsCache): void {
    const drawn = cache.drawn
    if (drawn === undefined) return
    this.drawnSections.delete(drawn)
    this.cachedDrawnRows -= drawn.lines.length
    cache.drawn = undefined
  }

  /**
   * Retain one drawn section within both LRU limits.
   * @param cache - the section cache that owns the drawing.
   * @param drawn - the newly rendered section entry.
   */
  private rememberDrawn(cache: SectionRowsCache, drawn: DrawnSection): void {
    this.forgetDrawn(cache)
    if (drawn.lines.length > MAX_CACHED_DRAWN_ROWS) return
    cache.drawn = drawn
    this.drawnSections.set(drawn, cache)
    this.cachedDrawnRows += drawn.lines.length
    while (this.drawnSections.size > MAX_CACHED_DRAWN_SECTIONS || this.cachedDrawnRows > MAX_CACHED_DRAWN_ROWS) {
      for (const [expired, owner] of this.drawnSections) {
        this.drawnSections.delete(expired)
        this.cachedDrawnRows -= expired.lines.length
        owner.drawn = undefined
        break
      }
    }
  }

  /**
   * Measure a section and retain only the row count needed by geometry.
   * @param cursor - the section to measure.
   * @param blocks - the navigable blocks.
   * @param width - the panel's columns, gutter included.
   * @returns the section's row count, or 0 when the transcript no longer carries it.
   */
  sectionRowCount(cursor: TranscriptCursor, blocks: readonly SectionSource[], width: number): number {
    const found = sectionAt(cursor, blocks)
    if (found === undefined) return 0
    const { block, part } = found
    const cache = this.sectionRowsCache(block, cursor.part)
    const known = cache.measured
    if (
      known !== undefined
      && known.width === width
      && known.kind === part.kind
      && sameEntries(known.rows, part.rows)
      && sameEntries(known.code, part.code)
      && sameEntries(known.json, part.json)
      && known.shellOutput === part.shellOutput
    ) return known.count
    const lines = drawSection(block, part, width, { palette: MEASURING, held: false }, '')
    cache.measured = {
      width, kind: part.kind, rows: part.rows, code: part.code, json: part.json, shellOutput: part.shellOutput, count: lines.length,
    }
    return lines.length
  }

  /**
   * Draw one section, reusing cached rows when its content and presentation match.
   * @param cursor - the section to draw.
   * @param blocks - the current navigable blocks.
   * @param width - the panel's columns, gutter included.
   * @param look - the palette, tint, highlighter, and held section.
   * @returns its drawn rows, or none when the transcript no longer carries it.
   */
  sectionRows(cursor: TranscriptCursor, blocks: readonly SectionSource[], width: number, look: SectionLook): readonly string[] {
    const found = sectionAt(cursor, blocks)
    if (found === undefined) return []
    const { block, part } = found
    const header = block.blockKind === 'user' ? '' : headerRow(block, part, Math.max(1, width - visibleWidth(GUTTER)), look)
    const cache = this.sectionRowsCache(block, cursor.part)
    const known = cache.drawn
    if (
      known !== undefined
      && known.width === width
      && known.kind === part.kind
      && known.header === header
      && known.look.palette === look.palette
      && known.look.tints === look.tints
      && known.look.highlight === look.highlight
      && known.highlightRevision === look.highlight?.revision
      && known.look.held === look.held
      && sameEntries(known.rows, part.rows)
      && sameEntries(known.code, part.code)
      && sameEntries(known.json, part.json)
      && known.shellOutput === part.shellOutput
    ) {
      this.drawnSections.delete(known)
      this.drawnSections.set(known, cache)
      return known.lines
    }
    const lines = drawSection(block, part, width, look, header)
    this.rememberDrawn(cache, {
      width,
      kind: part.kind,
      look,
      highlightRevision: look.highlight?.revision,
      header,
      rows: part.rows,
      code: part.code,
      json: part.json,
      shellOutput: part.shellOutput,
      lines,
    })
    return lines
  }
}

/**
 * Measure the turn panel, which is what the scroll keys move over.
 * @param group - the turn the panel shows.
 * @param blocks - the navigable blocks.
 * @param width - the panel's columns.
 * @param cache - optional cache retaining section measurements; defaults to a call-local cache.
 * @returns where each section's first row lands and how many rows the panel
 * has, a blank row between each two sections.
 */
export function measurePane(group: TurnGroup, blocks: readonly SectionSource[], width: number, cache?: ReaderCache): PaneMeasure {
  const activeCache = cache ?? new ReaderCache()
  const headers: number[] = []
  let total = 0
  const last = group.sections.length - 1
  for (const [index, section] of group.sections.entries()) {
    headers.push(total)
    const count = activeCache.sectionRowCount(section, blocks, width)
    total += index === last || count === 0 ? count : count + 1
  }
  return { headers, total }
}

/**
 * How the reader's body splits one terminal: the turn list and the held turn
 * beside it, or — on a terminal too narrow for two panels — whichever one the
 * keyboard is in.
 * @param width - the terminal's columns.
 * @param rows - the rows the reader draws.
 * @param state - where the reader is, which decides the single narrow panel.
 * @param minColumns - columns the reader needs before it draws both panels.
 * @returns the panel widths, the body rows, and whether the frame fits at all.
 */
export function readerGeometry(width: number, rows: number, state: ReaderState, minColumns: number): ReaderGeometry {
  const base = { body: Math.max(0, rows - CHROME_ROWS), tiny: false, measure: EMPTY_MEASURE }
  if (width < READER_MIN_WIDTH || rows < READER_MIN_ROWS) return { ...base, list: 0, pane: 0, tiny: true }
  if (width < minColumns) {
    // The query line narrows the list, so it is the list that stays drawn.
    return state.column === 'pane'
      ? { ...base, list: 0, pane: width - COLUMN_MARGIN - CLOSE_MARGIN }
      : { ...base, list: width - COLUMN_MARGIN - CLOSE_MARGIN, pane: 0 }
  }
  const list = clamp(Math.floor(width * LIST_SHARE), LIST_MIN_WIDTH, LIST_MAX_WIDTH)
  return { ...base, list, pane: width - list - 2 * COLUMN_MARGIN - CLOSE_MARGIN }
}

/**
 * The reader's geometry over the transcript it is showing, with the turn panel
 * measured at the width that geometry gives it.
 * @param state - where the reader is.
 * @param groups - the turns the list names.
 * @param blocks - the navigable blocks.
 * @param width - the terminal's columns.
 * @param rows - the rows the reader draws.
 * @param minColumns - columns the reader needs before it draws both panels.
 * @param cache - optional cache retaining section measurements; defaults to a call-local cache.
 * @returns the geometry, with its panel measure filled in.
 */
export function readerGeometryFor(
  state: ReaderState,
  groups: readonly TurnGroup[],
  blocks: readonly SectionSource[],
  width: number,
  rows: number,
  minColumns: number,
  cache?: ReaderCache,
): ReaderGeometry {
  const layout = readerGeometry(width, rows, state, minColumns)
  const group = readerTurn(state, groups)
  if (group === undefined || layout.pane === 0) return layout
  return { ...layout, measure: measurePane(group, blocks, layout.pane, cache) }
}

/** One row of the turn list: a turn, or one section of the turn being read. */
export type OutlineRow =
  /** A turn, named by its number and its prompt. */
  | { kind: 'turn'; group: TurnGroup; open: boolean }
  /** A section of the turn being read, named the way the panel heads it. */
  | { kind: 'section'; cursor: TranscriptCursor; held: boolean }

/**
 * The rows the turn list draws: every turn, with the sections of the one being
 * read listed under it. Only that turn opens, so the list stays a timeline a
 * long session can still be walked through, and the sections of another turn
 * are one step away rather than behind a key of their own.
 * @param state - where the reader is.
 * @param groups - the turns the list names.
 * @returns the rows in drawing order, each marked when the cursor holds it.
 */
export function readerOutline(state: ReaderState, groups: readonly TurnGroup[]): OutlineRow[] {
  const held = groupIndex(state, groups)
  return groups.flatMap((group, index) => {
    const turn: OutlineRow = { kind: 'turn', group, open: index === held }
    if (index !== held) return [turn]
    return [turn, ...group.sections.map((cursor): OutlineRow => ({
      kind: 'section',
      cursor,
      held: sameSection(cursor, state.cursor),
    }))]
  })
}

/**
 * Every section of every listed turn, in reading order, which is what the
 * list's own `Up` and `Down` step along.
 * @param groups - the turns the list names.
 * @returns one cursor per section.
 */
function allSections(groups: readonly TurnGroup[]): TranscriptCursor[] {
  return groups.flatMap(group => [...group.sections])
}

/**
 * The largest first visible panel row; 0 while the whole turn fits at once.
 * @param geometry - the reader's geometry.
 * @returns the row the scroll stops at.
 */
function maxOffset(geometry: ReaderGeometry): number {
  return Math.max(0, geometry.measure.total - geometry.body)
}

/**
 * Where the panel scrolls to put one section's first row on its first row.
 * @param index - the section, by position in its turn.
 * @param geometry - the reader's geometry.
 * @returns the offset.
 */
function showSection(index: number, geometry: ReaderGeometry): number {
  return Math.min(geometry.measure.headers[index] ?? 0, maxOffset(geometry))
}

/**
 * Where one movement target lands along a list.
 * @param to - which way the key steps.
 * @param index - where the selection sits now.
 * @param count - how many entries the list has; at least 1.
 * @returns the index to select.
 */
function targetIndex(to: MoveTarget, index: number, count: number): number {
  switch (to) {
    case 'previous':
      return clamp(index - 1, 0, count - 1)
    case 'next':
      return clamp(index + 1, 0, count - 1)
    case 'first':
      return 0
    case 'last':
      return count - 1
    /* v8 ignore next 2 -- closed-union exhaustiveness guard */
    default:
      return assertNever(to, 'tui reader move target')
  }
}

/**
 * The panel measure of one turn, which is the geometry's own while the cursor
 * stays in the turn it was measured for and a fresh one once it crosses into
 * another.
 * @param group - the turn to measure.
 * @param held - the turn the geometry was measured for.
 * @param geometry - the reader's geometry.
 * @param blocks - the navigable blocks.
 * @param cache - cache retaining section measurements.
 * @returns where each of that turn's sections starts.
 */
function measureOf(
  group: TurnGroup,
  held: TurnGroup | undefined,
  geometry: ReaderGeometry,
  blocks: readonly SectionSource[],
  cache: ReaderCache,
): PaneMeasure {
  if (group === held) return geometry.measure
  return geometry.pane === 0 ? EMPTY_MEASURE : measurePane(group, blocks, geometry.pane, cache)
}

/**
 * Put the reader on one section, with the panel scrolled to its first row.
 * @param state - where the reader is.
 * @param cursor - the section to read.
 * @param groups - the turns the list names.
 * @param geometry - the reader's geometry.
 * @param blocks - the navigable blocks.
 * @param cache - cache retaining section measurements.
 * @returns the state on that section.
 */
function readSection(
  state: ReaderState,
  cursor: TranscriptCursor,
  groups: readonly TurnGroup[],
  geometry: ReaderGeometry,
  blocks: readonly SectionSource[],
  cache: ReaderCache,
): ReaderState {
  const held = readerTurn(state, groups)
  const next = groups[turnIndexOf(cursor, groups)]
  /* v8 ignore next -- every cursor the list steps to comes from a listed turn */
  if (next === undefined) return state
  const measure = measureOf(next, held, geometry, blocks, cache)
  const index = next.sections.findIndex(section => sameSection(section, cursor))
  /* v8 ignore next -- the cursor came from this turn's own sections, so the measure has its row */
  const header = measure.headers[index] ?? 0
  return { ...state, cursor, offset: Math.min(header, Math.max(0, measure.total - geometry.body)) }
}

/**
 * The state without its query.
 * @param state - where the reader is.
 * @returns the same state with the list naming every turn again.
 */
function withoutQuery(state: ReaderState): ReaderState {
  return { cursor: state.cursor, column: state.column, offset: state.offset }
}

/**
 * Scroll the turn panel, and read the cursor off the row it landed on: the
 * section the top row belongs to is the one the transcript resumes at.
 * @param state - where the reader is.
 * @param offset - the first visible panel row, already clamped.
 * @param groups - the turns the list names.
 * @param geometry - the reader's geometry.
 * @returns the state at that row.
 */
function readAt(state: ReaderState, offset: number, groups: readonly TurnGroup[], geometry: ReaderGeometry): ReaderState {
  const group = readerTurn(state, groups)
  // No section starting at or above the row leaves the index at -1, which
  // names no section the same way a turn the list does not carry names none.
  const index = geometry.measure.headers.findLastIndex(header => header <= offset)
  const cursor = group?.sections[index]
  return cursor === undefined ? { ...state, offset } : { ...state, cursor, offset }
}

/**
 * Put the reader on one turn, at its first section.
 * @param state - where the reader is.
 * @param index - the turn, by position in the listed turns.
 * @param groups - the turns the list names.
 * @returns the state on that turn, scrolled to its top.
 */
function selectTurn(state: ReaderState, index: number, groups: readonly TurnGroup[]): ReaderState {
  const cursor = cursorAt(groups, index, 0)
  /* v8 ignore next -- the caller refuses an empty list first */
  if (cursor === undefined) return state
  return { ...state, cursor, offset: 0 }
}

/**
 * Answer `Escape` on the query line: clear the query, then close the line and
 * list every turn again. From either panel the key closes the reader instead,
 * which {@link readerClosesOnEscape} reports.
 * @param state - where the reader is.
 * @returns the state after one step of the chain.
 */
function escapeStep(state: ReaderState): ReaderState {
  if (state.query !== undefined && state.query !== '') return { ...state, query: '' }
  return withoutQuery({ ...state, column: 'list' })
}

/**
 * Whether `Escape` closes the reader rather than stepping the query chain.
 * @param state - where the reader is.
 * @returns true from either panel; the key leaves the reader from both, and
 * `Left` is the way back to the turn list.
 */
export function readerClosesOnEscape(state: ReaderState): boolean {
  return state.column !== 'filter'
}

/**
 * Apply one key press to the reader.
 * @param state - where the reader is.
 * @param intent - what the key meant.
 * @param groups - the turns the list names, already narrowed by the query.
 * @param geometry - the reader's geometry, with the turn panel measured.
 * @param blocks - the navigable blocks, for the panel rows of a turn the
 * geometry was not measured for, which is what the list crossing a turn
 * boundary lands on.
 * @param cache - optional cache retaining section measurements; defaults to a call-local cache.
 * @returns the state after the press; the state itself when nothing moves.
 */
export function reduceReader(
  state: ReaderState,
  intent: ReaderIntent,
  groups: readonly TurnGroup[],
  geometry: ReaderGeometry,
  blocks: readonly SectionSource[],
  cache?: ReaderCache,
): ReaderState {
  switch (intent.kind) {
    case 'section': {
      const sections = allSections(groups)
      const at = sections.findIndex(section => sameSection(section, state.cursor))
      const cursor = sections[targetIndex(intent.to, Math.max(0, at), sections.length)]
      return cursor === undefined ? state : readSection(state, cursor, groups, geometry, blocks, cache ?? new ReaderCache())
    }
    case 'turn':
      return groups.length === 0
        ? state
        : selectTurn(state, clamp(groupIndex(state, groups) + intent.step, 0, groups.length - 1), groups)
    case 'scroll':
      return readAt(state, targetIndex(intent.to, state.offset, maxOffset(geometry) + 1), groups, geometry)
    case 'page':
      return readAt(state, clamp(state.offset + intent.step * Math.max(1, geometry.body - 1), 0, maxOffset(geometry)), groups, geometry)
    case 'column':
      return { ...state, column: intent.to }
    case 'filter':
      return { ...state, column: 'filter', query: state.query ?? '' }
    case 'query':
      return { ...state, query: `${state.query ?? ''}${intent.text}` }
    case 'erase':
      return { ...state, query: intent.all ? '' : (state.query ?? '').slice(0, -1) }
    case 'commit':
      return { ...state, column: 'list' }
    case 'escape':
      return escapeStep(state)
    case 'anchor':
      return anchorOffset(state, groups, geometry)
    /* v8 ignore next 2 -- closed-union exhaustiveness guard */
    default:
      return assertNever(intent, 'tui reader intent')
  }
}

/**
 * Put the section being read back in view after a resize rewrapped the panel
 * under it: the reader re-anchors on the section itself, never on a row
 * number, so a narrower terminal does not lose the user's place.
 * @param state - where the reader is.
 * @param groups - the turns the list names.
 * @param geometry - the reader's geometry after the change.
 * @returns the state with its offset settled.
 */
function anchorOffset(state: ReaderState, groups: readonly TurnGroup[], geometry: ReaderGeometry): ReaderState {
  const group = readerTurn(state, groups)
  if (group === undefined) return state
  return { ...state, offset: showSection(sectionIndex(state, group), geometry) }
}

/**
 * Narrow the turns to the ones a query matches, keeping the conversation's
 * own order: the list is a timeline, so it is filtered rather than ranked.
 * @param groups - every turn of the transcript.
 * @param blocks - the navigable blocks, for the text inside each turn.
 * @param query - what the user typed; an empty query keeps every turn.
 * @returns the turns to name.
 */
export function filterTurns(
  groups: readonly TurnGroup[],
  blocks: readonly SectionSource[],
  query: string | undefined,
): readonly TurnGroup[] {
  if (query === undefined || query === '') return groups
  const text = (group: TurnGroup): string => [
    group.label,
    ...group.sections.map(cursor => sectionAt(cursor, blocks)?.part.rows.join(' ') ?? ''),
  ].join(' ')
  const matched = new Set(fuzzyFilter([...groups], query, text))
  return groups.filter(group => matched.has(group))
}

/**
 * What one turn contributed, as the list reports it at a glance.
 * @param markers - the turn's counts and flags.
 * @returns the marker strip, empty for a turn that contributed none of them.
 */
function markerStrip(markers: TurnMarkers): string {
  const marks: string[] = []
  if (markers.context > 0) marks.push(`⬡${String(markers.context)}`)
  if (markers.reasoning) marks.push('✻')
  if (markers.reply) marks.push('¶')
  if (markers.tools > 0) marks.push(`◆${String(markers.tools)}`)
  return marks.join('')
}

/** How the turn list is drawn. */
interface ListLook {
  /** Whether the list itself has the keyboard, which draws its selection bold. */
  focused: boolean
  /** The palette the rows are styled with. */
  palette: Palette
  /** The list's columns. */
  width: number
  /** Columns every turn number is right-aligned in, so the prompts line up. */
  digits: number
}

/**
 * Paint one list row by whether it is the selection.
 * @param text - the row's text.
 * @param selected - whether it is the open turn or the held section.
 * @param look - the list's focus and palette.
 * @returns the row accented for the selection, bold only while the list has
 * the keyboard, and recessed otherwise.
 */
function listPaint(text: string, selected: boolean, look: ListLook): string {
  const { palette, focused } = look
  if (!selected) return palette.dim(text)
  return focused ? palette.bold(palette.accent(text)) : palette.accent(text)
}

/**
 * One turn row of the list: `❯` on the turn being read, the turn number, its
 * prompt, and right-aligned what the turn contributed.
 * @param group - the turn.
 * @param open - whether this is the turn being read, whose sections follow it.
 * @param look - the list's focus, palette, width, and number column.
 * @returns the row, exactly `look.width` columns.
 */
function turnRow(group: TurnGroup, open: boolean, look: ListLook): string {
  const marks = markerStrip(group.markers)
  // One column always parts the prompt from the markers, so a cut prompt
  // never runs into them.
  const room = Math.max(1, look.width - visibleWidth(marks) - (marks === '' ? 0 : 1))
  const lead = `${open ? PROMPT_GLYPH : ' '} ${String(group.turn).padStart(look.digits)}  `
  const text = truncateToWidth(listPaint(`${lead}${group.label}`, open, look), room, ELLIPSIS)
  return cell(`${text}${' '.repeat(Math.max(0, look.width - visibleWidth(text) - visibleWidth(marks)))}${look.palette.dim(marks)}`, look.width)
}

/**
 * One section row of the list: `▸` on the section the reader holds, then the
 * glyph and the name its header in the panel carries.
 * @param cursor - the section.
 * @param blocks - the navigable blocks.
 * @param held - whether the cursor holds it.
 * @param look - the list's focus, palette, and width.
 * @returns the row, exactly `look.width` columns.
 */
function outlineSectionRow(cursor: TranscriptCursor, blocks: readonly SectionSource[], held: boolean, look: ListLook): string {
  const found = sectionAt(cursor, blocks)
  const label = found === undefined ? '' : `${sectionGlyph(found.block, found.part)} ${sectionName(found.block, found.part)}`
  return cell(listPaint(`  ${held ? LIST_MARK : ' '} ${label}`, held, look), look.width)
}

/**
 * The turn list's rows, windowed so the row the cursor holds is always drawn.
 * @param rows - the outline the list draws.
 * @param blocks - the navigable blocks, for each section's own label.
 * @param look - the list's focus, palette, width, and number column.
 * @param body - the rows the body has.
 * @returns the rows to draw, oldest first.
 */
function listColumn(rows: readonly OutlineRow[], blocks: readonly SectionSource[], look: ListLook, body: number): string[] {
  const cursor = rows.findIndex(row => row.kind === 'section' && row.held)
  const start = clamp(Math.max(0, cursor) - Math.floor(Math.max(0, body - 1) / 2), 0, Math.max(0, rows.length - body))
  return rows.slice(start, start + body).map(row => row.kind === 'turn'
    ? turnRow(row.group, row.open, look)
    : outlineSectionRow(row.cursor, blocks, row.held, look))
}

/**
 * The turn panel's rows in view: the sections of the held turn that reach
 * the scroll window, in reading order, the prompt on its band and every other
 * section under its own header, with a reveal in flight floating out the rows
 * it covers. Sections outside the window are not drawn.
 * @param group - the turn the panel shows.
 * @param blocks - the navigable blocks.
 * @param state - where the reader is: the section it holds and the first visible row.
 * @param render - the palette, the bands, and the reveal.
 * @param geometry - the panel's columns and rows, and where each section starts.
 * @param cache - cache retaining drawn section rows.
 * @returns at most `geometry.body` rows, from the first visible one.
 */
function paneColumn(
  group: TurnGroup,
  blocks: readonly SectionSource[],
  state: ReaderState,
  render: ReaderRender,
  geometry: ReaderGeometry,
  cache: ReaderCache,
): string[] {
  const { palette, tints, reveal, highlight } = render
  const { headers, total } = geometry.measure
  const top = state.offset
  const bottom = top + geometry.body
  const rows: string[] = []
  for (const [index, section] of group.sections.entries()) {
    const start = headers[index] as number
    const end = headers[index + 1] ?? total
    if (end <= top) continue
    if (start >= bottom) break
    const held = sameSection(section, state.cursor)
    const drawn = cache.sectionRows(section, blocks, geometry.pane, { palette, tints, highlight, held })
    const spaced = index === group.sections.length - 1 || drawn.length === 0 ? drawn : [...drawn, '']
    const shown = spaced.slice(Math.max(0, top - start), bottom - start)
    const covered = reveal !== undefined && (reveal.section === undefined || sameSection(section, reveal.section))
    rows.push(...covered ? recolorLines(shown, reveal.age, reveal.style) : shown)
  }
  return rows
}

/** One column of the reader's body: the turn list, or the turn beside it. */
interface BodyColumn {
  /** The column's rows, before the body height clips them. */
  rows: readonly string[]
  /** The columns it takes. */
  width: number
}

/**
 * Assemble one body row from the columns that are drawn.
 * @param columns - the columns in drawing order.
 * @param row - which of their rows to draw.
 * @param palette - the palette the borders are styled with.
 * @returns the row, exactly as wide as the frame.
 */
function frameRow(columns: readonly BodyColumn[], row: number, palette: Palette): string {
  // The border between the two panels is recessed, so the turn reads as one page.
  const inner = columns.map(column => cell(column.rows[row] ?? '', column.width)).join(`${palette.dim(SIDE)} `)
  // Every cell is exactly its column's width, and {@link readerGeometry} sizes
  // the columns so they and the borders fill the terminal's width exactly, so the row is
  // not measured again.
  return `${palette.accent(SIDE)} ${inner} ${palette.accent(SIDE)}`
}

/**
 * What the legend rule says on its left: the query line while one is open, or
 * the keys the panel holding the keyboard answers.
 * @param state - where the reader is.
 * @param palette - the palette the text is styled with.
 * @param room - the columns the rule leaves its legend.
 * @returns the styled text.
 */
function legendText(state: ReaderState, palette: Palette, room: number): string {
  if (state.column === 'filter') return palette.accent(truncateToWidth(`/ ${state.query ?? ''}`, Math.max(1, room), ELLIPSIS))
  return paintKeys(palette, fitLegend(READER_HINTS[state.column], room))
}

/**
 * Where one entry sits in the list it belongs to, as both the top rule and
 * the legend readout state it: the 1-based position, and 0 for a list with no
 * entry to be at. A turn's own number is not its position — the blocks before
 * the first prompt are a turn of the list too — so the position is what every
 * count in the frame is built from.
 * @param index - the entry's index into the list.
 * @param count - how many entries the list has.
 * @returns the position.
 */
function place(index: number, count: number): number {
  return Math.min(index + 1, count)
}

/**
 * What the legend rule reports on its right: how far the read has come, or
 * how much of the transcript a query still holds.
 * @param state - where the reader is.
 * @param groups - the turns the list names.
 * @param geometry - the reader's geometry.
 * @param totalTurns - the turns the transcript has before the query.
 * @returns the readout.
 */
function readout(state: ReaderState, groups: readonly TurnGroup[], geometry: ReaderGeometry, totalTurns: number): string {
  if (state.query !== undefined && state.query !== '') {
    return `${String(groups.length)}/${String(totalTurns)} turns`
  }
  const index = groupIndex(state, groups)
  // A body drawing the list alone has no panel to report a row of, which is
  // what `0/0` says rather than claiming the first row of nothing.
  const rowsShown = Math.min(state.offset + 1, geometry.measure.total)
  return [
    `turn ${String(place(index, groups.length))}/${String(groups.length)}`,
    `row ${String(rowsShown)}/${String(geometry.measure.total)}`,
  ].join(' · ')
}

/**
 * Draw the reader.
 * @param state - where the reader is.
 * @param groups - the turns the list names, already narrowed by the query.
 * @param render - the palette, the blocks, the geometry inputs, the turn
 * total, and the bands and reveal the turn panel is drawn with.
 * @param measured - the geometry {@link readerGeometryFor} already returned
 * for this state, groups, and render; measured afresh when omitted.
 * @param cache - optional cache retaining section measurements and drawn rows; defaults to a call-local cache.
 * @returns exactly `render.rows` lines, none wider than `render.width`.
 */
export function readerRows(
  state: ReaderState,
  groups: readonly TurnGroup[],
  render: ReaderRender,
  measured?: ReaderGeometry,
  cache?: ReaderCache,
): string[] {
  const { palette, blocks, width, totalTurns } = render
  const rows = Math.max(1, render.rows)
  const activeCache = cache ?? new ReaderCache()
  const geometry = measured ?? readerGeometryFor(state, groups, blocks, width, rows, render.minColumns, activeCache)
  if (geometry.tiny) {
    const lines = Array.from({ length: rows }, () => '')
    lines[0] = truncateToWidth(palette.dim(TOO_SMALL), Math.max(1, width), ELLIPSIS)
    return lines
  }
  const selected = groupIndex(state, groups)
  const group = groups[selected]
  const columns: BodyColumn[] = []
  if (geometry.list > 0) {
    const look: ListLook = {
      focused: state.column !== 'pane',
      palette,
      width: geometry.list,
      digits: Math.max(1, ...groups.map(entry => String(entry.turn).length)),
    }
    columns.push({
      width: geometry.list,
      rows: groups.length === 0
        ? [palette.dim(`no turn matches "${state.query ?? ''}"`)]
        : listColumn(readerOutline(state, groups), blocks, look, geometry.body),
    })
  }
  if (geometry.pane > 0) {
    columns.push({
      width: geometry.pane,
      rows: group === undefined ? [] : paneColumn(group, blocks, state, render, geometry, activeCache),
    })
  }
  const body: string[] = []
  for (let row = 0; row < geometry.body; row += 1) body.push(frameRow(columns, row, palette))
  // The readout is reserved before the legend is chosen: how far the read has
  // come must not be what a narrow terminal drops.
  const report = readout(state, groups, geometry, totalTurns)
  const legendRoom = ruleRoom(width) - visibleWidth(report) - 1
  const prompt = group?.sections
    .map(section => blocks[section.block]?.parts()[section.part])
    .find(part => part?.kind === 'user')
  const pinned = geometry.pane > 0 && state.offset > 0 && prompt !== undefined
    ? pinnedPromptRow(palette, prompt.rows, width)
    : undefined
  return [
    pinned ?? topRule({
      chip: chip(palette, READER_CHIP),
      title: palette.bold(palette.accent(`turn ${String(place(selected, groups.length))} of ${String(groups.length)}`)),
      width,
      palette,
      tone: 'focus',
    }),
    ...body,
    legendRule({
      left: legendText(state, palette, legendRoom),
      right: palette.dim(report),
      width,
      palette,
      tone: 'focus',
    }),
    bottomRule({ width, palette, tone: 'focus' }),
  ]
}
