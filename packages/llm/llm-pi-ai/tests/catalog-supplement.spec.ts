import { afterEach, describe, expect, it, vi } from 'vitest'
import { catalogModels } from '../src/catalog.ts'
import * as supplementModule from '../src/catalog-supplement.ts'

afterEach(() => {
  vi.doUnmock('../src/catalog-supplement-data.ts')
  vi.resetModules()
})

describe('catalog supplement', () => {
  it('adds a supplemental model the installed catalog lacks', () => {
    const sibling = catalogModels('openai-codex').get('gpt-6-astra')!
    const spy = vi.spyOn(supplementModule, 'supplementalCatalogModels').mockReturnValue([
      { ...sibling, id: 'gpt-unreleased', name: 'GPT Unreleased' },
    ])
    expect(catalogModels('openai-codex').get('gpt-unreleased')?.name).toBe('GPT Unreleased')
    spy.mockRestore()
  })

  it('does not replace an installed catalog id when the supplement repeats it', () => {
    const installed = catalogModels('openai-codex').get('gpt-6-astra')
    expect(installed).toBeDefined()
    const spy = vi.spyOn(supplementModule, 'supplementalCatalogModels').mockReturnValue([
      { ...installed!, name: 'Supplement duplicate' },
    ])
    expect(catalogModels('openai-codex').get('gpt-6-astra')?.name).toBe('GPT-6 Astra')
    spy.mockRestore()
  })

  it('returns the route models when a supplement extends a provider route', async () => {
    const sibling = catalogModels('openai-codex').get('gpt-6-astra')!
    const entry = { ...sibling, id: 'gpt-unreleased', name: 'GPT Unreleased' }
    vi.doMock('../src/catalog-supplement-data.ts', () => ({
      CATALOG_SUPPLEMENT: { 'openai-codex': { [entry.id]: entry } },
    }))
    vi.resetModules()
    const mocked = await import('../src/catalog-supplement.ts')
    expect(mocked.supplementalCatalogModels('openai-codex')).toEqual([entry])
  })

  it.each([
    { id: 'claude-opus-5-6', name: 'Claude Opus 5.6', cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } },
    { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6', cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } },
  ])('lists $name under Anthropic with its request limits and pricing', ({ id, name, cost }) => {
    expect(catalogModels('anthropic').get(id)).toMatchObject({
      id,
      name,
      provider: 'anthropic',
      api: 'anthropic-messages',
      input: ['text', 'image'],
      contextWindow: 1000000,
      maxTokens: 128000,
      cost,
      thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      compat: { forceAdaptiveThinking: true, supportsTemperature: false },
    })
  })

  it('supplements the OpenRouter DeepSeek V4.1 Flash 1214 model with its listed pricing', () => {
    const model = catalogModels('openrouter').get('deepseek/deepseek-v4.1-flash-1214')
    expect(model).toMatchObject({
      id: 'deepseek/deepseek-v4.1-flash-1214',
      name: 'DeepSeek: DeepSeek V4.1 Flash 1214',
      provider: 'openrouter',
      api: 'openai-completions',
      contextWindow: 1048576,
      maxTokens: 393216,
      cost: { input: 0.15, output: 0.6, cacheRead: 0.003 },
      thinkingLevelMap: { off: 'none', low: 'low', high: 'high', max: 'max' },
    })
  })

  it('returns no supplemental models for a provider route the supplement does not extend', () => {
    expect(supplementModule.supplementalCatalogModels('deepseek')).toEqual([])
  })
})
