/**
 * `/search` routes under a command-line overlay that sets the `web` row, through the real `dsh`
 * launcher: a refused provider write neither stops the terminal from starting nor leaves a
 * half-applied OpenRouter route behind.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LiveTui } from './live-tui.ts'

const ENTER = '\r'
const CTRL_D = '\u0004'
/** The footer's model id: the terminal has drawn and the editor takes keys. */
const READY = 'cli-mock/cli-mock'
/** A higher layer that sets the `web` row, so the profile cannot store a search provider there. */
const WEB_OVERLAY = '- id: web\n  config:\n    fetchProvider: http\n'
/** The profile patch an OpenRouter selection left before it also stored `web.searchProvider`. */
const SAVED_ROUTE = [
  '- id: web-search-deepseek',
  '  config:',
  '    apiKeyEnv: OPENROUTER_API_KEY',
  '    baseURL: https://openrouter.ai/api/v1',
  '    model: deepseek/custom',
  '',
].join('\n')
const TEST_TIMEOUT_MS = 90_000

const cleanups: (() => Promise<unknown>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** One isolated workspace, its profile patch path, and the overlay every launch passes. */
async function workspace(): Promise<{ cwd: string; patch: string; overlay: string }> {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-tui-search-route-'))
  cleanups.push(() => rm(cwd, { recursive: true, force: true }))
  const overlay = join(cwd, 'web-overlay.yml')
  await writeFile(overlay, WEB_OVERLAY)
  return { cwd, overlay, patch: join(cwd, '.dsh', 'profiles', 'tui', 'cordis.patch.yml') }
}

async function launch(cwd: string, overlay: string): Promise<LiveTui> {
  const tui = new LiveTui(cwd, { patches: [overlay], env: { DSH_WEB_SEARCH_PROVIDER: undefined } })
  cleanups.push(() => tui.dispose())
  await tui.rendered(READY)
  return tui
}

async function quit(tui: LiveTui): Promise<void> {
  tui.send(CTRL_D)
  expect(await tui.waitExit()).toMatchObject({ code: 0 })
}

describe('tui profile search routes under a web overlay', () => {
  it('starts and warns when a saved OpenRouter route cannot be restored', async () => {
    const { cwd, patch, overlay } = await workspace()
    await mkdir(join(patch, '..'), { recursive: true })
    await writeFile(patch, SAVED_ROUTE)
    const tui = await launch(cwd, overlay)
    await tui.rendered('saved OpenRouter route was not restored')
    await quit(tui)
    await expect(readFile(patch, 'utf8')).resolves.toContain('baseURL: https://openrouter.ai/api/v1')
  }, TEST_TIMEOUT_MS)

  it('stores nothing when /search openrouter is refused, so the next launch is unaffected', async () => {
    const { cwd, patch, overlay } = await workspace()
    const first = await launch(cwd, overlay)
    first.send(`/search openrouter${ENTER}`)
    await first.rendered('overridden by a home patch')
    await quit(first)
    await expect(readFile(patch, 'utf8')).resolves.not.toContain('openrouter.ai')
    const second = await launch(cwd, overlay)
    await quit(second)
    expect(second.stdout()).not.toContain('was not restored')
  }, TEST_TIMEOUT_MS)
})
