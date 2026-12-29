/**
 * The `/theme` picker: a preset list, a list of the roles a theme colors, and
 * a hex field for one role. Every change it makes is handed to `preview` at
 * once, so the screen behind the picker shows the theme being chosen; the
 * caller applies, saves, or restores what the picker settles with.
 * @module @deepseek-ai/dsh-tui-app/theme-prompt
 */

import { matchesKey, SelectList, wrapTextWithAnsi, type SelectItem } from '@earendil-works/pi-tui'
import { paintKeys } from './key-chips.ts'
import { typedText } from './keys.ts'
import type { ModalPrompt } from './prompts.ts'
import { selectListTheme, type Palette } from './style.ts'
import { isHexColor, THEME_PRESETS, THEME_ROLES, themeColor, themePresetLabel, type ThemePreset, type ThemeRole, type ThemeSelection } from './theme.ts'

/** Rows each list shows before scrolling. */
const MAX_VISIBLE = 10

/** The preset list's row that opens the role list. */
const CUSTOMIZE = 'customize'

/** The role list's row that settles with the edited colors. */
const SAVE = 'save'

/** The keys each step answers, drawn under its heading. */
const HINTS = {
  presets: '↑↓ previews · Enter saves · Ctrl+E customizes · Esc cancels',
  roles: 'Enter edits · Backspace restores the preset color · Esc back to presets',
  hex: 'type #rrggbb · Enter keeps · Esc discards',
} as const

/** Marks the preset in force when the picker opened. */
const CURRENT_MARK = ' ✓'

/** Where the picker is. */
type Step =
  | { readonly kind: 'presets' }
  | { readonly kind: 'roles' }
  | { readonly kind: 'hex'; readonly role: ThemeRole; readonly label: string; readonly before: ThemeSelection; buffer: string; invalid: boolean }

/**
 * The text typed into the hex field as a color, accepting the six digits
 * without their `#`.
 * @param buffer - what was typed.
 * @returns the color in lowercase `#rrggbb`, or undefined when `buffer` is not one.
 */
function typedColor(buffer: string): string | undefined {
  const candidate = buffer.startsWith('#') ? buffer : `#${buffer}`
  return isHexColor(candidate) ? candidate.toLowerCase() : undefined
}

/**
 * `/theme`: settles with the selection to keep, or undefined when the user
 * cancels. `preview` is called with every selection the screen should show
 * meanwhile; the caller restores the theme in force on cancellation.
 *
 * Highlighting a preset previews it without overrides, except that the preset
 * the picker opened on keeps its overrides. `Ctrl+E` and `Customize colors…`
 * list the roles for the current preview. `Enter` on a role opens a hex field
 * that previews each complete color; `Backspace` on a role drops its override.
 */
export class ThemePrompt implements ModalPrompt<ThemeSelection | undefined> {
  readonly settled: Promise<ThemeSelection | undefined>
  private resolve!: (value: ThemeSelection | undefined) => void
  private open = true
  private step: Step = { kind: 'presets' }
  private draft: ThemeSelection
  private list: SelectList
  private listRows = MAX_VISIBLE

  /**
   * @param palette - the palette the picker draws with, which `preview` recolors.
   * @param initial - the theme in force when the picker opens.
   * @param preview - shows a selection on screen without saving it.
   * @param availableRows - viewport rows available above the dock at the given content width.
   */
  constructor(
    private readonly palette: Palette,
    private readonly initial: ThemeSelection,
    private readonly preview: (selection: ThemeSelection) => void,
    private readonly availableRows: (width: number) => number,
  ) {
    this.settled = new Promise((resolve) => { this.resolve = resolve })
    this.draft = initial
    this.list = this.presetList()
  }

  private settle(value: ThemeSelection | undefined): void {
    if (!this.open) return
    this.open = false
    this.resolve(value)
  }

  withdraw(): void {
    this.settle(undefined)
  }

  /**
   * Draw `selection` and tell the caller to show it, unless that is what the
   * screen already shows: an incomplete color keeps the selection in force
   * instead of previewing it again on every keystroke.
   * @param selection - the theme to draw with.
   */
  private show(selection: ThemeSelection): void {
    if (selection === this.draft) return
    this.draft = selection
    this.preview(selection)
  }

  private presetList(selected: string = this.draft.preset): SelectList {
    const items: SelectItem[] = [
      ...THEME_PRESETS.map(preset => ({
        value: preset.id,
        label: preset.id === this.initial.preset ? `${preset.label}${CURRENT_MARK}` : preset.label,
        description: preset.description,
      })),
      { value: CUSTOMIZE, label: 'Customize colors…', description: 'recolor one role at a time' },
    ]
    const list = new SelectList(items, this.listRows, selectListTheme(this.palette))
    list.setSelectedIndex(items.findIndex(item => item.value === selected))
    list.onSelectionChange = (item) => {
      if (item.value === CUSTOMIZE) return
      const preset = item.value as ThemePreset
      this.show({ preset, colors: preset === this.initial.preset ? this.initial.colors : {} })
    }
    list.onSelect = (item) => {
      if (item.value === CUSTOMIZE) {
        this.enterRoles(1)
        return
      }
      this.settle(this.draft)
    }
    list.onCancel = () => { this.settle(undefined) }
    return list
  }

