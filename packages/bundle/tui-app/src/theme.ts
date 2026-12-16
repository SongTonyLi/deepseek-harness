/**
 * Terminal themes: the presets `/theme` offers, the roles a user can recolor,
 * and how one selection resolves to the SGR parameters each role draws with.
 * The palette ({@link ./style.ts}) owns when those parameters are emitted;
 * this module owns what they are.
 * @module @deepseek-ai/dsh-tui-app/theme
 */

import z from '@deepseek-ai/schemastery'
import { nearestAnsi256 } from './fade.ts'

/** The hues the palette's colored roles and the context-usage grid draw from. */
export type Hue = 'blue' | 'cyan' | 'teal' | 'green' | 'yellow' | 'orange' | 'red' | 'magenta' | 'purple'

/** How the palette encodes a color. */
export type PaletteDepth =
  /** `ESC[38;2;R;G;Bm`, the exact color. */
  | 'truecolor'
  /** `ESC[38;5;Nm`, the nearest of the 256 indexed colors. */
  | 'ansi256'

/** Roles drawn as one foreground color. */
export type ForegroundRole =
  | 'accent' | 'heading' | 'link' | 'success' | 'warning' | 'error'
  | 'tool' | 'subject' | 'model' | 'addedSign' | 'removedSign'

/** Roles drawn as one background tint. */
export type BackgroundRole = 'band' | 'injectedBand' | 'addedBand' | 'removedBand'

/** Every role a theme can recolor. */
export type ThemeRole = ForegroundRole | BackgroundRole

/** A preset `/theme` offers. */
export type ThemePreset = 'tokyo-night' | 'tokyo-night-day' | 'catppuccin-mocha' | 'gruvbox-dark'

/** A `#rrggbb` color. */
export type HexColor = string

/**
 * The theme in force: a preset, and the roles the user recolored on top of
 * it. A role without an override draws in its preset's color.
 */
export interface ThemeSelection {
  /** The preset the roles draw from. */
  preset: ThemePreset
  /** Roles drawn in another color than the preset's, as `#rrggbb`. */
  colors: Partial<Record<ThemeRole, HexColor>>
}

/** The theme a terminal draws with until the user picks another. */
export const DEFAULT_THEME: ThemeSelection = { preset: 'tokyo-night', colors: {} }

/**
 * One preset color: a hex value whose 256-color form is the nearest index, or
 * an explicit index pair. `indexed` draws the index at every depth, which
 * keeps the default bands identical on truecolor and 256-color terminals.
 */
type ColorSpec = HexColor | { readonly hex: HexColor; readonly ansi256: number; readonly indexed?: true }

interface PresetDefinition {
  readonly label: string
  readonly description: string
  readonly hues: Readonly<Record<Hue, ColorSpec>>
  readonly backgrounds: Readonly<Record<BackgroundRole, ColorSpec>>
}

/** The hue each foreground role draws in unless the user recolors it. */
const ROLE_HUES: Readonly<Record<ForegroundRole, Hue>> = {
  accent: 'blue',
  heading: 'orange',
  link: 'magenta',
  success: 'green',
  warning: 'yellow',
  error: 'red',
  tool: 'cyan',
  subject: 'teal',
  model: 'purple',
  addedSign: 'green',
  removedSign: 'red',
}

