/** The `/plugins` picker and its rows: navigation, explanation, switching, locking, and failure reporting. */

import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { loadPluginTabs, switchPluginRow, type PluginRow, type PluginTabs } from '../src/catalog.ts'
import { PluginPrompt, type PluginSource } from '../src/plugin-prompt.ts'
import { createPalette } from '../src/style.ts'

const KEY = {
  up: '\u001b[A',
  down: '\u001b[B',
  left: '\u001b[D',
  right: '\u001b[C',
  pageUp: '\u001b[5~',
  pageDown: '\u001b[6~',
  enter: '\r',
  escape: '\u001b',
  space: ' ',
  tab: '\t',
} as const

function row(id: string, extra: Partial<PluginRow> = {}): PluginRow {
  return { id, kind: 'plugin', title: id, description: `${id} description`, usage: `${id} usage`, state: 'active', facts: [], enabled: true, ...extra }
}

/** Resolves once every pending microtask and timer-free continuation has run. */
const flush = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

function open(tabs: PluginTabs, source: Partial<PluginSource> = {}): { prompt: PluginPrompt; screen: () => string } {
  const palette = createPalette(true, false, 'truecolor')
  const prompt = new PluginPrompt(palette, tabs, {
    load: () => Promise.resolve(tabs),
    switch: () => Promise.resolve('switched'),
    ...source,
  })
  return { prompt, screen: () => prompt.render(60).join('\n') }
}

describe('PluginPrompt', () => {
  it('opens on the plugins when no bundle is listed and names an empty list', () => {
    const { prompt, screen } = open({ bundles: [], plugins: [row('a')] })
    const colored = createPalette(true, false, 'truecolor')
    expect(screen()).toContain('a description')
    expect(screen()).toContain('[Plugins (1)]')
    expect(screen()).toContain(`${colored.bold(colored.accent('❯'))} ${colored.success('[✓]')}`)
    prompt.handleInput(KEY.tab)
    expect(screen()).toContain('no bundles are listed')
    prompt.handleInput(KEY.enter)
    expect(screen()).not.toContain('turning')
    prompt.handleInput(KEY.right)
    expect(screen()).toContain('a description')
    const empty = open({ bundles: [], plugins: [] })
    empty.prompt.handleInput(KEY.down)
    empty.prompt.handleInput(KEY.pageDown)
    expect(empty.screen()).toContain('no bundles are listed')
    empty.prompt.handleInput(KEY.left)
    expect(empty.screen()).toContain('no plugins are listed')
    empty.prompt.invalidate()
    empty.prompt.handleInput('x')
    expect(empty.screen()).toContain('no plugins are listed')
  })

  it('scrolls a long list with the arrows and pages, wrapping at the ends', () => {
    const plugins = Array.from({ length: 20 }, (_, index) => row(`p${String(index)}`))
    const { prompt, screen } = open({ bundles: [], plugins })
    expect(screen()).toContain('(1/20)')
    prompt.handleInput(KEY.up)
    expect(screen()).toContain('(20/20)')
    expect(screen()).toContain('p19')
    expect(screen()).not.toContain('p0 ')
    prompt.handleInput(KEY.down)
    expect(screen()).toContain('(1/20)')
    prompt.handleInput(KEY.pageDown)
    prompt.handleInput(KEY.pageDown)
    prompt.handleInput(KEY.pageDown)
    expect(screen()).toContain('(20/20)')
    prompt.handleInput(KEY.pageUp)
    expect(screen()).toContain('(12/20)')
    prompt.handleInput(KEY.pageUp)
    prompt.handleInput(KEY.pageUp)
    prompt.handleInput(KEY.pageUp)
    expect(screen()).toContain('(1/20)')
  })

  it('settles with the confirmations of the changes made and ignores Esc while one runs', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const { prompt, screen } = open({ bundles: [], plugins: [row('a'), row('b', { enabled: false })] }, {
      switch: async (target) => { await gate; return `switched ${target.id}` },
    })
    prompt.handleInput(KEY.space)
    prompt.handleInput(KEY.enter)
    expect(screen()).toContain('turning a off…')
    prompt.handleInput(KEY.escape)
    release()
    await flush()
    expect(screen()).toContain('switched a')
    prompt.handleInput(KEY.escape)
    expect(await prompt.settled).toEqual(['switched a'])
    prompt.withdraw()
  })

  it('reports a failed change and a failed reread without losing the rows', async () => {
    let loads = 0
    const tabs = { bundles: [], plugins: [row('a')] }
    const { prompt, screen } = open(tabs, {
      switch: () => Promise.reject(new Error('disk full')),
      load: () => { loads += 1; return loads === 1 ? Promise.resolve({ bundles: [], plugins: [] }) : Promise.reject(new Error('profile unreadable')) },
    })
    prompt.handleInput(KEY.space)
    await flush()
    expect(screen()).toContain('disk full')
    expect(screen()).toContain('no plugins are listed')
    const failed = open(tabs, { load: () => Promise.reject(new Error('profile unreadable')) })
    failed.prompt.handleInput(KEY.space)
    await flush()
    expect(failed.screen()).toContain('could not reread the plugins: profile unreadable')
    expect(failed.screen()).toContain('a description')
    failed.prompt.withdraw()
    expect(await failed.prompt.settled).toEqual(['switched'])
  })

  it('keeps the highlight on the switched row after the reread', async () => {
    const rows = ['a', 'b', 'c'].map(id => row(id))
    const { prompt, screen } = open({ bundles: [], plugins: rows }, {
      load: () => Promise.resolve({ bundles: [], plugins: [rows[2] as PluginRow, rows[1] as PluginRow] }),
    })
    prompt.handleInput(KEY.down)
    prompt.handleInput(KEY.space)
    await flush()
    expect(screen()).toContain('b description')
  })
})

