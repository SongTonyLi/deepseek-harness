/**
 * The `/plugins` picker: a list of bundles and a list of single plugins, each
 * row drawn with its on/off state, and the highlighted row explained below the
 * list with what it provides and what switching it does. `Enter` or `Space`
 * switches the highlighted row through the caller, which persists the change.
 * @module @deepseek-ai/dsh-tui-app/plugin-prompt
 */

import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import type { PluginRow, PluginTabs } from './catalog.ts'
import { paintKeys } from './key-chips.ts'
import { SELECTION_MARK } from './markers.ts'
import type { ModalPrompt } from './prompts.ts'
import type { Palette } from './style.ts'
import { describeFailure } from './transcript.ts'

/** Rows each list shows before scrolling. */
const MAX_VISIBLE = 8

/** The keys the picker answers, drawn under its heading. */
const HINT = '↑↓ move · Space or Enter turns on or off · Tab switches list · Esc closes'

/** Which list the picker shows. */
type TabName = keyof PluginTabs

/** The lists in drawing order with their headings. */
const TABS: readonly { readonly name: TabName; readonly label: string }[] = [
  { name: 'bundles', label: 'Bundles' },
  { name: 'plugins', label: 'Plugins' },
]

/** How the picker reads and changes the profile. */
export interface PluginSource {
  /** Read both lists again; called when the picker opens and after every switch. */
  load(): Promise<PluginTabs>
  /**
   * Switch one row to the state opposite its current one.
   * @returns the confirmation row; a failed change rejects.
   */
  switch(row: PluginRow): Promise<string>
}

/**
 * `/plugins`: settles with the confirmation row of every change made, in
 * order, so the caller can print them into the transcript.
 *
 * A change in flight keeps the picker open: `Esc` is ignored until it
 * settles, so no confirmation is lost. `withdraw` still closes it at once.
 */
export class PluginPrompt implements ModalPrompt<readonly string[]> {
  readonly settled: Promise<readonly string[]>
  private resolve!: (value: readonly string[]) => void
  private open = true
  private tabs: PluginTabs
  private tab: TabName = 'bundles'
  /** The highlighted index of each list. */
  private readonly index: Record<TabName, number> = { bundles: 0, plugins: 0 }
  /** The first visible index of each list. */
  private readonly offset: Record<TabName, number> = { bundles: 0, plugins: 0 }
  private busy: string | undefined
  private message: { readonly text: string; readonly tone: 'success' | 'error' } | undefined
  private readonly changes: string[] = []

  /**
   * @param palette - the palette the picker draws with.
   * @param tabs - the rows read when the picker opened.
   * @param source - reads the lists again and switches rows.
   */
  constructor(
    private readonly palette: Palette,
    tabs: PluginTabs,
    private readonly source: PluginSource,
  ) {
    this.tabs = tabs
    this.settled = new Promise((resolve) => { this.resolve = resolve })
    if (tabs.bundles.length === 0 && tabs.plugins.length > 0) this.tab = 'plugins'
  }

  withdraw(): void {
    this.settle()
  }

  private settle(): void {
    if (!this.open) return
    this.open = false
    this.resolve(this.changes)
  }

  private rows(): readonly PluginRow[] {
    return this.tabs[this.tab]
  }

  private held(): PluginRow | undefined {
    return this.rows()[this.index[this.tab]]
  }

  /** Move the highlight by `step`, wrapping at both ends, and keep it visible. */
  private move(step: number): void {
    const count = this.rows().length
    if (count === 0) return
    const next = (this.index[this.tab] + step + count) % count
    this.index[this.tab] = next
    this.revealHeld()
  }

  /** Move the highlight by `step` rows without wrapping. */
  private page(step: number): void {
    const count = this.rows().length
    if (count === 0) return
    this.index[this.tab] = Math.max(0, Math.min(count - 1, this.index[this.tab] + step))
    this.revealHeld()
  }

  private revealHeld(): void {
    const index = this.index[this.tab]
    const first = this.offset[this.tab]
    if (index < first) this.offset[this.tab] = index
    else if (index >= first + MAX_VISIBLE) this.offset[this.tab] = index - MAX_VISIBLE + 1
  }

  private switchTab(): void {
    this.tab = this.tab === 'bundles' ? 'plugins' : 'bundles'
    this.message = undefined
  }