const PRESETS: Readonly<Record<ThemePreset, PresetDefinition>> = {
  'tokyo-night': {
    label: 'Tokyo Night',
    description: 'dark, the default',
    hues: {
      blue: { hex: '#7aa2f7', ansi256: 111 },
      cyan: { hex: '#7dcfff', ansi256: 117 },
      teal: { hex: '#73daca', ansi256: 80 },
      green: { hex: '#9ece6a', ansi256: 149 },
      yellow: { hex: '#e0af68', ansi256: 179 },
      orange: { hex: '#ff9e64', ansi256: 215 },
      red: { hex: '#f7768e', ansi256: 210 },
      magenta: { hex: '#bb9af7', ansi256: 141 },
      purple: { hex: '#9d7cd8', ansi256: 140 },
    },
    backgrounds: {
      band: { hex: '#303030', ansi256: 236, indexed: true },
      injectedBand: { hex: '#1c1c1c', ansi256: 234, indexed: true },
      addedBand: { hex: '#005f00', ansi256: 22, indexed: true },
      removedBand: { hex: '#5f0000', ansi256: 52, indexed: true },
    },
  },
  'tokyo-night-day': {
    label: 'Tokyo Night Day',
    description: 'light terminals',
    hues: {
      blue: '#2e7de9', cyan: '#007197', teal: '#118c74', green: '#587539', yellow: '#8c6c3e',
      orange: '#b15c00', red: '#f52a65', magenta: '#9854f1', purple: '#7847bd',
    },
    backgrounds: { band: '#d0d5e3', injectedBand: '#e1e2e7', addedBand: '#d5e8d0', removedBand: '#f2d4d8' },
  },
  'catppuccin-mocha': {
    label: 'Catppuccin Mocha',
    description: 'dark, pastel',
    hues: {
      blue: '#89b4fa', cyan: '#89dceb', teal: '#94e2d5', green: '#a6e3a1', yellow: '#f9e2af',
      orange: '#fab387', red: '#f38ba8', magenta: '#cba6f7', purple: '#b4befe',
    },
    backgrounds: { band: '#313244', injectedBand: '#181825', addedBand: '#283b2d', removedBand: '#45243a' },
  },
  'gruvbox-dark': {
    label: 'Gruvbox Dark',
    description: 'dark, warm',
    hues: {
      blue: '#83a598', cyan: '#8ec07c', teal: '#689d6a', green: '#b8bb26', yellow: '#fabd2f',
      orange: '#fe8019', red: '#fb4934', magenta: '#d3869b', purple: '#b16286',
    },
    backgrounds: { band: '#3c3836', injectedBand: '#1d2021', addedBand: '#32361a', removedBand: '#3c1f1e' },
  },
}

/**
 * Read the display name of a validated theme preset.
 * @param preset - the selected preset id.
 * @returns its name in the picker and save notice.
 */
export function themePresetLabel(preset: ThemePreset): string {
  return PRESETS[preset].label
}

/** The presets in the order `/theme` lists them, with their labels. */
export const THEME_PRESETS: readonly { readonly id: ThemePreset; readonly label: string; readonly description: string }[] =
  (Object.keys(PRESETS) as ThemePreset[]).map(id => ({ id, label: PRESETS[id].label, description: PRESETS[id].description }))

/** The roles in the order `/theme` lists them, with what each colors. */
export const THEME_ROLES: readonly { readonly role: ThemeRole; readonly label: string }[] = [
  { role: 'accent', label: 'Accent: focus, prompt glyph, selection' },
  { role: 'heading', label: 'Headings and list markers' },
  { role: 'link', label: 'Links, inline code, context facts' },
  { role: 'success', label: 'Success' },
  { role: 'warning', label: 'Warning and running turn' },
  { role: 'error', label: 'Error' },
  { role: 'tool', label: 'Tool name' },
  { role: 'subject', label: 'Tool subject' },
  { role: 'model', label: 'Model name' },
  { role: 'addedSign', label: 'Diff + sign' },
  { role: 'removedSign', label: 'Diff - sign' },
  { role: 'band', label: 'Prompt background' },
  { role: 'injectedBand', label: 'Steered prompt background' },
  { role: 'addedBand', label: 'Diff added background' },
  { role: 'removedBand', label: 'Diff removed background' },
]

const HEX_COLOR = /^#[0-9a-f]{6}$/iu

/**
 * Whether `text` is a `#rrggbb` color, the only form `/theme` stores.
 * @param text - the candidate, case-insensitive.
 * @returns true for exactly `#` and six hex digits.
 */
export function isHexColor(text: string): boolean {
  return HEX_COLOR.test(text)
}

