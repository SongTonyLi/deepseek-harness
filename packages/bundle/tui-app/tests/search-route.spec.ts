/** Search selection at the Web runtime, without credentials or network requests. */
import { Context } from '@deepseek-ai/cordis'
import type { SettingsPathOp } from '@deepseek-ai/dsh-settings'
import WebRuntime from '@deepseek-ai/dsh-web'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { applySearchRoute, currentSearchRoute, restoreSearchRoute } from '../src/search-route.ts'

const saved = { baseURL: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY', model: 'deepseek/custom' }

beforeEach(() => { vi.stubEnv('DSH_WEB_SEARCH_PROVIDER', undefined) })
afterEach(() => { vi.unstubAllEnvs() })

/**
 * Model the two live settings sections and check the revision each edit was based on.
 * `refused` names a section a higher config layer overrides.
 */
function fixture(legacy: Record<string, unknown> = {}, provider?: string, literal = false, refused?: string) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const web: { searchProvider?: string; fetchProvider: string } = { fetchProvider: 'http' }
  if (provider !== undefined) web.searchProvider = provider
  const search = { maxUses: 3, ...legacy }
  const rows = [
    { ns: 'web', value: web, base: { fetchProvider: 'http' }, user: web, revision: 5 },
    { ns: 'web-search-deepseek', value: search, base: { maxUses: 3 }, user: legacy, revision: 8, secrets: [{ path: ['apiKey'], set: literal }] },
  ]
  const mutate = vi.fn((ns: string, ops: readonly SettingsPathOp[], revision: number) => {
    if (ns === refused) return Promise.reject(new Error(`Configuration for "${ns}" is overridden by a home patch or command-line overlay`))
    const row = rows.find(item => item.ns === ns)!
    expect(revision).toBe(row.revision++)
    for (const op of ops) {
      const [key] = op.path
      if (op.op === 'set') Reflect.set(row.value, key!, op.value)
      else Reflect.deleteProperty(row.value, key!)
    }
    return Promise.resolve()
  })
  ctx.provide('settings', { describe: () => rows, mutate } as never)
  return { ctx, web, search, mutate, rows }
}

/** Mount the effective provider settings against both shipped provider ids. */
async function selected(config: { searchProvider?: string }) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(WebRuntime, config)
  for (const id of ['deepseek-search-api', 'deepseek-official']) {
    ctx.web.registerSearchProvider({
      id, available: () => true, search: async () => ({ content: id, sources: [], truncated: false }),
    })
  }
  return (await ctx.web.search({ query: 'example' })).content
}

it('selects Messages for OpenRouter and restores automatic search without losing other settings', async () => {
  const { ctx, web, search } = fixture()
  await applySearchRoute(ctx, 'openrouter', saved.model)
  expect(search).toEqual({ ...saved, maxUses: 3 })
  expect(await selected(web)).toBe('deepseek-official')
  expect(currentSearchRoute(ctx)).toBe('openrouter')
  await applySearchRoute(ctx, 'deepseek')
  expect(web).toEqual({ fetchProvider: 'http' })
  expect(search).toEqual({ maxUses: 3 })
  expect(await selected(web)).toBe('deepseek-search-api')
  expect(currentSearchRoute(ctx)).toBe('deepseek')
})

it('restores an earlier OpenRouter selection once without changing its model', async () => {
  const { ctx, web, search, mutate } = fixture(saved)
  await restoreSearchRoute(ctx)
  await restoreSearchRoute(ctx)
  expect(mutate).toHaveBeenCalledTimes(1)
  expect(await selected(web)).toBe('deepseek-official')
  expect(search).toEqual({ ...saved, maxUses: 3 })
})

it('leaves explicit providers in force even with an older OpenRouter endpoint', async () => {
  const { ctx, mutate } = fixture(saved, 'deepseek-search-api')
  await restoreSearchRoute(ctx)
  expect(currentSearchRoute(ctx)).toBe('deepseek')
  expect(mutate).not.toHaveBeenCalled()
})

