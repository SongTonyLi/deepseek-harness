/** Workspace membership for terminal-owned sessions and local imports. */

import { mkdtemp, rm } from 'node:fs/promises'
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

  /** A Workspace record as the registry returns it: it names an environment, not a directory. */
  function fakeWorkspace() {
    const attached: SessionId[] = []
    return {
      attached,
      workspace: { attachSession: (id: SessionId) => { attached.push(id); return Promise.resolve() } },
    }
  }

  /**
   * Provide a registry answering the lookups from fixed results.
   * @param found - what each lookup answers; `created` is what `create` returns.
   * @returns the context and the directories `create` was asked for.
   */
  function registry(found: { owner?: object; inDirectory?: object; created?: object }) {
    const created: string[] = []
    const ctx = new Context()
    ctx.provide('workspaceRegistry', {
      list: () => found.inDirectory === undefined ? [] : [found.inDirectory],
      resolveBySession: () => found.owner,
      resolveByPath: () => Promise.resolve(found.inDirectory),
      create: (path: string) => { created.push(path); return Promise.resolve(found.created ?? found.inDirectory) },
    } as never)
    return { ctx, created }
  }

  it('reuses the workspace that starts in the directory and attaches each new session', async () => {
    const { workspace, attached } = fakeWorkspace()
    const { ctx, created } = registry({ inDirectory: workspace })
    await expect(attachSessionToWorkspace(ctx, 'session-1' as SessionId, root)).resolves.toBe(workspace)
    expect(created).toEqual([])
    expect(attached).toEqual(['session-1'])
  })

  it('creates a workspace when none starts in the directory', async () => {
    const { workspace, attached } = fakeWorkspace()
    const { ctx, created } = registry({ created: workspace })
    await expect(attachSessionToWorkspace(ctx, 'session-2' as SessionId, root)).resolves.toBe(workspace)
    expect(created).toEqual([root])
    expect(attached).toEqual(['session-2'])
  })

  it('leaves a session with the workspace that already accounts it, whatever starts in its directory', async () => {
    const owner = fakeWorkspace()
    const other = fakeWorkspace()
    const { ctx, created } = registry({ owner: owner.workspace, inDirectory: other.workspace })
    await expect(attachSessionToWorkspace(ctx, 'session-3' as SessionId, root)).resolves.toBe(owner.workspace)
    expect(created).toEqual([])
    expect(other.attached).toEqual([])
    expect(owner.attached).toEqual([])
  })
})
