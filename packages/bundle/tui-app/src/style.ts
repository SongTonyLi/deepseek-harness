/**
 * The terminal palette: SGR open/close pairs behind named roles, so
 * components never emit raw escape codes. Colored roles draw from the theme
 * in force ({@link ./theme.ts}), Tokyo Night by default, as 24-bit color on a
 * terminal that declares truecolor and as the nearest xterm-256 index
 * otherwise; `/theme` recolors a running palette in place. A disabled palette
 * returns text unchanged for dumb terminals and captured output. The palette
 * also says whether the keys a surface names are clickable, because it is what
 * every surface draws a key chip with.
 * @module @deepseek-ai/dsh-tui-app/style
 */

import { visibleWidth, wrapTextWithAnsi, type EditorTheme, type MarkdownTheme, type SelectListTheme } from '@earendil-works/pi-tui'
import type { DiffMark } from './diff.ts'
import { rewriteSelectListPrefix } from './markers.ts'
import { DEFAULT_THEME, resolveTheme, swatchOpen, type Hue, type PaletteDepth, type ThemeRole, type ThemeSelection } from './theme.ts'

/** One styling function: wraps `text` in an SGR pair, or returns it verbatim. */
export type Style = (text: string) => string

export type { Hue, PaletteDepth }

/** Semantic roles the terminal surface draws with. */
export interface Palette {
  /** Recessed secondary text. */
  dim: Style
  bold: Style
  italic: Style
  underline: Style
  /** Scratched-out text, used for completed todo content. */
  strikethrough: Style
  /** Brand and focus color; blue in the default theme. */
  accent: Style
  /** Heading and list-marker color; orange in the default theme. */
  heading: Style
  /** Links, inline code, and secondary status facts; magenta in the default theme. */
  link: Style
  /** Green in the default theme. */
  success: Style
  /** Yellow in the default theme. */
  warning: Style
  /** Red in the default theme. */
  error: Style
  /** Name of a tool a call runs; cyan in the default theme. */
  tool: Style
  /** Subject of a tool call: the path, command, or query it acts on; teal in the default theme. */
  subject: Style
  /** Name of the model a session talks to; purple in the default theme. */
  model: Style
  /** Inverted foreground/background, used for the selected row. */
  inverse: Style
  /**
   * A background tint behind the user's own prompt rows; only the
   * background changes, so every foreground role nests inside it.
   */
  band: Style
  /**
   * A tint closer to the terminal background than {@link Palette.band},
   * behind a prompt steered or injected into a running turn.
   */
  injectedBand: Style
  /** The background tint filling a row a diff adds; foreground roles nest inside it. */
  addedBand: Style
  /** The background tint filling a row a diff removes; foreground roles nest inside it. */
  removedBand: Style
  /** The `+` of an added row, light enough to read against {@link Palette.addedBand}. */
  addedSign: Style
  /** The `-` of a removed row, light enough to read against {@link Palette.removedBand}. */
  removedSign: Style
  /**
   * Every hue as a foreground, for an encoding whose colors only tell
   * categories apart, such as the cells of the context-usage grid; text with
   * a meaning draws with the role that names it.
   */
  readonly hue: Readonly<Record<Hue, Style>>
  /** Whether styling is active; false yields verbatim text from every role. */
  readonly enabled: boolean
  /**
   * Whether a click on a drawn key presses it: each key chip then carries the
   * zero-width mark the screens resolve a click against, and the application
   * turns the terminal's mouse reports on. Independent of {@link Palette.enabled},
   * so keys stay clickable without color.
   */
  readonly clickableKeys: boolean
  /**
   * The theme the colored roles draw with now.
   * @returns the selection last passed to {@link Palette.setTheme}, or the one the palette was built with.
   */
  theme(): ThemeSelection
  /**
   * Recolor every role and hue. Each role keeps its function identity, so
   * themes, components, and closures that captured a role draw the new color
   * from their next call; text already styled keeps the codes it was given.
   * @param selection - the theme to draw with.
   */
  setTheme(selection: ThemeSelection): void
  /**
   * A two-cell block in an arbitrary color, for showing a color before it is applied.
   * @param hex - a `#rrggbb` color.
   * @returns the painted block, or the block unstyled when the palette is disabled.
   */
  swatch(hex: string): string
  /**
   * Draw a role's resolved color as a swatch, including explicit indexed colors.
   * @param role - the active theme role to sample.
   * @returns the painted block, or the block unstyled when the palette is disabled.
   */
  roleSwatch(role: ThemeRole): string
}

const ESC = '\u001b['

/** SGR that resets the foreground, closing every foreground role and hue. */
const FOREGROUND_CLOSE = '39'

/** SGR that resets the background, closing every band. */
const BACKGROUND_CLOSE = '49'

/** SGR open/close code pairs of the roles that are not a color. */
const SGR: Record<'dim' | 'bold' | 'italic' | 'underline' | 'strikethrough' | 'inverse', readonly [open: string, close: string]> = {
  dim: ['2', '22'],
  bold: ['1', '22'],
  italic: ['3', '23'],
  underline: ['4', '24'],
  strikethrough: ['9', '29'],
  inverse: ['7', '27'],
}

