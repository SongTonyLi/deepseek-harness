/**
 * Permission-preset rows and labels shared by `/permission` and the
 * permission status-bar hint.
 * @module @deepseek-ai/dsh-tui-app/permission
 */

import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type { AUTO_PRESET, PresetOption } from '@deepseek-ai/dsh-permission-presets'
import type { PickItem } from './prompts.ts'

/** Minimal settings descriptor fields read for the Auto review disclosure notice. */
export interface AutoReviewSettingRow {
  /** Settings namespace identifier. */
  readonly ns: string
  /** Resolved configuration value for the namespace. */
  readonly value: unknown
}

/**
 * The Auto preset id. Its type comes from the permission owner's constant, so a
 * rename fails to compile, while the optional service stays a type-only import.
 */
export const AUTO_PRESET_ID: typeof AUTO_PRESET = 'auto'

/**
 * The display name of one preset.
 * @param options - the process catalog.
 * @param preset - the selected preset, including a derived `custom` value.
 * @returns the catalog label, or the raw id when the catalog no longer lists it.
 */
export function permissionName(options: readonly PresetOption[], preset: string): string {
  return options.find(option => option.value === preset)?.name ?? preset
}

/**
 * Picker rows for the process catalog, in contribution order.
 * @param options - the selectable presets.
 * @returns the rows.
 */
export function permissionItems(options: readonly PresetOption[]): PickItem[] {
  return options.map(option => ({
    value: option.value,
    label: option.name,
    ...option.description === undefined ? {} : { description: option.description },
  }))
}

/**
 * The dim row under the picker heading.
 * @param options - the process catalog.
 * @param preset - the preset in force.
 * @returns one row naming the preset in force and how to dismiss the picker.
 */
export function permissionHint(options: readonly PresetOption[], preset: string): string {
  return `current: ${permissionName(options, preset)} · Esc keeps it`
}

/**
 * The preset a typed `/permission` argument names. Matching is without case
 * so a typed id can follow the catalog's own casing.
 * @param options - the process catalog.
 * @param typed - the argument, matched against catalog values.
 * @returns the catalog value, or null when nothing matches.
 */
export function matchPermission(options: readonly PresetOption[], typed: string): string | null {
  const wanted = typed.toLowerCase()
  return options.find(option => option.value.toLowerCase() === wanted)?.value ?? null
}

/**
 * Read the `model` field of a settings descriptor, or undefined when absent or not an object.
 * @param descriptors - settings rows to inspect.
 * @param ns - namespace identifier.
 * @returns the raw `model` value, when present.
 */
function configuredModel(descriptors: readonly AutoReviewSettingRow[], ns: string): unknown {
  const value = descriptors.find(descriptor => descriptor.ns === ns)?.value
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return (value as Record<string, unknown>)['model']
}

/**
 * Format an explicit `{ provider, model }` route as `provider/model`.
 * @param value - candidate route value from settings.
 * @returns `provider/model`, or undefined when either field is absent or empty.
 */
function routeLabel(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const provider = record['provider']
  const model = record['model']
  if (typeof provider !== 'string' || provider === '' || typeof model !== 'string' || model === '') return undefined
  return `${provider}/${model}`
}

/**
 * Resolve the reviewer model label disclosed on a manual switch to Auto.
 * Explicit `{ provider, model }` routes name themselves, `'primary'` and
 * omitted preferences resolve to the active session model, and `'auxiliary'`
 * resolves to `auxiliary-model` when configured explicitly.
 * @param descriptors - settings descriptors from `settings.describe()`, or empty when absent.
 * @param primary - the active session's model selection.
 * @returns `provider/model`, or `'shared auxiliary model'` when `'auxiliary'` has no explicit route.
 */
export function autoReviewModelLabel(
  descriptors: readonly AutoReviewSettingRow[],
  primary: Pick<ModelSelection, 'provider' | 'model'>,
): string {
  const active = `${primary.provider}/${primary.model}`
  const choice = configuredModel(descriptors, 'auxiliary-model-auto-review')
  if (choice === undefined || choice === 'primary') return active
  if (choice === 'auxiliary') return routeLabel(configuredModel(descriptors, 'auxiliary-model')) ?? 'shared auxiliary model'
  return routeLabel(choice) ?? active
}

/**
 * Build the non-blocking disclosure notice emitted after a manual switch to Auto.
 * @param descriptors - settings descriptors from `settings.describe()`, or empty when absent.
 * @param primary - the active session's model selection.
 * @param sandboxMode - resolved sandbox mode, or undefined when unavailable.
 * @returns the single-line notice naming the review model, extra token cost, and sandbox mode.
 */
export function autoReviewNotice(
  descriptors: readonly AutoReviewSettingRow[],
  primary: Pick<ModelSelection, 'provider' | 'model'>,
  sandboxMode: string | undefined,
): string {
  const model = autoReviewModelLabel(descriptors, primary)
  const sandbox = sandboxMode ?? 'unavailable'
  return `Auto review model: ${model} · uses extra tokens · sandbox: ${sandbox}`
}
