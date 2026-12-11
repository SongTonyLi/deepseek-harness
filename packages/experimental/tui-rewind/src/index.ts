/** Human-only terminal command for rewinding the receiving Session. @module */
import type { Context } from '@deepseek-ai/cordis'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-client-ui-rewind'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'

/** Cordis plugin name. */
export const name = 'tui-rewind'
/** Shared command registry and rewind service required by the adapter. */
export const inject = ['commands', 'rewind']

const usage = 'Usage: /rewind <message-id>'
const handoff = (sessionId: string): string => `Open a new terminal in the same Harness home and run: dsh --profile tui --resume ${sessionId}`

/** Translate Remote failures without hiding a child published before the failure. */
function failure(error: unknown): CommandResult {
  const remote = remoteErrorOf(error)
  if (remote === undefined) throw error
  if (remote.code === 'session/workspace-attach-failed') {
    const sessionId = String(remote.details.sessionId)
    return {
      kind: 'error',
      text: `Rewind failed (${remote.code}): the child Session ${sessionId} was created but Workspace attachment failed. The source was not archived. Resume the child with: dsh --profile tui --resume ${sessionId}`,
    }
  }
  if (remote.code === 'session/fork-unavailable' || remote.code === 'session/not-found'
    || remote.code === 'gateway/bad-request' || remote.code === 'rewind/in-flight') {
    return { kind: 'error', text: `Rewind failed (${remote.code}): ${remote.message}.` }
  }
  return {
    kind: 'error',
    text: `Rewind failed (${remote.code}): ${remote.message}. Inspect the stored Session before retrying.`,
  }
}

async function execute(ctx: Context, invocation: CommandInvocation): Promise<CommandResult> {
  const input = invocation.rawInput.trim()
  if (!/^\S+$/u.test(input)) return { kind: 'error', text: usage }
  if (invocation.agent.status !== 'idle') {
    return { kind: 'error', text: 'Wait for this Session to become idle before rewinding it.' }
  }
  try {
    const result = await ctx.rewind.rewind({
      sessionId: invocation.agent.session.id,
      retractedUserMessageId: brandString<MessageId>(input),
    })
    const archive = result.sourceArchived
      ? `Archived source Session ${invocation.agent.session.id}.`
      : 'Source archive failed; the source remains visible. Check Workspace storage before retrying the archive.'
    return { kind: 'success', text: `Created rewind Session ${result.newSessionId}.\n${archive}\n${handoff(result.newSessionId)}` }
  } catch (error: unknown) {
    return failure(error)
  }
}

/** Register `/rewind` and drain entered rewinds before releasing the registry. @param ctx - command and rewind services. */
export function apply(ctx: Context): void {
  const active = new Set<Promise<CommandResult>>()
  ctx.effect(function* () {
    yield async () => { await Promise.allSettled(active) }
    yield ctx.commands.register({
      name: 'rewind',
      description: 'Continue before a sent message in a new Session',
      input: { hint: '<message-id>' },
      handler: (invocation) => {
        const operation = execute(ctx, invocation)
        active.add(operation)
        const retire = (): void => { active.delete(operation) }
        void operation.then(retire, retire)
        return operation
      },
    })
  }, 'tui-rewind.command')
}
