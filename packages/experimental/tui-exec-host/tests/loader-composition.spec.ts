import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { Context, FiberState } from '@deepseek-ai/cordis'
import Include, { parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { createDetachedSession, registerScopedAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import ExecHostRegistry, { type ExecHostOpenContext } from '@deepseek-ai/dsh-exec-host'
import * as ExecHostPolicy from '@deepseek-ai/dsh-exec-host-policy'
import * as LocalExecHost from '@deepseek-ai/dsh-exec-host-local'
import * as SshConfigExecHost from '@deepseek-ai/dsh-exec-host-ssh-config'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeRoot from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime, { defineTool, type ToolHostTarget } from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import * as HostCommand from '../src/index.ts'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

it('selects an execution host for one Session through the human command without model host tools', async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-tui-exec-host-')))
  const local = join(root, 'local')
  const remote = join(root, 'remote directory')
  await mkdir(local)
  await mkdir(remote)
  const sshConfig = join(root, 'ssh_config')
  await writeFile(sshConfig, '')
  const daemon = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-exec-host/src/daemon-entry.ts'))
  const file = join(root, 'cordis.yml')
  await writeFile(file, [
    '- name: cordis:session-data', '- name: cordis:session-projection',
    '- name: cordis:system-prompt', '  config:', "    personaPrefix: ''",
    '- name: cordis:tools', '- name: cordis:agent', '- name: cordis:commands',
    '- name: cordis:fs-local', '  config:', `    cwd: ${JSON.stringify(local)}`,
    '- name: cordis:working-directory', '  config:', `    defaultDirectory: ${JSON.stringify(local)}`,
    '- name: cordis:subprocess',
    '- name: cordis:exec-host-local', '  config:', `    ${JSON.stringify({ handle: 'build', displayName: 'Build box', cwd: remote, daemon })}`,
    '- name: cordis:tool-registry-native',
    '',
  ].join('\n'))
  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.use(Loader)
  ctx.loader.builtins.include = Include
  Object.assign(ctx.loader.builtins, {
    'session-data': PersistedSessionDataService, 'session-projection': SessionProjectionRegistry,
    'system-prompt': SystemPrompt, tools: ToolRuntime, agent: AgentRegistry, commands: CommandRuntime,
    'fs-local': LocalFileSystem, 'working-directory': WorkingDirectory, subprocess: LocalSubprocess,
    'exec-host': ExecHostRegistry, 'exec-host-local': LocalExecHost,
    'exec-host-ssh-config': SshConfigExecHost, 'tool-registry-native': NativeRoot,
    'exec-host-policy': ExecHostPolicy, 'tui-exec-host': HostCommand,
  })
  const patch = parseEntryYaml(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')) as PatchOptions[]
  expect(patch.flatMap(entry => entry.insert ?? []).map(row => [row.id, row.name])).toEqual([
    ['exec-host', '@deepseek-ai/dsh-exec-host'],
    ['exec-host-ssh-config', '@deepseek-ai/dsh-exec-host-ssh-config'],
    ['exec-host-policy', '@deepseek-ai/dsh-exec-host-policy'],
    ['tui-exec-host', '@deepseek-ai/dsh-tui-exec-host'],
  ])
  const layer = patch.map(entry => ({
    ...entry,
    ...entry.insert === undefined ? {} : { insert: entry.insert.map(row => ({ ...row, name: `cordis:${row.id}` })) },
  }))
  const profile = await ctx.loader.create({ name: 'cordis:include', config: {
    path: pathToFileURL(file).href,
    patches: [...layer, { id: 'exec-host-ssh-config', config: { file: sshConfig } }],
  } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) {
    const settled = await entry.fiber?.settle()
    if (settled?.state === FiberState.FAILED) throw settled.reason
  }

  const makeAgent = async (key: string): Promise<Agent> => {
    const session = await createDetachedSession(ctx, { id: brandString<SessionId>(key) })
    return await registerScopedAgent(ctx, session)
  }
  const owner = await makeAgent('host-command-owner')
  const other = await makeAgent('host-command-other')
  const selection = (session: Agent['session']): { host: string; cwd: string } | undefined => {
    const current = ctx.execHostPolicy.currentHost(session)
    return current.kind === 'local' ? undefined : { host: current.id, cwd: current.cwd }
  }
  const run = (line: string) => ctx.commands.execute(owner, line, [], new AbortController().signal)
  const stages: { owner: boolean; text: string; selected: string | undefined }[] = []
  ctx.on('commands/progress', ({ agent, text }) => {
    stages.push({ owner: agent === owner, text, selected: selection(agent.session)?.host })
  })
  const broken = ctx.execHosts.handle('broken')
  const brokenOpen = vi.fn(async ({ progress }: ExecHostOpenContext) => {
    progress.stage('connect')
    progress.stage('platform')
    progress.log('info', 'private provider output')
    progress.stage('node')
    progress.stage('daemon')
    progress.stage('ripgrep')
    throw new Error('unreachable fixture host')
  })
  ctx.effect(() => ctx.execHosts.register({ handle: broken, displayName: 'Broken box' }, { open: brokenOpen }))
  const seen: (ToolHostTarget | undefined)[] = []
  ctx.tools.register(defineTool({
    name: 'host_probe', description: 'Record the selected target.', parameters: {}, host: 'bound',
    output: { schema: { type: 'null' }, render: () => [] },
    execute: (_args, exec) => { seen.push(exec.host); return Promise.resolve(null) },
  }))
  expect(ctx.tools.get('change_host', owner)).toBeUndefined()
  expect(ctx.tools.get('list_host', owner)).toBeUndefined()
  expect(ctx.commands.find(owner, 'host')).toBeDefined()
  expect((await run('/host'))?.result.text).toContain('build')
  const unregister = ctx.execHosts.register({ handle: ctx.execHosts.handle('untrusted'), displayName: 'bad\u009b31m' }, {
    open: () => Promise.reject(new Error('not used')),
  })
  const listing = (await run('/host'))?.result.text
  unregister()
  expect(listing).not.toContain('\u009b')
  expect(listing).toContain('\\u009b')
  expect((await run('/host missing /tmp'))?.result.kind).toBe('error')
  expect((await run('/host broken relative'))?.result.kind).toBe('error')
  expect(brokenOpen).not.toHaveBeenCalled()
  expect(stages).toEqual([])
  expect(selection(owner.session)).toBeUndefined()
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  const setCurrentHost = ctx.execHostPolicy.setCurrentHost.bind(ctx.execHostPolicy)
  const delayed = vi.spyOn(ctx.execHostPolicy, 'setCurrentHost').mockImplementationOnce(async (...args) => {
    await gate
    return setCurrentHost(...args)
  })
  const pending = run(`/host build ${remote}`)
  let overlapping: Awaited<ReturnType<typeof run>>
  try {
    await vi.waitFor(() => { expect(delayed).toHaveBeenCalled() })
    overlapping = await run(`/host broken ${remote}`)
    expect(brokenOpen).not.toHaveBeenCalled()
  } finally {
    release!()
  }
  expect((await pending)?.result.kind).toBe('success')
  delayed.mockRestore()
  expect(overlapping?.result.kind).toBe('error')
  expect(stages.splice(0)).toEqual([{ owner: true, text: '/host: Starting execution service…', selected: undefined }])
  expect((await run(`/host build ${remote}`))?.result.kind).toBe('success')
  expect(stages).toEqual([])
  const brokenResult = (await run(`/host broken ${remote}`))?.result
  expect(brokenResult?.kind).toBe('error')
  expect(brokenResult?.text).not.toContain('unreachable fixture host')
  expect(brokenOpen).toHaveBeenCalledOnce()
  brokenOpen.mock.calls.at(0)?.[0].progress.stage('node')
  expect(stages).toEqual([
    { owner: true, text: '/host: Connecting…', selected: 'build' },
    { owner: true, text: '/host: Checking platform…', selected: 'build' },
    { owner: true, text: '/host: Preparing Node.js…', selected: 'build' },
    { owner: true, text: '/host: Preparing execution service…', selected: 'build' },
    { owner: true, text: '/host: Preparing ripgrep…', selected: 'build' },
  ])
  expect(selection(owner.session)).toEqual({ host: 'build', cwd: remote })
  expect(selection(other.session)).toBeUndefined()
  await ctx.tools.execute({ calls: [{ type: 'tool-call', id: ToolCallId('host-probe'), name: 'host_probe', arguments: '{}' }], signal: new AbortController().signal, agent: owner })
  expect(seen).toEqual([{ id: 'build', cwd: remote }])
  expect((await run('/host local'))?.result.kind).toBe('success')
  expect(selection(owner.session)).toBeUndefined()

  const entering = Promise.withResolvers<ExecHostOpenContext>()
  const finish = Promise.withResolvers<never>()
  ctx.effect(() => ctx.execHosts.register({ handle: ctx.execHosts.handle('pending'), displayName: 'Pending host' }, {
    open(connection) {
      connection.progress.stage('connect')
      entering.resolve(connection)
      return finish.promise
    },
  }))
  stages.length = 0
  const cancel = new AbortController()
  const cancelled = ctx.commands.execute(owner, `/host pending ${remote}`, [], cancel.signal)
  try {
    const connection = await entering.promise
    cancel.abort(new Error('stop watching'))
    await expect(cancelled).rejects.toThrow('stop watching')
    connection.progress.stage('node')
    expect(stages).toEqual([{ owner: true, text: '/host: Connecting…', selected: undefined }])
  } finally {
    finish.reject(new Error('fixture host stopped'))
  }
  const fiber = ctx.loader.resolve(profile).fiber!
  ctx.loader.remove(profile)
  expect((await fiber.settle()).state).toBe(FiberState.DISPOSED)
  expect(ctx.get('commands')).toBeUndefined()
}, 30_000)
