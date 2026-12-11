/** Human host-selection command results for each selection and failure shape. */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { HarnessError } from '@deepseek-ai/dsh-error'
import * as HostCommand from '../src/index.ts'

const USAGE = 'Use /host to list hosts, /host <local alias> to return locally, or /host <handle> <absolute directory> to select a host.'

/** A selection the fake service reports as current. */
interface Selection {
  readonly host: string
  readonly cwd: string
}

interface Fixture {
  /** Invoke the registered command with one raw input line. */
  run(rawInput: string): Promise<{ kind: string; text?: string }>
  /** Dispose the composed context. */
  disposal: Promise<void>
}

/**
 * Mount only the command runtime and the host command over a fake selection service.
 * @param set - replacement for the service's selection write.
 * @param selection - current selection the fake service reports, if any.
 * @returns the command runner and its disposal.
 */
async function mount(
  set: (session: unknown, target: unknown) => Promise<unknown>,
  selection?: Selection,
): Promise<Fixture> {
  const ctx = new Context()
  ctx.provide('toolExecHosts', {
    localAlias: 'local',
    selectionOf: () => selection,
    hosts: () => [{ handle: 'build', displayName: 'Build box' }],
    set,
  } as never)
  await ctx.plugin(CommandRuntime)
  await ctx.plugin(HostCommand)
  const agent = { id: 'host-command-owner', session: { id: 'host-command-owner' } } as unknown as Agent
  const handler = ctx.commands.find(agent, 'host')!.handler
  return {
    run: rawInput => handler({ agent, commandId: 'command-1' as never, rawInput, attachments: [], signal: new AbortController().signal }) as never,
    disposal: ctx.fiber.dispose(),
  }
}

const fixtures: Fixture[] = []

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.disposal
})

describe('/host command results', () => {
  it('lists the current local selection and the available hosts', async () => {
    const fixture = await mount(() => Promise.resolve(undefined))
    fixtures.push(fixture)

    expect(await fixture.run('')).toEqual({
      kind: 'success', text: 'Current: "local" (local machine)\nAvailable: "build" ("Build box")',
    })
  })

  it('lists a selected remote host with its directory and escapes control characters', async () => {
    const fixture = await mount(() => Promise.resolve(undefined), { host: 'build\u009b31m', cwd: '/srv/repo\u007f' })
    fixtures.push(fixture)

    const result = await fixture.run('')
    expect(result.text).toContain('Current: "build\\u009b31m" "/srv/repo\\u007f"')
    expect(result.text).not.toContain('\u009b')
  })

  it('rejects a directory for the local alias and a missing directory for a remote host', async () => {
    const fixture = await mount(() => Promise.resolve(undefined))
    fixtures.push(fixture)

    expect(await fixture.run('local /tmp')).toEqual({ kind: 'error', text: USAGE })
    expect(await fixture.run('build')).toEqual({ kind: 'error', text: USAGE })
  })

  it('reports the committed remote and local selections', async () => {
    const remote: Selection = { host: 'build', cwd: '/srv/repo with spaces' }
    const fixture = await mount(() => Promise.resolve(remote))
    fixtures.push(fixture)
    expect(await fixture.run('build /srv/repo with spaces')).toEqual({
      kind: 'success', text: 'Tool calls will run on "build" in "/srv/repo with spaces".',
    })

    const local = await mount(() => Promise.resolve(undefined))
    fixtures.push(local)
    expect(await local.run('local')).toEqual({ kind: 'success', text: 'Tool calls will run on the local machine.' })
  })

  it.each([
    ['HOST_SWITCH_AFTER_WORKTREE', 'This Session used a worktree and cannot switch hosts. Start a new Session.'],
    ['TOOL_EXEC_HOST_SELECTION_INVALID', 'The host or directory is invalid. Run /host to list hosts and supply an existing absolute directory.'],
    ['EXEC_HOST_ALIAS_CONFLICT', 'An execution host conflicts with the local alias. Change its configured handle or local alias.'],
  ] as const)('reports the %s rejection with its own message', async (code, text) => {
    const fixture = await mount(() => Promise.reject(new HarnessError('rejected', code)))
    fixtures.push(fixture)

    expect(await fixture.run('build /srv/repo')).toEqual({ kind: 'error', text })
  })

  it('reports an unclassified selection failure without hiding it', async () => {
    const fixture = await mount(() => Promise.reject(new Error('connection dropped')))
    fixtures.push(fixture)

    expect(await fixture.run('build /srv/repo')).toEqual({
      kind: 'error',
      text: 'Could not select the execution host. Check its connection and directory, then run /host to inspect the selection before retrying.',
    })
  })
})