  /**
   * Switch the highlighted row, then read the lists again and keep the
   * highlight on the same row.
   */
  private async toggle(): Promise<void> {
    const row = this.held()
    if (row === undefined || this.busy !== undefined) return
    if (row.locked !== undefined) {
      this.message = { text: `${row.title}: ${row.locked}`, tone: 'error' }
      return
    }
    this.busy = `turning ${row.title} ${row.enabled ? 'off' : 'on'}…`
    this.message = undefined
    try {
      const confirmation = await this.source.switch(row)
      this.changes.push(confirmation)
      this.message = { text: confirmation, tone: 'success' }
    } catch (error: unknown) {
      this.message = { text: describeFailure(error), tone: 'error' }
    }
    await this.refresh(row)
    this.busy = undefined
  }

  /** Read the lists again; a failed read keeps the rows on screen and reports itself. */
  private async refresh(held: PluginRow): Promise<void> {
    try {
      this.tabs = await this.source.load()
    } catch (error: unknown) {
      this.message = { text: `could not reread the plugins: ${describeFailure(error)}`, tone: 'error' }
      return
    }
    const index = this.rows().findIndex(row => row.id === held.id)
    this.index[this.tab] = index === -1 ? Math.min(this.index[this.tab], Math.max(0, this.rows().length - 1)) : index
    this.revealHeld()
  }

  handleInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      if (this.busy === undefined) this.settle()
    } else if (matchesKey(data, 'up')) this.move(-1)
    else if (matchesKey(data, 'down')) this.move(1)
    else if (matchesKey(data, 'pageUp')) this.page(-MAX_VISIBLE)
    else if (matchesKey(data, 'pageDown')) this.page(MAX_VISIBLE)
    else if (matchesKey(data, 'tab') || matchesKey(data, 'shift+tab') || matchesKey(data, 'left') || matchesKey(data, 'right')) this.switchTab()
    else if (matchesKey(data, 'space') || matchesKey(data, 'enter')) void this.toggle()
  }

  invalidate(): void {}

  private tabLine(): string {
    const { palette } = this
    return TABS.map(({ name, label }) => {
      const text = `${label} (${String(this.tabs[name].length)})`
      return name === this.tab ? palette.bold(palette.accent(`[${text}]`)) : palette.dim(` ${text} `)
    }).join('  ')
  }

  private rowLine(row: PluginRow, selected: boolean, width: number): string {
    const { palette } = this
    const box = row.enabled ? palette.success('[✓]') : palette.dim('[ ]')
    const lead = `${selected ? palette.bold(palette.accent(SELECTION_MARK)) : ' '} ${box} `
    const room = Math.max(1, width - visibleWidth(lead))
    const state = `  ${row.state}${row.locked === undefined ? '' : ' · locked'}`
    const fitted = truncateToWidth(row.title, Math.max(1, room - visibleWidth(state)), '…')
    const name = selected ? palette.bold(palette.accent(fitted)) : fitted
    return truncateToWidth(`${lead}${name}${palette.dim(state)}`, width, '…')
  }

  /** The explanation under the list for the highlighted row. */
  private explain(row: PluginRow, width: number): string[] {
    const { palette } = this
    const wrap = (label: string, text: string, style: (text: string) => string): string[] =>
      wrapTextWithAnsi(`${palette.bold(label)} ${style(text)}`, Math.max(1, width - 2)).map(line => `  ${line}`)
    return [
      ...wrap('About:', row.description, text => text),
      ...wrap('Usage:', row.usage, text => text),
      ...row.facts.flatMap(fact => wrapTextWithAnsi(palette.dim(fact), Math.max(1, width - 4)).map(line => `    ${line}`)),
    ]
  }

  render(width: number): string[] {
    const { palette } = this
    const rows = this.rows()
    const lines = [
      '',
      `${palette.accent('?')} ${palette.bold('Plugins')}`,
      `  ${paintKeys(palette, HINT, palette.dim, 'prose')}`,
      `  ${this.tabLine()}`,
    ]
    if (rows.length === 0) {
      lines.push(`  ${palette.dim(this.tab === 'bundles' ? 'no bundles are listed' : 'no plugins are listed')}`)
    } else {
      const first = this.offset[this.tab]
      for (const [position, row] of rows.slice(first, first + MAX_VISIBLE).entries()) {
        lines.push(this.rowLine(row, first + position === this.index[this.tab], width))
      }
      if (rows.length > MAX_VISIBLE) lines.push(palette.dim(`  (${String(this.index[this.tab] + 1)}/${String(rows.length)})`))
    }
    const held = this.held()
    if (held !== undefined) lines.push('', ...this.explain(held, width))
    if (this.busy !== undefined) lines.push('', `  ${palette.dim(this.busy)}`)
    else if (this.message !== undefined) {
      const style = this.message.tone === 'error' ? palette.error : palette.success
      lines.push('', ...wrapTextWithAnsi(style(this.message.text), Math.max(1, width - 2)).map(line => `  ${line}`))
    }
    return lines
  }
}
