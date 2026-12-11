/**
 * Associate terminal Sessions with the durable Workspace that owns their
 * recorded directory. The registry is optional so the ordinary TUI profile
 * keeps working without Workspace-aware features.
 * @module @deepseek-ai/dsh-tui-app/workspace
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { realpathNormalize } from '@deepseek-ai/dsh-workspace'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-workspace'

/**
 * Find the Workspace for a directory, creating one when none is registered.
 * Both the Session and Workspace paths are canonicalized before comparison.
 * @param ctx - plugin context carrying the optional registry.
 * @param cwd - existing absolute directory.
 * @returns the registered Workspace, or undefined without the service.
 */
export async function workspaceForDirectory(ctx: Context, cwd: string): Promise<Workspace | undefined> {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined) return undefined
  const canonical = await realpathNormalize(cwd)
  const existing = registry.list().find(workspace => workspace.path === canonical)
  return existing ?? registry.create(canonical)
}

/**
 * Attach a published Session to its Workspace. Attachment failure propagates:
 * the caller must not imply that the Session was rolled back or deleted.
 * @param ctx - plugin context carrying the optional registry.
 * @param id - published Session to attach.
 * @param cwd - absolute directory recorded in the Session header.
 * @returns the owning Workspace, or undefined without the service.
 */
export async function attachSessionToWorkspace(ctx: Context, id: SessionId, cwd: string): Promise<Workspace | undefined> {
  const workspace = await workspaceForDirectory(ctx, cwd)
  if (workspace !== undefined) await workspace.attachSession(id)
  return workspace
}