/**
 * Whether the environment declares 24-bit color: `COLORTERM` of `truecolor` or `24bit`.
 * @param env - the process environment.
 * @returns true when `ESC[38;2;R;G;Bm` is understood.
 */
export function declaresTruecolor(env: NodeJS.ProcessEnv): boolean {
  const colorterm = (env.COLORTERM ?? '').toLowerCase()
  return colorterm === 'truecolor' || colorterm === '24bit'
}

/**
 * Decide how the palette encodes its hues.
 * @param env - the process environment.
 * @returns `truecolor` when the environment declares it, otherwise `ansi256`.
 */
export function paletteDepth(env: NodeJS.ProcessEnv): PaletteDepth {
  return declaresTruecolor(env) ? 'truecolor' : 'ansi256'
}

/** The swatch glyphs: two full blocks, about one square cell pair. */
const SWATCH = '██'

/**
 * Build the palette.
 * @param enabled - whether escape sequences are emitted; false makes every role the identity.
 * @param clickableKeys - whether key chips carry click marks; false by default.
 * @param depth - how colors are encoded; `ansi256` by default.
 * @param theme - the colors the roles start with; {@link DEFAULT_THEME} by default.
 * @returns the palette.
 */
export function createPalette(enabled: boolean, clickableKeys = false, depth: PaletteDepth = 'ansi256', theme: ThemeSelection = DEFAULT_THEME): Palette {
  let selection = theme
  let resolved = resolveTheme(selection, depth)
  const wrap = (open: () => string, close: string): Style =>
    enabled ? text => `${ESC}${open()}m${text}${ESC}${close}m` : text => text
  const role = (name: keyof typeof SGR): Style => wrap(() => SGR[name][0], SGR[name][1])
  const colored = (name: ThemeRole, close: string): Style => wrap(() => resolved.roles[name], close)
  const fg = (name: ThemeRole): Style => colored(name, FOREGROUND_CLOSE)
  const bg = (name: ThemeRole): Style => colored(name, BACKGROUND_CLOSE)
  const paint = (name: Hue): Style => wrap(() => resolved.hues[name], FOREGROUND_CLOSE)
  const hue: Record<Hue, Style> = {
    blue: paint('blue'),
    cyan: paint('cyan'),
    teal: paint('teal'),
    green: paint('green'),
    yellow: paint('yellow'),
    orange: paint('orange'),
    red: paint('red'),
    magenta: paint('magenta'),
    purple: paint('purple'),
  }
  return {
    dim: role('dim'),
    bold: role('bold'),
    italic: role('italic'),
    underline: role('underline'),
    strikethrough: role('strikethrough'),
    accent: fg('accent'),
    heading: fg('heading'),
    link: fg('link'),
    success: fg('success'),
    warning: fg('warning'),
    error: fg('error'),
    tool: fg('tool'),
    subject: fg('subject'),
    model: fg('model'),
    inverse: role('inverse'),
    band: bg('band'),
    injectedBand: bg('injectedBand'),
    addedBand: bg('addedBand'),
    removedBand: bg('removedBand'),
    addedSign: fg('addedSign'),
    removedSign: fg('removedSign'),
    hue,
    enabled,
    clickableKeys,
    theme: () => selection,
    setTheme: (next) => {
      selection = next
      resolved = resolveTheme(next, depth)
    },
    swatch: hex => enabled ? `${ESC}${swatchOpen(hex, depth)}m${SWATCH}${ESC}${FOREGROUND_CLOSE}m` : SWATCH,
    roleSwatch: role => enabled ? `${ESC}38${resolved.roles[role].slice(2)}m${SWATCH}${ESC}${FOREGROUND_CLOSE}m` : SWATCH,
  }
}

/**
 * Paint added and removed diff rows while leaving context and metadata rows
 * unchanged. `source` stays plain so syntax-colored rows can be classified.
 * @param rows - rows after optional syntax highlighting.
 * @param source - corresponding plain rows carrying the diff prefixes.
 * @param palette - active terminal palette.
 * @returns the rows with additions green and removals red.
 */
export function paintDiffRows(rows: readonly string[], source: readonly string[], palette: Palette): string[] {
  return rows.map((row, index) => {
    const plain = source[index]
    if (plain?.startsWith('+ ') === true) return palette.success(row)
    if (plain?.startsWith('- ') === true) return palette.error(row)
    return row
  })
}

/**
 * Lay one row on a background tint across the full width.
 * @param palette - the active palette.
 * @param row - the styled row, at most `width` columns.
 * @param width - the columns the band spans.
 * @param band - the tint; {@link Palette.band} by default.
 * @returns the row padded to `width` under the tint; the row unchanged, with
 * no padding, when the palette is disabled.
 */
export function bandRow(palette: Palette, row: string, width: number, band: Style = palette.band): string {
  return palette.enabled ? band(`${row}${' '.repeat(Math.max(0, width - visibleWidth(row)))}`) : row
}