/** Validated stored form of a {@link ThemeSelection}; malformed colors fail the config at load. */
export const ThemeSelectionSchema: z<ThemeSelection | undefined, ThemeSelection, 'defined'> = z.object({
  preset: z.union(THEME_PRESETS.map(preset => preset.id)).required(),
  colors: z.dict(z.string().pattern(HEX_COLOR), z.union(THEME_ROLES.map(({ role }) => role))).default({}),
}).default({ preset: DEFAULT_THEME.preset, colors: {} as Record<ThemeRole, HexColor> }) as z<ThemeSelection | undefined, ThemeSelection, 'defined'>

function isBackground(role: ThemeRole): role is BackgroundRole {
  return role === 'band' || role === 'injectedBand' || role === 'addedBand' || role === 'removedBand'
}

/**
 * The preset color of one role, before any override.
 * @param preset - the preset.
 * @param role - the role.
 * @returns its spec.
 */
function presetSpec(preset: ThemePreset, role: ThemeRole): ColorSpec {
  const definition = PRESETS[preset]
  return isBackground(role) ? definition.backgrounds[role] : definition.hues[ROLE_HUES[role]]
}

function specHex(spec: ColorSpec): HexColor {
  return typeof spec === 'string' ? spec : spec.hex
}

/**
 * The color a role draws in under `selection`, for display.
 * @param selection - the theme.
 * @param role - the role.
 * @returns the override when one is set, otherwise the preset's color, as lowercase `#rrggbb`.
 */
export function themeColor(selection: ThemeSelection, role: ThemeRole): HexColor {
  return (selection.colors[role] ?? specHex(presetSpec(selection.preset, role))).toLowerCase()
}

/**
 * SGR parameters that set one color, without the `ESC[` and `m`.
 * @param spec - the color.
 * @param depth - how the terminal encodes it.
 * @param layer - `38` for the foreground, `48` for the background.
 * @returns e.g. `38;2;122;162;247` or `48;5;236`.
 */
function encode(spec: ColorSpec, depth: PaletteDepth, layer: 38 | 48): string {
  const hex = specHex(spec)
  const value = Number.parseInt(hex.slice(1), 16)
  const rgb = { r: value >> 16, g: (value >> 8) & 0xff, b: value & 0xff }
  if (typeof spec !== 'string' && (spec.indexed === true || depth === 'ansi256')) return `${String(layer)};5;${String(spec.ansi256)}`
  if (depth === 'ansi256') return `${String(layer)};5;${String(nearestAnsi256(rgb))}`
  return `${String(layer)};2;${String(rgb.r)};${String(rgb.g)};${String(rgb.b)}`
}

/** SGR open parameters of every role and every hue under one selection. */
export interface ResolvedTheme {
  readonly roles: Readonly<Record<ThemeRole, string>>
  readonly hues: Readonly<Record<Hue, string>>
}

/**
 * Resolve a selection into the SGR parameters each role and hue opens with.
 * The context-usage hues follow the preset; overrides recolor roles only.
 * @param selection - the theme.
 * @param depth - how the terminal encodes colors.
 * @returns the open parameters; close parameters are fixed per layer.
 */
export function resolveTheme(selection: ThemeSelection, depth: PaletteDepth): ResolvedTheme {
  const roles = Object.fromEntries(THEME_ROLES.map(({ role }) => {
    const override = selection.colors[role]
    const spec = override === undefined ? presetSpec(selection.preset, role) : override.toLowerCase()
    return [role, encode(spec, depth, isBackground(role) ? 48 : 38)]
  })) as Record<ThemeRole, string>
  const huesSpec = PRESETS[selection.preset].hues
  const hues = Object.fromEntries(
    (Object.keys(huesSpec) as Hue[]).map(hue => [hue, encode(huesSpec[hue], depth, 38)]),
  ) as Record<Hue, string>
  return { roles, hues }
}

/**
 * SGR parameters that paint an arbitrary color as a foreground, for a swatch.
 * @param hex - a `#rrggbb` color.
 * @param depth - how the terminal encodes it.
 * @returns the open parameters.
 */
export function swatchOpen(hex: HexColor, depth: PaletteDepth): string {
  return encode(hex.toLowerCase(), depth, 38)
}
