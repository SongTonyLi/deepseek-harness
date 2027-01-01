/**
 * Permanent deletion of inactive Sessions from the terminal.
 * @module @deepseek-ai/dsh-tui-app/delete-session
 */

import { stripVTControlCharacters } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import { WorkspaceSessionReleaseTimeoutError } from '@deepseek-ai/dsh-workspace'
import type { PickItem, PickOptions } from './prompts.ts'
import { describeSession, listSessionChoices } from './sessions.ts'
import { describeFailure } from './transcript.ts'

interface DeleteSessionUI {
  held(): readonly SessionId[]
  abandoned(): boolean
  pick(title: string, items: readonly PickItem[], options?: PickOptions): Promise<PickItem | undefined>
  notice(message: string, tone?: 'success' | 'error'): void
}

/**
 * Confirm deletion of an inactive Session through the workspace registry.
 * A view change cancels deletion until the registry checks its locks.
 * @param ctx - terminal services.
 * @param currentId - the Session bound when the command started.
 * @param signal - cancels the listing when the command loses its binding.
 * @param ui - picker and notices owned by the current terminal view.
 * @returns when the command is dismissed or deletion settles.
 */
export async function deleteSession(ctx: Context, currentId: SessionId, signal: AbortSignal, ui: DeleteSessionUI): Promise<void> {
  const registry = ctx.get('workspaceRegistry')
  if (!registry?.canDeleteSessions) {
    ui.notice('session deletion is unavailable with this storage backend', 'error')
    return
  }
  const available = (id: SessionId): boolean => !ui.held().includes(id)
    && !registry.archivedSessionIds.includes(id) && ctx.sessions.get(id) === undefined
  try {
    ui.notice('listing inactive sessions…')
    const choices = await listSessionChoices(ctx, currentId, signal, true)
    if (ui.abandoned()) return
    const held = ui.held()
    const items = choices.filter(choice => !held.includes(choice.id)).map((choice) => {
      const { description } = describeSession(choice)
      const label = stripVTControlCharacters(choice.title ?? 'Untitled session').replace(/\s+/gu, ' ')
      return { value: choice.id, label, description: `${choice.id} · ${description}` }
    })
    if (items.length === 0) {
      ui.notice('no inactive sessions available to delete')
      return
    }
    const picked = await ui.pick('Delete a session', items)
    if (picked === undefined || ui.abandoned()) return
    const id = SessionId(picked.value)
    const answer = await ui.pick('Permanently delete this session?', [
      { value: 'cancel', label: 'Cancel' },
      { value: 'delete', label: 'Delete permanently' },
    ], { body: [picked.label, id, 'This also deletes its subagents and side conversations. This cannot be undone.'] })
    if (answer?.value !== 'delete' || ui.abandoned()) return
    if (!available(id)) {
      ui.notice(`session ${id} is no longer available to delete`, 'error')
      return
    }
    const deleted = await registry.deleteSession(id, {
      precondition: () => Promise.resolve(!ui.abandoned() && available(id)),
    })
    if (ui.abandoned()) return
    if (deleted.length === 0) ui.notice(`session ${id} is no longer available to delete`, 'error')
    else ui.notice(`deleted ${id}`, 'success')
  } catch (error: unknown) {
    if (ui.abandoned()) return
    if (error instanceof SessionAlreadyOwnedError || error instanceof WorkspaceSessionReleaseTimeoutError) {
      ui.notice(`session ${error.sessionId} is busy; close it and try again`, 'error')
      return
    }
    ui.notice(`/delete failed: ${describeFailure(error)}`, 'error')
  }
}