/**
 * The `+` or `-` of a changed row, painted apart from the tint the row is
 * filled with. The sign sits in the plain row's own prefix - the file line
 * number, when the diff carries one, then the sign and a space - and syntax
 * colour starts after it, so the styled row opens with the same characters.
 * @param row - the styled row.
 * @param plain - the same row before any syntax colour.
 * @param mark - whether the row is an addition or a removal.
 * @param palette - the active palette.
 * @returns the row with its sign painted, or unchanged when the styled row
 * does not open with the plain prefix.
 */
function paintDiffSign(row: string, plain: string, mark: DiffMark, palette: Palette): string {
  const sign = mark === 'added' ? '+' : '-'
  const at = plain.indexOf(`${sign} `)
  if (at === -1 || !row.startsWith(plain.slice(0, at + 1))) return row
  const paint = mark === 'added' ? palette.addedSign : palette.removedSign
  return `${row.slice(0, at)}${paint(sign)}${row.slice(at + 1)}`
}

/**
 * Wrap rows to `width` and fill each changed row edge to edge with its own
 * background tint - green for an addition, red for a removal - so a run of
 * changes reads as one region without spending a column on a border. The `+`
 * and `-` are painted in their own lighter colour, apart from the fill, and a
 * wrapped continuation carries the tint with no sign of its own. Every
 * returned line is at most `width` columns, and every filled line is exactly
 * `width`; a disabled palette pads nothing and returns the rows as they are.
 * @param rows - the styled rows.
 * @param plain - the same rows before any syntax colour, which carry the signs.
 * @param marks - per row, whether it is an addition or a removal; undefined
 * for a row no tint fills.
 * @param width - the columns the rows fit.
 * @param palette - the active palette.
 * @returns the wrapped rows, the changed ones filled.
 */
export function bandDiffRows(
  rows: readonly string[],
  plain: readonly string[],
  marks: readonly (DiffMark | undefined)[],
  width: number,
  palette: Palette,
): string[] {
  const columns = Math.max(1, width)
  const out: string[] = []
  for (const [index, row] of rows.entries()) {
    const mark = marks[index]
    if (mark === undefined) {
      out.push(...wrapTextWithAnsi(row, columns))
      continue
    }
    const fill = mark === 'added' ? palette.addedBand : palette.removedBand
    const signed = paintDiffSign(row, plain[index] ?? '', mark, palette)
    for (const part of wrapTextWithAnsi(signed, columns)) {
      out.push(palette.enabled ? fill(`${part}${' '.repeat(Math.max(0, columns - visibleWidth(part)))}`) : part)
    }
  }
  return out
}

/**
 * Decide whether the terminal gets color: `NO_COLOR` (any non-empty value)
 * wins, then a non-empty non-zero `FORCE_COLOR`, then whether stdout is a TTY.
 * @param env - the process environment.
 * @param isTty - whether stdout is a terminal.
 * @returns true when SGR styling should be emitted.
 */
export function colorEnabled(env: NodeJS.ProcessEnv, isTty: boolean): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '' && env.FORCE_COLOR !== '0') return true
  return isTty
}

/** What a Markdown theme asks of a syntax highlighter. */
export interface CodeHighlighter {
  /** Advance when the same code may produce different rows; omit for immutable highlighters. */
  readonly revision?: number | undefined

  /**
   * Colour one fenced block, file row group, or shell command.
   * @param code - the block's source.
   * @param lang - the fence's info string, a file extension, or `shellscript`.
   * @returns one styled line per source line, or undefined to draw it plain.
   */
  lines(code: string, lang: string | undefined): string[] | undefined
}

/**
 * The Markdown theme derived from the palette.
 * @param palette - the active palette.
 * @param highlight - colours fenced code; omitted draws every block plain,
 * which is also what a block whose language has no grammar here draws as.
 * @returns a complete pi-tui Markdown theme.
 */
export function markdownTheme(palette: Palette, highlight?: CodeHighlighter): MarkdownTheme {
  return {
    highlightCode: (code, lang) => highlight?.lines(code, lang) ?? code.split('\n'),
    heading: text => palette.bold(palette.heading(text)),
    link: text => palette.underline(palette.link(text)),
    linkUrl: palette.dim,
    code: palette.link,
    codeBlock: text => text,
    codeBlockBorder: palette.dim,
    quote: text => palette.italic(palette.dim(text)),
    quoteBorder: palette.dim,
    hr: palette.dim,
    listBullet: palette.heading,
    bold: palette.bold,
    italic: palette.italic,
    strikethrough: palette.strikethrough,
    underline: palette.underline,
  }
}

/**
 * The select-list theme derived from the palette.
 * @param palette - the active palette.
 * @returns a complete pi-tui select-list theme.
 */
export function selectListTheme(palette: Palette): SelectListTheme {
  return {
    selectedPrefix: palette.accent,
    selectedText: text => rewriteSelectListPrefix(text, palette),
    description: palette.dim,
    scrollInfo: palette.dim,
    noMatch: palette.dim,
  }
}

/**
 * The editor theme derived from the palette.
 * @param palette - the active palette.
 * @returns a complete pi-tui editor theme.
 */
export function editorTheme(palette: Palette): EditorTheme {
  return { borderColor: palette.dim, selectList: selectListTheme(palette) }
}
