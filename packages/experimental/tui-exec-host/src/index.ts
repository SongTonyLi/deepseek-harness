/** Human selection of the execution host for the current Session. @module */
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type { ExecHostOpenStage } from '@deepseek-ai/dsh-exec-host'
import { ExecHostSelectionError, type AllowedHost } from '@deepseek-ai/dsh-exec-host-policy'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ExecHostFiles } from '@deepseek-ai/dsh-fs-exec-host'

/** Cordis plugin name. */
export const name = 'tui-exec-host'
/** Services required for a human selection. */
export const inject = ['commands', 'execHostPolicy', 'execHosts']

const usage = 'Use /host to list hosts, /host <local alias> to return locally, or /host <handle> <absolute directory> to select a host.'

const openStages: Record<ExecHostOpenStage, string> = {
  connect: 'Connecting…',
  platform: 'Checking platform…',
  node: 'Preparing Node.js…',
  daemon: 'Preparing execution service…',
  ripgrep: 'Preparing ripgrep…',
  start: 'Starting execution service…',
}

/** Quote provider-controlled text without emitting terminal control characters. */
function display(value: string): string {
  return JSON.stringify(value).replace(/[\u007f-\u009f]/gu, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/**
 * Check one directory on a registered execution host, opening its connection first so the open reports its progress.
 * @param ctx - context holding the execution-host registry.
 * @param handle - registered execution host handle.
 * @param cwd - absolute directory the person named.
 * @param signal - cancels the open and the check.
 * @param progress - receives the stages of the open.
 * @returns the canonical directory the execution host reports.
 * @throws ExecHostSelectionError when the host is not registered or the path is missing or is not a directory.
 */
async function checkDirectory(
  ctx: Context, handle: string, cwd: string, signal: AbortSignal, progress: (stage: ExecHostOpenStage) => void,
): Promise<string> {
  const registry = ctx.execHosts
  if (!registry.list().some(host => host.handle === handle)) {
    throw new ExecHostSelectionError(`unknown host ${JSON.stringify(handle)}`)
  }
  const execHost = registry.handle(handle)
  await registry.capabilities(execHost, { signal, progress: { stage: progress, log() {} } })
  const files = new ExecHostFiles(registry).files(execHost)
  try {
    const target = await files.resolve(cwd, { signal })
    if ((await files.stat(target, signal))?.type === 'directory') return files.processPath(target)
  } catch (error: unknown) {
    if (!(error instanceof HarnessError) || (error.code !== 'FS_NOT_FOUND' && error.code !== 'FS_NOT_DIRECTORY')) throw error
  }
  throw new ExecHostSelectionError(`${JSON.stringify(cwd)} is not a directory on host ${JSON.stringify(handle)}`)
}

async function execute(ctx: Context, invocation: CommandInvocation, lifetime: AbortSignal): Promise<CommandResult> {
  const policy = ctx.execHostPolicy
  const { agent } = invocation
  const registered = ctx.execHosts.list().filter(host => host.handle !== policy.localAlias)
  const input = invocation.rawInput.trim()
  if (input === '') {
    const current = policy.currentHost(agent.session)
    const where = current.kind === 'local'
      ? `Current: ${display(policy.localAlias)} (local machine)`
      : `Current: ${display(current.id)} ${display(current.cwd)}`
    const hosts = [
      `${display(policy.localAlias)} ("Local machine")`,
      ...registered.map(host => `${display(host.handle)} (${display(host.displayName)})`),
    ]
    return { kind: 'success', text: `${where}\nAvailable: ${hosts.join(', ')}` }
  }
  const match = /^(\S+)(?:\s+([\s\S]+))?$/u.exec(input)
  /* v8 ignore next -- a trimmed non-empty input always matches `^\S+` */
  if (match === null || match[1] === undefined) return { kind: 'error', text: usage }
  const handle = match[1]
  const cwd = match[2]
  if (handle === policy.localAlias ? cwd !== undefined : cwd === undefined) return { kind: 'error', text: usage }
  const signal = AbortSignal.any([invocation.signal, lifetime])
  const previous = policy.allowedHosts(agent.session)
  let recorded = false
  try {
    if (ctx.execHosts.list().some(host => host.handle === policy.localAlias)) {
      return { kind: 'error', text: 'An execution host conflicts with the local alias. Change its configured handle or local alias.' }
    }
    let target: AllowedHost = { kind: 'local' }
    if (cwd !== undefined) {
      if (!isAbsolute(cwd)) throw new ExecHostSelectionError(`directory ${JSON.stringify(cwd)} of host ${JSON.stringify(handle)} must be absolute`)
      const directory = await checkDirectory(ctx, handle, cwd, signal, (stage) => {
        if (!invocation.signal.aborted) {
          ctx.emit('commands/progress', { agent, text: `/host: ${openStages[stage]}` })
        }
      })
      signal.throwIfAborted()
      target = { kind: 'exec-host', id: handle, cwd: directory }
    }
    // The human choice makes the selected machine the Session's only one, so the model gets no host-switching tools.
    policy.setAllowedHosts(agent.session, [target])
    recorded = true
    await policy.setCurrentHost(agent, target, signal)
    return { kind: 'success', text: target.kind === 'local'
      ? 'Tool calls will run on the local machine.'
      : `Tool calls will run on ${display(target.id)} in ${display(target.cwd)}.` }
  } catch (error: unknown) {
    // A refused selection leaves the Session's earlier list in force.
    if (recorded) policy.setAllowedHosts(agent.session, previous)
    if (error instanceof HarnessError && error.code === 'WORKTREE_HOST_UNSUPPORTED') {
      return { kind: 'error', text: 'The Session\'s directory is in a worktree, so it cannot switch hosts. Start a new Session outside the worktree.' }
    }
    if (error instanceof HarnessError && error.code === 'EXEC_HOST_SELECTION_INVALID') {
      return { kind: 'error', text: 'The host or directory is invalid. Run /host to list hosts and supply an existing absolute directory.' }
    }
    return { kind: 'error', text: 'Could not select the execution host. Check its connection and directory, then run /host to inspect the selection before retrying.' }
  }
}

/** Register a human-only command and drain entered operations during disposal. @param ctx - command, host, and policy services. */
export function apply(ctx: Context): void {
  const active = new Set<Promise<CommandResult>>()
  const lifetime = new AbortController()
  const selecting = new Set<CommandInvocation['agent']['session']>()
  ctx.effect(function* () {
    yield async () => {
      lifetime.abort(new Error('tui-exec-host disposed'))
      await Promise.allSettled(active)
    }
    yield ctx.commands.register({
      name: 'host', description: 'Choose the execution host for this Session',
      input: { hint: 'host handle and absolute directory, or local alias' },
      handler: (invocation) => {
        const session = invocation.agent.session
        const changesSelection = invocation.rawInput.trim() !== ''
        if (changesSelection && selecting.has(session)) {
          return { kind: 'error', text: 'A host selection is still running for this Session. Wait for it to finish, then run /host before retrying.' }
        }
        if (changesSelection) selecting.add(session)
        const operation = execute(ctx, invocation, lifetime.signal)
        active.add(operation)
        const retire = (): void => {
          active.delete(operation)
          if (changesSelection) selecting.delete(session)
        }
        void operation.then(retire, retire)
        return operation
      },
    })
  }, 'tui-exec-host.command')
}
