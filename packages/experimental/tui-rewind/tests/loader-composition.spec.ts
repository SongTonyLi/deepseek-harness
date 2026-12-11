/** Loader composition and persisted behavior of the terminal rewind adapter. */
import { readFileSync } from 'node:fs'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import Include, { parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentDefaultModel from '@deepseek-ai/dsh-agent-default-model'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import RewindController from '@deepseek-ai/dsh-client-ui-rewind'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import LlmRuntime, { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionQueryEngine from '@deepseek-ai/dsh-session-query'
import SessionStore from '@deepseek-ai/dsh-session-store'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import WorkspaceRegistry, { WorkspaceUnknownSessionError } from '@deepseek-ai/dsh-workspace'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as TuiRewind from '../src/index.ts'

const roots: string[] = []
const contexts: Context[] = []
const signal = () => new AbortController().signal
const id = (raw: string): SessionId => brandString<SessionId>(raw)
const prompt = (text: string): UserMessage => createUserMessage({
  content: [{ type: 'text', text }], source: { kind: 'user' },
})

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

/** Point reads are real; full-text search is outside this adapter's composition. */
class PointQuery extends SessionQueryEngine {
  initialize(): Promise<void> {
    return this[Service.init]()
  }

  override searchSessions(): Promise<never> {
    return Promise.reject(new Error('search is not mounted by this test'))
  }

  override searchEvents(): Promise<never> {
    return Promise.reject(new Error('search is not mounted by this test'))
  }
}

async function composed() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-tui-rewind-')))
  roots.push(root)
  const file = join(root, 'cordis.yml')
  await writeFile(file, [
    '- name: cordis:session', '- name: cordis:session-persistence-jsonl',
    '  config:', `    root: ${JSON.stringify(join(root, 'sessions'))}`,
    '- name: cordis:session-data', '- name: cordis:session-projection',
    '- name: cordis:system-prompt', '  config:', "    personaPrefix: ''",
    '- name: cordis:agent', '- name: cordis:llm', '- name: cordis:tools', '- name: cordis:tool-registry-native',
    '- name: cordis:agent-loop',
    '- id: agent-default-model', '  name: cordis:agent-default-model', '- name: cordis:commands',
    '- name: cordis:storage', '- name: cordis:storage-json',
    '  config:', `    root: ${JSON.stringify(join(root, 'storages'))}`,
    '- name: cordis:storage-domain', '  config:', '    backend: json',
    '',
  ].join('\n'))
  const ctx = new Context()
  contexts.push(ctx)
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  Object.assign(ctx.loader.builtins, {
    session: SessionStore, 'session-persistence-jsonl': JsonlPersistence,
    'session-data': PersistedSessionDataService, 'session-projection': SessionProjectionRegistry,
    'system-prompt': SystemPrompt, agent: AgentRegistry, 'agent-loop': AgentLoop, llm: LlmRuntime,
    tools: ToolRuntime, 'tool-registry-native': NativeToolRegistry,
    'agent-default-model': AgentDefaultModel, commands: CommandRuntime,
    storage: Storage, 'storage-json': StorageJson, 'storage-domain': StorageDomain,
    workspace: WorkspaceRegistry, rewind: RewindController, 'tui-rewind': TuiRewind,
  })
  const patch = parseEntryYaml(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')) as PatchOptions[]
  const layer = patch.map(entry => ({
    ...entry,
    ...entry.insert === undefined ? {} : { insert: entry.insert.map(row => ({ ...row, name: `cordis:${row.id}` })) },
  }))
  await ctx.loader.create({ name: 'cordis:include', config: {
    path: pathToFileURL(file).href,
    patches: [...layer, { id: 'agent-default-model', config: { provider: 'fixture-provider', model: 'fixture-model' } }],
  } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  const query = new PointQuery(ctx)
  await query.initialize()
  return { ctx, root }
}

async function fixture(ctx: Context, root: string) {
  const workspace = await ctx.workspaceRegistry.create(root)
  const source = await createLiveSession(ctx, { id: id('session-tui-rewind-source'), meta: { cwd: root } })
  await workspace.attachSession(source.id)
  const first = prompt('keep this turn')
  const second = prompt('retract this turn')
  const queued = prompt('queued input must not run')
  for (const [turn, message] of [[1, first], [2, second]] as const) {
    source.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
    source.append('turn/start', { turn })
    source.append('user/message', message, { surfaceOp: 'append' })
    source.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  source.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [queued] })
  // Queued during the preceding completed Turn, this input survives the cut and must be canceled.
  source.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [prompt('pending after the third turn')] })
  source.append('turn/start', { turn: 3 })
  source.append('user/message', queued, { surfaceOp: 'append' })
  source.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
  const agent = {
    id: source.id, session: source, status: 'idle', ctx: ctx.plugin(() => {}).ctx,
  } as Agent
  await ctx.agents.register(agent)
  await ctx.sessionPersistence.flush()
  return { source, agent, second, queued, workspace }
}

async function persisted(ctx: Context, sessionId: SessionId) {
  await ctx.sessionPersistence.flush()
  const data = await ctx.sessionData.open(sessionId, { mode: 'read' })
  return {
    events: await data.readEvents(),
    pending: ctx.sessionProjections.getProjections(data, ['inbox']).values.inbox,
  }
}

async function rewind(ctx: Context, agent: Agent, messageId: string) {
  const execution = await ctx.commands.execute(agent, `/rewind ${messageId}`, [], signal())
  return execution?.result
}

describe('tui rewind Loader composition', () => {
  it('invokes the real rewind service over persisted data and returns the child handoff and archive outcome', async () => {
    const { ctx, root } = await composed()
    const { source, agent, second, queued } = await fixture(ctx, root)
    const original = source.snapshotEvents()

    const result = await rewind(ctx, agent, second.id)

    expect(result?.kind).toBe('success')
    expect(typeof result?.text).toBe('string')
    const childId = /^Created rewind Session (session-[\w-]+)\./u.exec(result?.text ?? '')?.[1]
    expect(childId).toBeDefined()
    expect(result?.text).toContain(`dsh --profile tui --resume ${String(childId)}`)
    expect(result?.text).toContain('Archived source Session session-tui-rewind-source.')
    expect(result?.text).toContain('Open a new terminal in the same Harness home')
    const child = ctx.agents.get(id(childId!))!
    expect(child.session.header).toMatchObject({ origin: 'rewind', parentSession: source.id })
    expect(child.inbox.nextTurn).toEqual([])
    expect(child.inbox.nextStep).toEqual([])
    expect(source.snapshotEvents().slice(0, original.length)).toEqual(original)
    expect(source.snapshotEvents().slice(original.length).map(event => event.type)).toEqual(['command/run', 'command/done'])
    expect(ctx.workspaceRegistry.archivedSessionIds).toEqual([source.id])
    const stored = await persisted(ctx, id(childId!))
    expect(stored.events).toEqual(child.session.snapshotEvents())
    expect(stored.events.filter(event => event.type === 'turn/start')).toHaveLength(1)
    expect(JSON.stringify(stored.events)).toContain('keep this turn')
    expect(JSON.stringify(stored.events)).not.toContain(second.content[0]?.type === 'text' ? second.content[0].text : '')
    expect(JSON.stringify(stored.events)).not.toContain(queued.content[0]?.type === 'text' ? queued.content[0].text : '')
    expect(JSON.stringify(stored.events)).not.toContain('pending after the third turn')
    expect(stored.pending).toEqual({ 'next-turn': [], 'next-step': [] })
    // The TUI's /sessions listing admits ordinary and rewind roots, then filters archived ids.
    const listed = (await ctx.sessionQuery.listSessions(signal())).filter(record =>
      (record.header.origin === undefined || record.header.origin === 'rewind')
      && record.header.id !== source.id && !ctx.workspaceRegistry.archivedSessionIds.includes(record.header.id))
    expect(listed.map(record => record.header.id)).toEqual([id(childId!)])
    // A command is a human-only registry entry, never a model tool.
    expect(ctx.commands.find(agent, 'rewind')).toBeDefined()
    expect(ctx.tools.get('rewind')).toBeUndefined()
  }, 30_000)

  it('refuses a running receiving Agent before forking or archiving', async () => {
    const { ctx, root } = await composed()
    const { agent, second } = await fixture(ctx, root)
    Object.assign(agent, { status: 'running' })

    const result = await rewind(ctx, agent, second.id)

    expect(result).toEqual({ kind: 'error', text: 'Wait for this Session to become idle before rewinding it.' })
    expect(ctx.workspaceRegistry.archivedSessionIds).toEqual([])
    expect(await ctx.sessionQuery.listSessions(signal())).toHaveLength(1)
  }, 30_000)

  it('keeps first-turn errors and rejects malformed input without calling the service', async () => {
    const { ctx, root } = await composed()
    const { agent, queued } = await fixture(ctx, root)
    const first = agent.session.snapshotEvents().find(event => event.type === 'user/message')!.data

    expect(await rewind(ctx, agent, first.id)).toEqual({
      kind: 'error', text: `Rewind failed (session/fork-unavailable): session "${agent.id}" has no completed prefix before message "${first.id}".`,
    })
    expect(await rewind(ctx, agent, '')).toEqual({ kind: 'error', text: 'Usage: /rewind <message-id>' })
    expect(await ctx.commands.execute(agent, '/rewind', [], signal())).toMatchObject({ result: { kind: 'error', text: 'Usage: /rewind <message-id>' } })
    expect(await rewind(ctx, agent, `${queued.id} extra`)).toEqual({ kind: 'error', text: 'Usage: /rewind <message-id>' })
    expect(ctx.workspaceRegistry.archivedSessionIds).toEqual([])
    expect(await ctx.sessionQuery.listSessions(signal())).toHaveLength(1)
  }, 30_000)

  it('reports a fork failure without archiving', async () => {
    const { ctx, root } = await composed()
    const { source, agent, second } = await fixture(ctx, root)
    const fork = vi.spyOn(ctx.sessionData, 'create').mockRejectedValueOnce(new Error('fork refused'))
    expect(await rewind(ctx, agent, second.id)).toEqual({
      kind: 'error', text: `Rewind failed (gateway/internal): failed to fork session "${source.id}": Error: fork refused. Inspect the stored Session before retrying.`,
    })
    expect(fork).toHaveBeenCalledOnce()
    expect(ctx.workspaceRegistry.archivedSessionIds).toEqual([])
  }, 30_000)

  it('reports Workspace attachment failure with its published child and leaves the source unarchived', async () => {
    const { ctx, root } = await composed()
    const { source, agent, second, workspace } = await fixture(ctx, root)
    const attach = vi.spyOn(workspace, 'attachSession').mockRejectedValueOnce(new Error('attachment refused'))
    const attachFailure = await rewind(ctx, agent, second.id)
    expect(attachFailure?.text).toContain('session/workspace-attach-failed')
    expect(attach).toHaveBeenCalledOnce()
    const published = (await ctx.sessionQuery.listSessions(signal())).find(record => record.header.id !== source.id)
    expect(published).toBeDefined()
    expect(attachFailure).toEqual({
      kind: 'error',
      text: `Rewind failed (session/workspace-attach-failed): the child Session ${String(published!.header.id)} was created but Workspace attachment failed. `
        + 'The source was not archived. Resume the child with: dsh --profile tui --resume '
        + String(published!.header.id),
    })
    expect(ctx.workspaceRegistry.archivedSessionIds).toEqual([])
  }, 30_000)

  it('returns the child and warns when archive failed after publication', async () => {
    const { ctx, root } = await composed()
    const { source, agent, second } = await fixture(ctx, root)
    const archive = vi.spyOn(ctx.workspaceRegistry, 'archiveSession').mockRejectedValueOnce(
      new WorkspaceUnknownSessionError(source.id, 'archive'),
    )

    const result = await rewind(ctx, agent, second.id)

    expect(archive).toHaveBeenCalledExactlyOnceWith(source.id, { stopActivity: true })
    const child = (await ctx.sessionQuery.listSessions(signal())).find(record => record.header.id !== source.id)!
    expect(result).toEqual({
      kind: 'success',
      text: `Created rewind Session ${String(child.header.id)}.\n`
        + 'Source archive failed; the source remains visible. Check Workspace storage before retrying the archive.\n'
        + 'Open a new terminal in the same Harness home and run: dsh --profile tui --resume '
        + String(child.header.id),
    })
    expect(ctx.workspaceRegistry.archivedSessionIds).toEqual([])
  }, 30_000)

  it('preserves function-plugin Loader exports and unregisters the command with its patch fiber', async () => {
    const { ctx } = await composed()
    expect('default' in TuiRewind).toBe(false)
    expect(ctx.loader.unwrapExports(TuiRewind)).toBe(TuiRewind)
    const owner = { id: id('owner'), session: { id: id('owner') } } as Agent
    expect(ctx.commands.find(owner, 'rewind')).toBeDefined()
    const entry = [...ctx.loader.entries()].find(candidate => candidate.options.id === 'tui-rewind')!
    const fiber = entry.fiber!
    ctx.loader.remove(entry.id)
    await fiber.await()
    expect(ctx.commands.find(owner, 'rewind')).toBeUndefined()
    expect(ctx.get('commands')).toBeDefined()
  }, 30_000)

  it('propagates an unexpected non-Remote service failure to the command registry', async () => {
    const { ctx, root } = await composed()
    const { agent, second } = await fixture(ctx, root)
    const expected = new Error('unexpected service defect')
    const service = vi.spyOn(ctx.rewind, 'rewind').mockRejectedValueOnce(expected)

    await expect(rewind(ctx, agent, second.id)).rejects.toBe(expected)
    expect(service).toHaveBeenCalledOnce()
    expect(ctx.workspaceRegistry.archivedSessionIds).toEqual([])
  }, 30_000)
})