  private roleList(index: number): SelectList {
    const custom = Object.keys(this.draft.colors).length
    const items: SelectItem[] = [
      { value: SAVE, label: 'Save these colors', description: `${themePresetLabel(this.draft.preset)}${custom === 0 ? '' : ` · ${String(custom)} custom`}` },
      ...THEME_ROLES.map(({ role, label }) => {
        const color = themeColor(this.draft, role)
        const mark = this.draft.colors[role] === undefined ? '' : ' · custom'
        return { value: role, label, description: `${this.palette.roleSwatch(role)} ${color}${mark}` }
      }),
    ]
    const list = new SelectList(items, this.listRows, selectListTheme(this.palette), { maxPrimaryColumnWidth: 40 })
    list.setSelectedIndex(index)
    list.onSelect = (item) => {
      if (item.value === SAVE) {
        this.settle(this.draft)
        return
      }
      this.step = { kind: 'hex', role: item.value as ThemeRole, label: item.label, before: this.draft, buffer: '', invalid: false }
    }
    list.onCancel = () => {
      this.step = { kind: 'presets' }
      this.list = this.presetList()
    }
    return list
  }

  private enterRoles(index: number): void {
    this.step = { kind: 'roles' }
    this.list = this.roleList(index)
  }

  private withColor(role: ThemeRole, color: string | undefined): ThemeSelection {
    const colors = Object.fromEntries(
      Object.entries(this.draft.colors).filter(([name]) => name !== role || color !== undefined),
    ) as Partial<Record<ThemeRole, string>>
    if (color !== undefined) colors[role] = color
    return { preset: this.draft.preset, colors }
  }

  handleInput(data: string): void {
    const step = this.step
    if (step.kind === 'hex') {
      this.hexInput(step, data)
      return
    }
    if (step.kind === 'presets' && matchesKey(data, 'ctrl+e')) {
      this.enterRoles(1)
      return
    }
    if (step.kind === 'roles' && matchesKey(data, 'backspace')) {
      const held = this.list.getSelectedItem()
      if (held !== null && held.value !== SAVE && this.draft.colors[held.value as ThemeRole] !== undefined) {
        this.show(this.withColor(held.value as ThemeRole, undefined))
        this.enterRoles(THEME_ROLES.findIndex(({ role }) => role === held.value) + 1)
      }
      return
    }
    this.list.handleInput(data)
  }

  private hexInput(step: Extract<Step, { kind: 'hex' }>, data: string): void {
    const index = THEME_ROLES.findIndex(({ role }) => role === step.role) + 1
    if (matchesKey(data, 'escape')) {
      this.show(step.before)
      this.enterRoles(index)
      return
    }
    if (matchesKey(data, 'enter')) {
      if (step.buffer === '') {
        this.enterRoles(index)
        return
      }
      const color = typedColor(step.buffer)
      if (color === undefined) {
        step.invalid = true
        return
      }
      this.enterRoles(index)
      return
    }
    if (matchesKey(data, 'backspace')) step.buffer = step.buffer.slice(0, -1)
    else if (matchesKey(data, 'ctrl+u')) step.buffer = ''
    else {
      const typed = typedText(data)
      if (typed === undefined || step.buffer.length + typed.length > 7) return
      step.buffer += typed
    }
    step.invalid = false
    const color = typedColor(step.buffer)
    this.show(color === undefined ? step.before : this.withColor(step.role, color))
  }

  invalidate(): void {
    this.list.invalidate()
  }

  render(width: number): string[] {
    const { palette } = this
    const step = this.step
    const title = step.kind === 'hex'
      ? `Color for ${step.label}`
      : step.kind === 'roles' ? 'Theme colors' : 'Theme'
    const heading = `${palette.accent('?')} ${palette.bold(title)}`
    const hint = paintKeys(palette, HINTS[step.kind], palette.dim, 'prose')
    // Wrapped here, not by the modal slot, so the row budget below counts every line.
    const chrome = ['', heading, ...wrapTextWithAnsi(hint, Math.max(1, width - 2)).map(line => `  ${line}`)]
    if (step.kind !== 'hex') {
      const count = (step.kind === 'presets' ? THEME_PRESETS.length : THEME_ROLES.length) + 1
      const budget = this.availableRows(width) - chrome.length
      // SelectList adds a position indicator when its items do not all fit.
      const listRows = Math.max(1, Math.min(MAX_VISIBLE, budget - Number(count > budget)))
      if (listRows !== this.listRows) {
        const selection = this.list.getSelectedItem()?.value
        this.listRows = listRows
        this.list = step.kind === 'presets'
          ? this.presetList(selection)
          : this.roleList(THEME_ROLES.findIndex(({ role }) => role === selection) + 1)
      }
      return [...chrome, ...this.list.render(width)]
    }
    const current = themeColor(step.before, step.role)
    const typed = typedColor(step.buffer)
    const field = step.buffer === ''
      ? `${palette.roleSwatch(step.role)} ${palette.dim(`${current} (current)`)}`
      : `${typed === undefined ? '  ' : palette.swatch(typed)} ${step.buffer}`
    const rows = [...chrome, `  ${field}${palette.accent('▏')}`]
    if (step.invalid) rows.push(`  ${palette.error('enter a color as #rrggbb')}`)
    return rows
  }
}
