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

  it('returns no supplemental models for a provider route the supplement does not extend', () => {
    expect(supplementModule.supplementalCatalogModels('deepseek')).toEqual([])
  })
})
