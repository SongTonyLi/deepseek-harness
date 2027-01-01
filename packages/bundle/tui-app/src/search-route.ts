/**
 * `/search` selects the Web search provider and, for OpenRouter, configures the
 * Anthropic-compatible Messages endpoint used by `deepseek-official`.
 * @module @deepseek-ai/dsh-tui-app/search-route
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SettingsDescriptor } from '@deepseek-ai/dsh-settings'
import { requireDescriptor, requireSettings, settingValue } from './catalog.ts'
import type { PickItem } from './prompts.ts'
import { describeFailure } from './transcript.ts'

const MESSAGES_PROVIDER = 'deepseek-official'

/** Settings namespace the DeepSeek search provider registers. */
const SEARCH_NAMESPACE = 'web-search-deepseek'

/** Anthropic-compatible Messages base of OpenRouter; the provider appends `/messages`. */
const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'

/** Credential reference the shipped `openrouter` chat provider also resolves. */
const OPENROUTER_KEY_REF = 'OPENROUTER_API_KEY'

/** OpenRouter model `/search openrouter` uses when no model is typed and `/model` does not select an OpenRouter model. */
export const OPENROUTER_SEARCH_MODEL = 'deepseek/deepseek-v4-flash-0731'

/** A search route the `/search` command can select. */
export type SearchRoute = 'deepseek' | 'openrouter'

/** Picker rows for `/search`. */
export const SEARCH_ROUTE_ITEMS: readonly PickItem[] = [
  { value: 'deepseek', label: 'DeepSeek', description: 'Default Search API: text and images, billed per successful search' },
  { value: 'openrouter', label: 'OpenRouter DeepSeek', description: `Text only via Messages with ${OPENROUTER_KEY_REF}` },
]

/** The Web runtime prefers the configured id over the environment. */
function provider(value: unknown): string | undefined {
  return (value as { searchProvider?: string }).searchProvider ?? process.env.DSH_WEB_SEARCH_PROVIDER
}

/** A literal key takes precedence over the key reference, so it must not follow a change of endpoint. */
function literalKey(descriptor: SettingsDescriptor): boolean {
  return descriptor.secrets?.some(secret => secret.path[0] === 'apiKey' && secret.set) ?? false
}

/** The Messages endpoint a namespace section names; `undefined` is DeepSeek's default. */
function endpoint(section: unknown): string | undefined {
  return (section as { baseURL?: string } | undefined)?.baseURL
}

/** The on-screen report for a saved route that stays unused, with what the user can do about it. */
function notRestored(reason: string, remedy: string): string {
  return `web search: your saved OpenRouter route was not restored: ${reason}. Searches use the default provider, normally the DeepSeek Search API billed per search; ${remedy}.`
}

/**
 * Keep an earlier `/search openrouter` selection on Messages when no provider is pinned.
 * Only a complete user override qualifies, and a concurrent provider edit rejects the write.
 * A literal key is not sent to OpenRouter without an explicit `/search openrouter`. A failure
 * is returned rather than thrown, so it never stops the terminal from starting.
 * @param ctx - TUI context after the Loader has settled.
 * @returns a warning to show when a saved route was not restored.
 */
export async function restoreSearchRoute(ctx: Context): Promise<string | undefined> {
  const settings = ctx.get('settings')
  if (settings === undefined) return undefined
  try {
    const rows = settings.describe({ redactSecrets: true })
    const web = rows.find(row => row.ns === 'web')
    const legacy = rows.find(row => row.ns === SEARCH_NAMESPACE)
    if (web === undefined || provider(web.value) !== undefined || legacy === undefined) return undefined
    const saved = legacy.user as { baseURL?: string; apiKeyEnv?: string; model?: string } | undefined
    if (saved?.baseURL !== OPENROUTER_BASE_URL || saved.apiKeyEnv !== OPENROUTER_KEY_REF || !saved.model) return undefined
    if (literalKey(legacy)) {
      return notRestored('web-search-deepseek.apiKey holds a literal key',
        'run /search openrouter to send it to OpenRouter, or /settings reset web-search-deepseek to drop the route')
    }
    await settings.mutate('web', [{ op: 'set', path: ['searchProvider'], value: MESSAGES_PROVIDER }], web.revision)
    return undefined
  } catch (error: unknown) {
    return notRestored(describeFailure(error),
      `set searchProvider: ${MESSAGES_PROVIDER} in that web config, or run /search deepseek to drop the route`)
  }
}

/**
 * Select the current picker row from the provider and endpoint together.
 * @param ctx - plugin context carrying the optional settings service.
 * @returns `openrouter` only when the Messages provider uses the OpenRouter endpoint.
 * @throws {Error} when settings or either namespace are absent.
 */
export function currentSearchRoute(ctx: Context): SearchRoute {
  const { baseURL } = settingValue(ctx, SEARCH_NAMESPACE) as { baseURL?: string }
  return baseURL === OPENROUTER_BASE_URL && provider(settingValue(ctx, 'web')) === MESSAGES_PROVIDER ? 'openrouter' : 'deepseek'
}

/**
 * Change the endpoint, key reference and model together and select the search provider.
 * Only those fields and `web.searchProvider` change, so fetch and other settings stay.
 * OpenRouter pins the provider before moving the endpoint. DeepSeek clears the endpoint
 * before unpinning the provider. If the second write fails, the first remains in effect.
 * @param ctx - plugin context carrying the optional settings service.
 * @param route - route to select.
 * @param model - OpenRouter model, defaulting to {@link OPENROUTER_SEARCH_MODEL}.
 * @returns a confirmation row after both settings writes succeed.
 * @throws {Error} when a setting is unavailable or refused, or a literal key would move to another endpoint.
 */
export async function applySearchRoute(ctx: Context, route: SearchRoute, model?: string): Promise<string> {
  const settings = requireSettings(ctx)
  const legacy = requireDescriptor(settings, SEARCH_NAMESPACE)
  const web = requireDescriptor(settings, 'web')
  const target = route === 'openrouter' ? OPENROUTER_BASE_URL : endpoint(legacy.base)
  if (endpoint(legacy.value) !== target && literalKey(legacy)) {
    throw new Error('/search would send the literal web-search-deepseek.apiKey to another endpoint; clear it first with /settings reset web-search-deepseek')
  }
  const chosen = model ?? OPENROUTER_SEARCH_MODEL
  const writeEndpoint = (): Promise<void> => settings.mutate(SEARCH_NAMESPACE, route === 'openrouter' ? [
    { op: 'set', path: ['baseURL'], value: OPENROUTER_BASE_URL },
    { op: 'set', path: ['apiKeyEnv'], value: OPENROUTER_KEY_REF },
    { op: 'set', path: ['model'], value: chosen },
  ] : [
    { op: 'unset', path: ['baseURL'] },
    { op: 'unset', path: ['apiKeyEnv'] },
    { op: 'unset', path: ['model'] },
  ], legacy.revision)
  const writeProvider = (): Promise<void> => settings.mutate('web', [route === 'openrouter'
    ? { op: 'set', path: ['searchProvider'], value: MESSAGES_PROVIDER }
    : { op: 'unset', path: ['searchProvider'] }], web.revision)
  if (route === 'openrouter') {
    await writeProvider()
    await writeEndpoint()
  } else {
    await writeEndpoint()
    await writeProvider()
  }
  return route === 'openrouter' ? `web search: OpenRouter ${chosen}` : 'web search: DeepSeek'
}