describe('plugin rows', () => {
  it('reads the bundle and plugin lists from the plugin manager and switches a row', async () => {
    const calls: unknown[] = []
    const ctx = {
      get: () => ({
        listBundles: () => Promise.resolve([
          { name: '@a/one', enabled: true, installed: false, optional: false, removable: false, availability: 'installation', readOnlyReason: 'management-required', error: { code: 'not-bundle', diagnostic: 'no patch' }, rows: Array.from({ length: 8 }, (_, index) => ({ rowId: String(index), moduleName: `@a/m${String(index)}`, meta: index === 0 ? { title: 'First' } : undefined })), overrides: ['shell'] },
          { name: '@a/two', enabled: false, installed: false, optional: false, removable: false, availability: 'missing', rows: [], overrides: [], error: { code: 'not-bundle' } },
          { name: '@a/three', enabled: false, installed: false, optional: false, removable: false, availability: 'installation', rows: [], overrides: [], listedByDefault: false },
        ]),
        listPlugins: () => Promise.resolve([
          { entryId: 'e', moduleName: '@a/e', enabled: false, fiberPhase: null, diagnostic: 'boom', readOnlyReason: 'unaddressable' },
          { entryId: 'f', moduleName: '@a/f', enabled: true, fiberPhase: null, patchId: 'f' },
        ]),
        setBundleEnabled: (...args: unknown[]) => { calls.push(['bundle', ...args]); return Promise.resolve({ changed: true, application: 'applied', stage: 'enable', target: '@a/one' }) },
        setPluginEnabled: (...args: unknown[]) => { calls.push(['plugin', ...args]); return Promise.resolve({ changed: true, application: 'applied', stage: 'enable', target: 'e' }) },
      }),
    } as never as Context
    const tabs = await loadPluginTabs(ctx)
    expect(tabs.bundles.map(bundle => bundle.id)).toEqual(['@a/one', '@a/two'])
    expect(tabs.bundles[0]).toMatchObject({ description: 'no description', state: '- · shipped', locked: 'required to manage plugins, so it stays on' })
    expect(tabs.bundles[0]?.facts).toContain('plugins First, @a/m1, @a/m2, @a/m3, @a/m4, @a/m5 … +2 more')
    expect(tabs.bundles[0]?.facts).toContain('configures built-in shell')
    expect(tabs.bundles[0]?.facts).toContain('problem not-bundle: no patch')
    expect(tabs.bundles[1]).toMatchObject({ state: '- · not installed', usage: expect.stringContaining('its plugins') as string, locked: 'not installed here; install it with /plugins add @a/two' })
    expect(tabs.bundles[1]?.facts).toContain('problem not-bundle')
    expect(tabs.plugins[0]).toMatchObject({ state: 'disabled', locked: 'not declared by the profile patch, so it cannot be switched here' })
    expect(tabs.plugins[1]).toMatchObject({ state: 'enabled' })
    expect(tabs.plugins[0]?.facts).toContain('startup failed: boom')
    await switchPluginRow(ctx, tabs.bundles[0] as PluginRow)
    await switchPluginRow(ctx, tabs.plugins[0] as PluginRow)
    expect(calls).toEqual([['bundle', '@a/one', false], ['plugin', 'e', true]])
  })

  it('names a missing plugin manager', async () => {
    const ctx = { get: () => undefined } as never as Context
    await expect(loadPluginTabs(ctx)).rejects.toThrow('plugin management is not mounted')
  })
})
