/** Workspace membership for terminal-owned sessions and local imports. */

import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { attachSessionToWorkspace, workspaceForDirectory } from '../src/workspace.ts'

describe('terminal workspaces', () => {
  let root = ''
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'dsh-tui-workspace-')) })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('does nothing without a workspace registry', async () => {
    await expect(workspaceForDirectory(new Context(), root)).resolves.toBeUndefined()
    await expect(attachSessionToWorkspace(new Context(), 'session-1' as SessionId, root)).resolves.toBeUndefined()
  })

  it('reuses the canonical workspace and attaches each new session', async () => {
    const attached: SessionId[] = []
    const workspace = {
      path: await realpath(root), sessionIds: [] as readonly SessionId[],
      attachSession: (id: SessionId) => { attached.push(id); return Promise.resolve() },
    }
    const created: string[] = []
    const ctx = new Context()
    ctx.provide('workspaceRegistry', {
      list: () => [workspace],
      create: (path: string) => { created.push(path); return Promise.resolve(workspace) },
    } as never)
    await expect(attachSessionToWorkspace(ctx, 'session-1' as SessionId, join(root, '.'))).resolves.toBe(workspace)
    expect(created).toEqual([])
    expect(attached).toEqual(['session-1'])
  })

  it('creates a workspace when no canonical registration exists', async () => {
    const attached: SessionId[] = []
    const workspace = {
      path: await realpath(root), sessionIds: [] as readonly SessionId[],
      attachSession: (id: SessionId) => { attached.push(id); return Promise.resolve() },
    }
    const created: string[] = []
    const workspaces: typeof workspace[] = []
    const ctx = new Context()
    ctx.provide('workspaceRegistry', {
      list: () => workspaces,
      create: (path: string) => { created.push(path); workspaces.push(workspace); return Promise.resolve(workspace) },
    } as never)
    await expect(workspaceForDirectory(ctx, root)).resolves.toBe(workspace)
    await attachSessionToWorkspace(ctx, 'session-2' as SessionId, root)
    expect(created).toEqual([await realpath(root)])
    expect(attached).toEqual(['session-2'])
  })
})
