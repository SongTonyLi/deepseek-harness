import * as Cordis from '@deepseek-ai/cordis'
import type { ClientBundleRequire, DshClientModuleManifest } from '@deepseek-ai/dsh-package-manifest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Zod from 'zod'
import { PLATFORM_MODULES, STATIC_MODULE_MANIFEST_EXPORT } from '../src/platform.ts'

const STORE = '@deepseek-ai/dsh-client-store'
const CREDENTIAL_MASK = '@deepseek-ai/dsh-util-credential-mask'
/** What mocked `staticLinked` packages export as their manifest; a source import carries none. */
const manifests = vi.hoisted((): { store: unknown; credentialMask: unknown } => ({
  store: undefined,
  credentialMask: undefined,
}))

vi.mock('@deepseek-ai/dsh-client-store', () => ({ get [STATIC_MODULE_MANIFEST_EXPORT]() { return manifests.store } }))
vi.mock('@deepseek-ai/dsh-util-credential-mask', () => ({ get [STATIC_MODULE_MANIFEST_EXPORT]() { return manifests.credentialMask } }))

afterEach(() => { vi.resetModules() })

async function seed(
  storeManifest: unknown,
  maskManifest: unknown,
): Promise<readonly DshClientModuleManifest[]> {
  manifests.store = storeManifest
  manifests.credentialMask = maskManifest
  const { getStaticModules } = await import('../src/seed.ts')
  return getStaticModules()
}

describe('Web shell seed', () => {
  it('registers Cordis, Zod, client-store, and credential-mask manifests, and no id of the React row', async () => {
    const storeManifest: DshClientModuleManifest = { id: STORE, factory: () => ({}) }
    const maskManifest: DshClientModuleManifest = { id: CREDENTIAL_MASK, factory: () => ({}) }
    const seeded = await seed(storeManifest, maskManifest)
    expect(seeded.map(module => module.id)).toEqual(['@deepseek-ai/cordis', 'zod', STORE, CREDENTIAL_MASK])
    const require: ClientBundleRequire = Object.assign(
      (specifier: string): unknown => { throw new Error(`a shell seed requires no module, got ${specifier}`) },
      {
        async: (specifier: string): Promise<unknown> => Promise.reject(new Error(`a shell seed requires no module, got ${specifier}`)),
        asset: (reference: string): string => reference,
      },
    )
    expect(seeded[0]?.factory(require)).toBe(Cordis)
    expect(seeded[1]?.factory(require)).toBe(Zod)
    expect(seeded[2]).toBe(storeManifest)
    expect(seeded[3]).toBe(maskManifest)
    // The other platform modules arrive from Client rows; a seeded `provides` would be rejected at registration.
    const rows = PLATFORM_MODULES.filter(id => !seeded.some(module => module.id === id))
    expect(rows).toEqual(expect.arrayContaining(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@tanstack/react-virtual']))
    expect(seeded.every(module => module.provides === undefined)).toBe(true)
  })

  it('rejects a staticLinked module that was not built with staticLinked', async () => {
    const validMask: DshClientModuleManifest = { id: CREDENTIAL_MASK, factory: () => ({}) }
    await expect(seed(undefined, validMask)).rejects.toThrow(`web boot: ${STORE} must be built with staticLinked before shell assembly`)
    await expect(seed({ id: 'another', factory: () => ({}) }, validMask)).rejects.toThrow('must be built with staticLinked')
    await expect(seed({ id: STORE, factory: () => ({}) }, undefined)).rejects.toThrow(`web boot: ${CREDENTIAL_MASK} must be built with staticLinked before shell assembly`)
  })
})
