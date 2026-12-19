/** Human host-selection command results for each selection and failure shape. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { AllowedHost } from '@deepseek-ai/dsh-exec-host-policy'
import * as HostCommand from '../src/index.ts'

const USAGE = 'Use /host to list hosts, /host <local alias> to return locally, or /host <handle> <absolute directory> to select a host.'
const INVALID = 'The host or directory is invalid. Run /host to list hosts and supply an existing absolute directory.'

interface Options {
  /** Machine the fake policy reports as current. */
  readonly current?: AllowedHost
  /** Registered execution hosts. */
  readonly hosts?: readonly { handle: string; displayName: string }[]
  /** Directories of the host, by requested path; the value is the canonical path. Any other path is absent. */
  readonly directories?: Readonly<Record<string, string>>
  /** Replacement for the policy's `setCurrentHost`. */
  readonly setCurrentHost?: (agent: Agent, host: AllowedHost, signal?: AbortSignal) => Promise<void>
  /** Error the host's directory resolution throws instead of answering. */
  readonly resolveError?: Error
  /** Replacement for opening a host's connection. */
  readonly open?: (handle: string, progress: { stage(stage: 'connect' | 'node'): void }) => Promise<void>
}

interface Fixture {
  /** Invoke the registered command with one raw input line. */
  run(rawInput: string, signal?: AbortSignal): Promise<{ kind: string; text?: string }>
  /** Calls the fake policy and registry received. */
  readonly policy: { setAllowedHosts: ReturnType<typeof vi.fn>; setCurrentHost: ReturnType<typeof vi.fn> }
  readonly opened: string[]
  readonly progress: string[]
  /** Dispose the composed context. */
  dispose(): Promise<void>
}

/**
 * Mount only the command runtime and the host command over a fake policy service and execution-host registry.
 * @param options - what the fakes report and do.
 * @returns the command runner, the recorded calls, and its disposal.
 */
async function mount(options: Options = {}): Promise<Fixture> {
  const ctx = new Context()
  const hosts = options.hosts ?? [{ handle: 'build', displayName: 'Build box' }]
  const directories = options.directories ?? { '/srv/repo': '/srv/repo' }
  let allowed: readonly AllowedHost[] = [{ kind: 'local' }]
  const opened: string[] = []
  const policy = {
    setAllowedHosts: vi.fn((_session: unknown, list: readonly AllowedHost[]) => { allowed = list }),
    setCurrentHost: vi.fn(options.setCurrentHost ?? (() => Promise.resolve())),
  }
  ctx.provide('execHostPolicy', {
    localAlias: 'local',
    currentHost: () => options.current ?? { kind: 'local' },
    allowedHosts: () => allowed,
    ...policy,
  } as never)
  const info = (type: string) => ({ version: '1', type, size: 0, mode: 0 })
  ctx.provide('execHosts', {
    list: () => hosts,
    handle: (handle: string) => handle,
    limits: { maxMessageBytes: 1 << 20 },
    capabilities: async (handle: string, { progress }: { progress: { stage(stage: 'connect' | 'node'): void } }) => {
      opened.push(handle)
      await options.open?.(handle, progress)
    },
    // The fake host runs the file operations the command asks for against `directories`.
    define: () => (_handle: string, request: { op: string; path: string }) => {
      if (request.op === 'resolve' && options.resolveError !== undefined) return Promise.reject(options.resolveError)
      return Promise.resolve(
        request.op === 'resolve'
          ? { display: request.path, real: directories[request.path] ?? request.path }
          : Object.values(directories).includes(request.path) ? info('directory') : null,
      )
    },
  } as never)
  await ctx.plugin(CommandRuntime)
  await ctx.plugin(HostCommand)
  const progress: string[] = []
  ctx.on('commands/progress', ({ text }) => { progress.push(text) })
  const agent = { id: 'host-command-owner', session: { id: 'host-command-owner' } } as unknown as Agent
  const handler = ctx.commands.find(agent, 'host')!.handler
  return {
    run: (rawInput, signal = new AbortController().signal) => handler({ agent, commandId: 'command-1' as never, rawInput, attachments: [], signal }) as never,
    policy, opened, progress,
    dispose: () => ctx.fiber.dispose(),
  }
}

const fixtures: Fixture[] = []

async function mounted(options?: Options): Promise<Fixture> {
  const fixture = await mount(options)
  fixtures.push(fixture)
  return fixture
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.dispose()
})

