/**
 * Associate terminal Sessions with the durable Workspace that owns their
 * recorded directory. The registry is optional so the ordinary TUI profile
 * keeps working without Workspace-aware features.
 * @module @deepseek-ai/dsh-tui-app/workspace
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-workspace'

/**
 * Find the Workspace whose default environment starts in a directory, creating
 * one when none does. With several, the first in registry order is used.
 * @param ctx - plugin context carrying the optional registry.
 * @param cwd - existing absolute directory.
 * @returns the registered Workspace, or undefined without the service.
 */
export async function workspaceForDirectory(ctx: Context, cwd: string): Promise<Workspace | undefined> {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined) return undefined
  return await registry.resolveByPath(cwd) ?? registry.create(cwd)
}

/**
 * Attach a published Session to its Workspace. A Session that a Workspace
 * already accounts stays there, whatever else starts in its directory.
 * Attachment failure propagates: the caller must not imply that the Session was
 * rolled back or deleted.
 * @param ctx - plugin context carrying the optional registry.
 * @param id - published Session to attach.
 * @param cwd - absolute directory recorded in the Session header.
 * @returns the owning Workspace, or undefined without the service.
 */
export async function attachSessionToWorkspace(ctx: Context, id: SessionId, cwd: string): Promise<Workspace | undefined> {
  const owner = ctx.get('workspaceRegistry')?.resolveBySession(id)
  if (owner !== undefined) return owner
  const workspace = await workspaceForDirectory(ctx, cwd)
  if (workspace !== undefined) await workspace.attachSession(id)
  return workspace
}
