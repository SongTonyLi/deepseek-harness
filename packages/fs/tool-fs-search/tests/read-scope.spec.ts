/** The sandbox read fence on `grep` and `glob`: outside search paths are refused and hidden files are never searched. */

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as ToolFsSearch from '@deepseek-ai/dsh-tool-fs-search'
import { buildGrepCommand } from '@deepseek-ai/dsh-tool-fs-search'
import { WorkspaceReadSandbox } from '../../../sandbox/sandbox/tests/read-scope-sandbox.ts'

let ws: string
let outside: string
/** The Session's current directory, which a test moves away from the workspace the way `cd` does. */
let current: string
let ctx: Context
let calls = 0

function call(name: string, args: Record<string, unknown>, agent?: Agent) {
  return executeToolFixture(ctx, {
    signal: new AbortController().signal,
    callId: ToolCallId(`call-${++calls}`),
    name,
    arguments: args,
    ...agent === undefined ? {} : { agent },
  })
}

/** An agent whose session workspace is `cwd`; the search tools read only its session. */
async function agentIn(cwd: string): Promise<Agent> {
  const id = brandString<SessionId>(`search-scope-${++calls}`)
  const session = await createUnpublishedSession(ctx, { id, meta: { cwd } })
  return { session } as Partial<Agent> as Agent
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

beforeEach(async () => {
  ws = await realpath(await mkdtemp(join(tmpdir(), 'dsh-search-scope-ws-')))
  outside = await realpath(await mkdtemp(join(tmpdir(), 'dsh-search-scope-out-')))
  await writeFile(join(ws, 'a.txt'), 'needle inside\n')
  await writeFile(join(ws, '.env'), 'needle=sk-test\n')
  await writeFile(join(ws, 'server.env'), 'needle visible\n')
  await writeFile(join(outside, 'secret.txt'), 'needle outside\n')
  current = ws
  ctx = new Context()
  ctx.provide('workingDirectory', { get: () => current, ensure: () => Promise.resolve(current) })
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: ws })
  await ctx.plugin(ToolFsSearch, { sampleOverCapGlobResults: true })
})

afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(ws, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
})

describe('search read fence', () => {
  it('excludes hidden names after the include glob', () => {
    expect(buildGrepCommand({ pattern: 'x', include: '*.ts', path: 'src' }, ['.env', '*.pem'])).toEqual([
      '--json', '--regexp=x', '--glob=*.ts', '--iglob=!.env', '--iglob=!*.pem', '--', 'src',
    ])
  })

  it('refuses outside paths and never searches hidden files', async () => {
    await ctx.plugin(WorkspaceReadSandbox)
    for (const name of ['grep', 'glob']) {
      const refused = await call(name, name === 'grep' ? { pattern: 'needle', path: outside } : { pattern: '*', path: outside })
      expect(refused.isError).toBe(true)
      expect(refused.error).toMatchObject({ info: { code: 'SEARCH_SANDBOX_DENIED' } })
      expect(text(refused)).toContain(`${name} cannot search "${outside}": the sandbox hides this path from this session`)
    }
    const found = text(await call('grep', { pattern: 'needle', path: ws }))
    expect(found).toContain('a.txt')
    expect(found).toContain('server.env')
    expect(found).not.toContain('sk-test')
    const hidden = await call('grep', { pattern: 'needle', path: join(ws, '.env') })
    expect(hidden.error).toMatchObject({ info: { code: 'SEARCH_SANDBOX_DENIED' } })
  })

  it('scopes a pathless search to the calling session workspace', async () => {
    await ctx.plugin(WorkspaceReadSandbox)
    expect(text(await call('grep', { pattern: 'needle' }, await agentIn(ws)))).toContain('a.txt')
    const agentless = await call('grep', { pattern: 'needle' })
    expect(text(agentless)).toContain('grep cannot search ".": the sandbox hides this path from this session')
  })

  it('fences the directory the search runs in, not the workspace the session started in', async () => {
    await ctx.plugin(WorkspaceReadSandbox)
    const agent = await agentIn(ws)
    await mkdir(join(ws, 'sub'))
    await writeFile(join(ws, 'sub', 'b.txt'), 'needle in the subdirectory\n')
    await writeFile(join(ws, 'sub', '.env'), 'needle=sk-test\n')
    current = join(ws, 'sub')
    const toOutside = relative(current, outside)
    for (const [name, args] of [['grep', { pattern: 'needle', path: toOutside }], ['glob', { pattern: '*', path: toOutside }]] as const) {
      const refused = await call(name, args, agent)
      expect(refused.error).toMatchObject({ info: { code: 'SEARCH_SANDBOX_DENIED' } })
      expect(text(refused)).not.toContain('secret.txt')
    }
    const upward = await call('grep', { pattern: 'needle', path: '..' }, agent)
    expect(upward.error).toMatchObject({ info: { code: 'SEARCH_SANDBOX_DENIED' } })
    const found = text(await call('grep', { pattern: 'needle' }, agent))
    expect(found).toContain('b.txt')
    expect(found).not.toContain('sk-test')
  })

  it('searches anywhere without a confining provider', async () => {
    expect(text(await call('grep', { pattern: 'needle', path: outside }))).toContain('secret.txt')
  })
})
