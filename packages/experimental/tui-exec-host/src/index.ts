/** Human selection of the execution host for the current Session. @module */
import type { Context } from '@deepseek-ai/cordis'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type { ExecHostOpenStage } from '@deepseek-ai/dsh-exec-host'
import type {} from '@deepseek-ai/dsh-tool-exec-host'
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Cordis plugin name. */
export const name = 'tui-exec-host'
/** Services required for a human selection. */
export const inject = ['commands', 'toolExecHosts']

const usage = 'Use /host to list hosts, /host <local alias> to return locally, or /host <handle> <absolute directory> to select a host.'

const openStages: Record<ExecHostOpenStage, string> = {
  connect: 'Connecting…',
  platform: 'Checking platform…',
  node: 'Setting up Node.js…',
  daemon: 'Setting up execution service…',
  ripgrep: 'Setting up search…',
  start: 'Starting execution service…',
}

/** Quote provider-controlled text without emitting terminal control characters. */
function display(value: string): string {
  return JSON.stringify(value).replace(/[\u007f-\u009f]/gu, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

async function execute(ctx: Context, invocation: CommandInvocation): Promise<CommandResult> {
  const service = ctx.toolExecHosts
  const input = invocation.rawInput.trim()
  if (input === '') {
    const selected = service.selectionOf(invocation.agent.session)
    const current = selected === undefined
      ? `Current: ${display(service.localAlias)} (local machine)`
      : `Current: ${display(selected.host)} ${display(selected.cwd)}`
    const hosts = service.hosts().map(host => `${display(host.handle)} (${display(host.displayName)})`)
    return { kind: 'success', text: `${current}\nAvailable: ${hosts.join(', ')}` }
  }
  const match = /^(\S+)(?:\s+([\s\S]+))?$/u.exec(input)
  /* v8 ignore next -- a trimmed non-empty input always matches `^\S+` */
  if (match === null || match[1] === undefined) return { kind: 'error', text: usage }
  const handle = match[1]
  const cwd = match[2]
  if (handle === service.localAlias ? cwd !== undefined : cwd === undefined) return { kind: 'error', text: usage }
  try {
    const selection = await service.set(invocation.agent.session, cwd === undefined ? undefined : { host: handle, cwd }, {
      stage(stage) {
        if (!invocation.signal.aborted) {
          ctx.emit('commands/progress', { agent: invocation.agent, text: `/host: ${openStages[stage]}` })
        }
      },
      log() {},
    })
    return { kind: 'success', text: selection === undefined
      ? 'Tool calls will run on the local machine.'
      : `Tool calls will run on ${display(selection.host)} in ${display(selection.cwd)}.` }
  } catch (error: unknown) {
    if (error instanceof HarnessError && error.code === 'HOST_SWITCH_AFTER_WORKTREE') {
      return { kind: 'error', text: 'This Session used a worktree and cannot switch hosts. Start a new Session.' }
    }
    if (error instanceof HarnessError && error.code === 'TOOL_EXEC_HOST_SELECTION_INVALID') {
      return { kind: 'error', text: 'The host or directory is invalid. Run /host to list hosts and supply an existing absolute directory.' }
    }
    if (error instanceof HarnessError && error.code === 'EXEC_HOST_ALIAS_CONFLICT') {
      return { kind: 'error', text: 'An execution host conflicts with the local alias. Change its configured handle or local alias.' }
    }
    return { kind: 'error', text: 'Could not select the execution host. Check its connection and directory, then run /host to inspect the selection before retrying.' }
  }
}

/** Register a human-only command and drain entered operations during disposal. @param ctx - command and selection services. */
export function apply(ctx: Context): void {
  const active = new Set<Promise<CommandResult>>()
  const selecting = new Set<CommandInvocation['agent']['session']>()
  ctx.effect(function* () {
    yield async () => { await Promise.allSettled(active) }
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
        const operation = execute(ctx, invocation)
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