describe('/host command results', () => {
  it('lists the current local selection and the available hosts', async () => {
    const fixture = await mounted()

    expect(await fixture.run('')).toEqual({
      kind: 'success', text: 'Current: "local" (local machine)\nAvailable: "local" ("Local machine"), "build" ("Build box")',
    })
  })

  it('lists a selected remote host with its directory and escapes control characters', async () => {
    const fixture = await mounted({ current: { kind: 'exec-host', id: 'build\u009b31m', cwd: '/srv/repo\u007f' } })

    const result = await fixture.run('')
    expect(result.text).toContain('Current: "build\\u009b31m" "/srv/repo\\u007f"')
    expect(result.text).not.toContain('\u009b')
  })

  it('rejects a directory for the local alias and a missing directory for a remote host', async () => {
    const fixture = await mounted()

    expect(await fixture.run('local /tmp')).toEqual({ kind: 'error', text: USAGE })
    expect(await fixture.run('build')).toEqual({ kind: 'error', text: USAGE })
    expect(fixture.policy.setAllowedHosts).not.toHaveBeenCalled()
  })

  it('makes the checked host the Session\'s only machine and selects the canonical directory', async () => {
    const fixture = await mounted({ directories: { '/srv/repo with spaces': '/srv/real repo' } })

    expect(await fixture.run('build /srv/repo with spaces')).toEqual({
      kind: 'success', text: 'Tool calls will run on "build" in "/srv/real repo".',
    })
    const target = { kind: 'exec-host', id: 'build', cwd: '/srv/real repo' }
    expect(fixture.policy.setAllowedHosts).toHaveBeenCalledExactlyOnceWith(expect.anything(), [target])
    expect(fixture.policy.setCurrentHost).toHaveBeenCalledExactlyOnceWith(expect.anything(), target, expect.any(AbortSignal))
    expect(fixture.opened).toEqual(['build'])
  })

  it('returns to the local machine as the Session\'s only machine without contacting a host', async () => {
    const fixture = await mounted()

    expect(await fixture.run('local')).toEqual({ kind: 'success', text: 'Tool calls will run on the local machine.' })
    expect(fixture.policy.setAllowedHosts).toHaveBeenCalledExactlyOnceWith(expect.anything(), [{ kind: 'local' }])
    expect(fixture.policy.setCurrentHost).toHaveBeenCalledExactlyOnceWith(expect.anything(), { kind: 'local' }, expect.any(AbortSignal))
    expect(fixture.opened).toEqual([])
  })

  it('reports the open stages of the host while it connects', async () => {
    const fixture = await mounted({ open: (_handle, progress) => {
      progress.stage('connect')
      progress.stage('node')
      return Promise.resolve()
    } })

    expect((await fixture.run('build /srv/repo')).kind).toBe('success')
    expect(fixture.progress).toEqual(['/host: Connecting…', '/host: Preparing Node.js…'])
  })

  it.each([
    ['a relative directory', 'build relative/dir', undefined],
    ['an unregistered host', 'other /srv/repo', undefined],
    ['a missing directory', 'build /srv/missing', 'build'],
    ['a path that is not a directory', 'build /srv/file', 'build'],
  ] as const)('refuses %s as invalid before recording anything', async (_label, input, opened) => {
    const fixture = await mounted()

    expect(await fixture.run(input)).toEqual({ kind: 'error', text: INVALID })
    expect(fixture.opened).toEqual(opened === undefined ? [] : [opened])
    expect(fixture.policy.setAllowedHosts).not.toHaveBeenCalled()
    expect(fixture.policy.setCurrentHost).not.toHaveBeenCalled()
  })

  it.each(['FS_NOT_FOUND', 'FS_NOT_DIRECTORY'])('refuses a directory the host reports as %s', async (code) => {
    const resolveError = Object.assign(new HarnessError('run failed', 'EXEC_HOST_RUN_FAILED'), { remote: { code, message: 'no such directory' } })
    const fixture = await mounted({ resolveError })

    expect(await fixture.run('build /srv/repo')).toEqual({ kind: 'error', text: INVALID })
    expect(fixture.policy.setAllowedHosts).not.toHaveBeenCalled()
  })

  it('does not report open stages after the command was cancelled', async () => {
    const cancel = new AbortController()
    const fixture = await mounted({ open: (_handle, progress) => {
      cancel.abort(new Error('stop watching'))
      progress.stage('connect')
      return Promise.resolve()
    } })

    expect((await fixture.run('build /srv/repo', cancel.signal)).kind).toBe('error')
    expect(fixture.progress).toEqual([])
    expect(fixture.policy.setAllowedHosts).not.toHaveBeenCalled()
  })

  it('refuses a registered host that has the name of the local alias', async () => {
    const fixture = await mounted({ hosts: [{ handle: 'local', displayName: 'Impostor' }] })

    expect(await fixture.run('local')).toEqual({
      kind: 'error', text: 'An execution host conflicts with the local alias. Change its configured handle or local alias.',
    })
    expect(fixture.policy.setAllowedHosts).not.toHaveBeenCalled()
  })

  it.each([
    ['WORKTREE_HOST_UNSUPPORTED', 'The Session\'s directory is in a worktree, so it cannot switch hosts. Start a new Session outside the worktree.'],
    ['EXEC_HOST_SELECTION_INVALID', INVALID],
  ] as const)('reports the %s rejection with its own message and restores the earlier list', async (code, text) => {
    const fixture = await mounted({ setCurrentHost: () => Promise.reject(new HarnessError('rejected', code)) })

    expect(await fixture.run('build /srv/repo')).toEqual({ kind: 'error', text })
    expect(fixture.policy.setAllowedHosts).toHaveBeenCalledTimes(2)
    expect(fixture.policy.setAllowedHosts).toHaveBeenLastCalledWith(expect.anything(), [{ kind: 'local' }])
  })

  it('reports an unclassified selection failure without hiding it', async () => {
    const fixture = await mounted({ open: () => Promise.reject(new Error('connection dropped')) })

    expect(await fixture.run('build /srv/repo')).toEqual({
      kind: 'error',
      text: 'Could not select the execution host. Check its connection and directory, then run /host to inspect the selection before retrying.',
    })
    expect(fixture.policy.setAllowedHosts).not.toHaveBeenCalled()
  })
})