it('does not replace an environment selection', async () => {
  vi.stubEnv('DSH_WEB_SEARCH_PROVIDER', 'deepseek-search-api')
  const { ctx, mutate } = fixture(saved)
  await restoreSearchRoute(ctx)
  expect(currentSearchRoute(ctx)).toBe('deepseek')
  expect(mutate).not.toHaveBeenCalled()
})

it('refuses to move a literal key to another endpoint and allows changes that keep it there', async () => {
  const plain = fixture({}, undefined, true)
  await expect(applySearchRoute(plain.ctx, 'openrouter')).rejects.toThrow('web-search-deepseek.apiKey')
  expect(plain.mutate).not.toHaveBeenCalled()
  await applySearchRoute(plain.ctx, 'deepseek')
  expect(plain.search).toEqual({ maxUses: 3 })

  const routed = fixture(saved, 'deepseek-official', true)
  await applySearchRoute(routed.ctx, 'openrouter', 'deepseek/other')
  expect(routed.search).toMatchObject({ model: 'deepseek/other' })
  routed.mutate.mockClear()
  await expect(applySearchRoute(routed.ctx, 'deepseek')).rejects.toThrow('/settings reset web-search-deepseek')
  expect(routed.mutate).not.toHaveBeenCalled()
})

it('warns instead of routing a literal key to OpenRouter on its own, and accepts the explicit choice', async () => {
  const { ctx, web, mutate } = fixture(saved, undefined, true)
  await expect(restoreSearchRoute(ctx)).resolves.toContain('web-search-deepseek.apiKey')
  expect(mutate).not.toHaveBeenCalled()
  await applySearchRoute(ctx, 'openrouter', saved.model)
  expect(await selected(web)).toBe('deepseek-official')
})

it('returns a warning instead of failing when a higher config layer refuses the restored provider', async () => {
  const { ctx, web, search } = fixture(saved, undefined, false, 'web')
  const warning = await restoreSearchRoute(ctx)
  expect(warning).toContain('overridden by a home patch or command-line overlay')
  expect(warning).toContain('DeepSeek Search API')
  expect(warning).toContain('/search deepseek')
  expect(web).toEqual({ fetchProvider: 'http' })
  expect(search).toEqual({ ...saved, maxUses: 3 })
})

it('leaves the endpoint unchanged when the OpenRouter provider cannot be saved', async () => {
  const { ctx, search } = fixture({}, undefined, false, 'web')
  await expect(applySearchRoute(ctx, 'openrouter')).rejects.toThrow('overridden')
  expect(search).toEqual({ maxUses: 3 })
})

it('clears the saved endpoint even when the provider cannot be unpinned', async () => {
  const { ctx, search } = fixture(saved, 'deepseek-official', false, 'web')
  await expect(applySearchRoute(ctx, 'deepseek')).rejects.toThrow('overridden')
  expect(search).toEqual({ maxUses: 3 })
})

it('does not adopt an inherited endpoint', async () => {
  const { ctx, search, mutate } = fixture()
  Object.assign(search, saved)
  await restoreSearchRoute(ctx)
  expect(mutate).not.toHaveBeenCalled()
})

it('does not infer a route from missing settings or partial overrides', async () => {
  const empty = new Context()
  onTestFinished(() => empty.fiber.dispose())
  await restoreSearchRoute(empty)
  for (const overrides of [{}, { ...saved, apiKeyEnv: 'OTHER' }, { ...saved, model: undefined }, { ...saved, baseURL: 'https://openrouter.ai/api/v10' }]) {
    const { ctx, mutate, rows } = fixture(overrides)
    await restoreSearchRoute(ctx)
    rows.pop()
    await restoreSearchRoute(ctx)
    rows.pop()
    await restoreSearchRoute(ctx)
    expect(mutate).not.toHaveBeenCalled()
  }
})
