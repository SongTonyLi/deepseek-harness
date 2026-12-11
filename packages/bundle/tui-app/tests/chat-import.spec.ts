/** Local DeepSeek ZIP import command. */

import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as LocalImport from '../src/chat-import.ts'

describe('local chat import command', () => {
  let root = ''
  let ctx: Context | undefined
  beforeEach(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-tui-chat-import-'))) })
  afterEach(async () => {
    await ctx?.fiber.dispose()
    ctx = undefined
    await rm(root, { recursive: true, force: true })
  })

  it('imports a user-selected file into the Session workspace and reports skipped conversations', async () => {
    const archive = join(root, 'export with spaces.zip')
    await writeFile(archive, 'zip')
    ctx = new Context()
    const workspace = { id: 'workspace-1', title: 'test-workspace', path: root, attachSession: vi.fn() }
    const importZip = vi.fn((..._args: readonly unknown[]) => Promise.resolve({
      workspaceId: 'workspace-1', workspacePath: root, sessionIds: ['imported-1'], conversationCount: 2, omittedByLimit: 0,
      skipped: [{ conversationId: 'broken', title: null, reason: 'invalid JSON' }],
    }))
    ctx.provide('workspaceRegistry', { list: () => [workspace], create: () => Promise.resolve(workspace), get: () => workspace } as never)
    ctx.provide('deepseekChatImport', { importZip } as never)
    await ctx.plugin(CommandRuntime)
    await ctx.plugin(LocalImport)
    const agent = { session: { header: { cwd: root } } } as Agent
    const command = ctx.commands.find(agent, 'import-chat')
    expect(command).toBeDefined()
    const result = await command!.handler({
      agent, commandId: 'command-1' as never, rawInput: ` ${archive}`, attachments: [], signal: new AbortController().signal,
    })
    expect(importZip).toHaveBeenCalledOnce()
    expect(importZip.mock.calls[0]?.[1]).toBe('workspace-1')
    expect(result.kind).toBe('success')
    expect(result.text).toContain('Imported 1 session')
    expect(result.text).toContain('1 conversation(s) were skipped')
    expect(result.text).toContain('invalid JSON')
  })

  it('rejects a missing path and a missing archive without importing', async () => {
    ctx = new Context()
    const importZip = vi.fn()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    ctx.provide('deepseekChatImport', { importZip } as never)
    await ctx.plugin(CommandRuntime)
    await ctx.plugin(LocalImport)
    const agent = { session: { header: { cwd: root } } } as Agent
    const handler = ctx.commands.find(agent, 'import-chat')!.handler
    const empty = await handler({ agent, commandId: 'command-1' as never, rawInput: '', attachments: [], signal: new AbortController().signal })
    expect(empty).toEqual({ kind: 'error', text: 'Use /import-chat <path-to-deepseek-export.zip>.' })
    const missing = await handler({ agent, commandId: 'command-1' as never, rawInput: join(root, 'missing.zip'), attachments: [], signal: new AbortController().signal })
    expect(missing.kind).toBe('error')
    expect(importZip).not.toHaveBeenCalled()
  })

  it('reports missing Workspace context and failed imports without hiding errors', async () => {
    const archive = join(root, 'export.zip')
    await writeFile(archive, 'zip')
    ctx = new Context()
    const importZip = vi.fn(() => Promise.reject(new Error('bad archive')))
    ctx.provide('workspaceRegistry', {
      list: () => [],
      create: () => Promise.resolve(undefined),
      get: () => undefined,
    } as never)
    ctx.provide('deepseekChatImport', { importZip } as never)
    await ctx.plugin(CommandRuntime)
    await ctx.plugin(LocalImport)
    const noCwd = { session: { header: {} } } as Agent
    const missingCwd = await ctx.commands.find(noCwd, 'import-chat')!.handler({
      agent: noCwd, commandId: 'command-1' as never, rawInput: archive, attachments: [], signal: new AbortController().signal,
    })
    expect(missingCwd.kind).toBe('error')
    const agent = { session: { header: { cwd: root } } } as Agent
    const handler = ctx.commands.find(agent, 'import-chat')!.handler
    const noWorkspace = await handler({ agent, commandId: 'command-1' as never, rawInput: archive, attachments: [], signal: new AbortController().signal })
    expect(noWorkspace).toEqual({ kind: 'error', text: 'No Workspace is available for imported chats.' })
    const workspace = { id: 'workspace-1', title: 'test', path: root, attachSession: vi.fn() }
    const registry = ctx.get('workspaceRegistry')!
    vi.spyOn(registry, 'list').mockReturnValue([workspace] as never)
    vi.spyOn(registry, 'create').mockResolvedValue(workspace as never)
    vi.spyOn(registry, 'get').mockReturnValue(workspace as never)
    const failed = await handler({ agent, commandId: 'command-1' as never, rawInput: archive, attachments: [], signal: new AbortController().signal })
    expect(failed).toEqual({ kind: 'error', text: 'Import failed: bad archive' })
  })

  it('reports an import without skipped conversations and its limit truncation', async () => {
    const archive = join(root, 'export.zip')
    await writeFile(archive, 'zip')
    ctx = new Context()
    const importZip = vi.fn((..._args: readonly unknown[]) => Promise.resolve({
      workspaceId: 'workspace-1', workspacePath: root, sessionIds: ['imported-1'], conversationCount: 3,
      omittedByLimit: 2, skipped: [],
    }))
    ctx.provide('workspaceRegistry', {
      list: () => [{ id: 'workspace-1', title: 'test-workspace', path: root, attachSession: vi.fn() }],
      create: () => Promise.resolve(undefined),
    } as never)
    ctx.provide('deepseekChatImport', { importZip } as never)
    await ctx.plugin(CommandRuntime)
    await ctx.plugin(LocalImport)
    const agent = { session: { header: { cwd: root } } } as Agent

    const result = await ctx.commands.find(agent, 'import-chat')!.handler({
      agent, commandId: 'command-1' as never, rawInput: archive, attachments: [], signal: new AbortController().signal,
    })

    expect(result).toEqual({
      kind: 'success',
      text: 'Imported 1 session(s) into test-workspace.\n2 conversation(s) exceeded the import limit.',
    })
  })

  it('names a skipped conversation by its title and reports a non-Error rejection', async () => {
    const archive = join(root, 'export.zip')
    await writeFile(archive, 'zip')
    ctx = new Context()
    const importZip = vi.fn((..._args: readonly unknown[]) => Promise.resolve({
      workspaceId: 'workspace-1', workspacePath: root, sessionIds: [], conversationCount: 1, omittedByLimit: 0,
      skipped: [{ conversationId: 'empty', title: 'Empty chat', reason: 'no messages' }],
    }))
    ctx.provide('workspaceRegistry', {
      list: () => [{ id: 'workspace-1', title: 'test-workspace', path: root, attachSession: vi.fn() }],
      create: () => Promise.resolve(undefined),
    } as never)
    ctx.provide('deepseekChatImport', { importZip } as never)
    await ctx.plugin(CommandRuntime)
    await ctx.plugin(LocalImport)
    const agent = { session: { header: { cwd: root } } } as Agent
    const handler = ctx.commands.find(agent, 'import-chat')!.handler

    expect(await handler({
      agent, commandId: 'command-1' as never, rawInput: archive, attachments: [], signal: new AbortController().signal,
    })).toEqual({
      kind: 'success',
      text: 'Imported 0 session(s) into test-workspace.\n1 conversation(s) were skipped.\nEmpty chat: no messages',
    })

    const failing = new Context()
    // Regression: a rejected non-Error value must still produce a readable report.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the command must report a non-Error rejection
    const rejection = vi.fn((..._args: readonly unknown[]) => Promise.reject('bad archive'))
    failing.provide('workspaceRegistry', {
      list: () => [{ id: 'workspace-1', title: 'test-workspace', path: root, attachSession: vi.fn() }],
      create: () => Promise.resolve(undefined),
    } as never)
    failing.provide('deepseekChatImport', { importZip: rejection } as never)
    await failing.plugin(CommandRuntime)
    await failing.plugin(LocalImport)
    const failed = await failing.commands.find(agent, 'import-chat')!.handler({
      agent, commandId: 'command-1' as never, rawInput: archive, attachments: [], signal: new AbortController().signal,
    })
    expect(failed).toEqual({ kind: 'error', text: 'Import failed: bad archive' })
    await failing.fiber.dispose()
  })
})
