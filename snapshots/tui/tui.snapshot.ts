/** Replay recorded terminal scenarios (an Auto-mode shell turn, an external subagent task, a chat-preset session across a resume, and a chat export import) through the shipped terminal profile. */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { parseSessionLog } from '@deepseek-ai/dsh-llm-replay'
import {
  assertPersistedSessionVersion, assertSessionFixtureVersion, fixtureContext,
  formatSystemPromptSnapshot, formatToolSchemasSnapshot, latestPersistedSessionPaths,
  normalizeSessionSnapshot, normalizeSessionSnapshots, normalizedSystemPrompts,
  normalizedToolSchemas, parseSnapshotManifest, redactSessionSnapshotIds,
  sessionFixtureName, sessionFixtureNames,
} from '@deepseek-ai/dsh-session-snapshot'
import { runTuiScript } from '../../apps/cli/tests/profiles/tui/tests/run-tui-script.ts'

const root = fileURLToPath(new URL('./auto-review-temperature/', import.meta.url))
const defaultAutoRoot = fileURLToPath(new URL('./default-auto-permission/', import.meta.url))
const externalRoot = fileURLToPath(new URL('./external-subagent/', import.meta.url))
const presetRoot = fileURLToPath(new URL('./preset-chat/', import.meta.url))
const importRoot = fileURLToPath(new URL('./import-chat/', import.meta.url))
const cliPatch = fileURLToPath(new URL('../../apps/cli/tests/profiles/tui/tests/fixtures/cli.patch.yml', import.meta.url))
const mode = process.env.DSH_SNAPSHOT ?? 'replay'
if (!['replay', 'record', 'refresh'].includes(mode)) throw new Error(`unknown DSH_SNAPSHOT mode: ${mode}`)

/** One synthetic DeepSeek export conversation, in the shape the importer reads. */
interface ExportConversation {
  readonly id: string
  readonly title: string
  readonly current_message_id: number
  readonly inserted_at: string
  readonly messages: readonly {
    readonly id: number
    readonly parent_id: number | null
    readonly role: 'USER' | 'ASSISTANT'
    readonly status: string
    readonly inserted_at: string
    readonly fragments: readonly Record<string, unknown>[]
  }[]
}

/** The conversation the import writes below the one-Session limit; its file title becomes the Session title. */
const EXPORT_IMPORTED: ExportConversation = {
  id: 'packing-list',
  title: 'Day trip packing list',
  current_message_id: 2,
  inserted_at: '2026-11-11T02:00:00.000Z',
  messages: [
    {
      id: 1, parent_id: null, role: 'USER', status: 'FINISHED', inserted_at: '2026-11-11T02:00:00.000Z',
      fragments: [{ type: 'REQUEST', content: 'List three things to pack for a day trip.' }],
    },
    {
      id: 2, parent_id: 1, role: 'ASSISTANT', status: 'FINISHED', inserted_at: '2026-11-11T02:00:02.000Z',
      fragments: [{ type: 'RESPONSE', content: 'Water, a snack, and a phone charger.' }],
    },
  ],
}

/** The conversation the one-Session limit leaves out; its text must never reach a stored Session. */
const EXPORT_OMITTED: ExportConversation = {
  id: 'older-notes',
  title: 'Old trip notes',
  current_message_id: 2,
  inserted_at: '2026-11-10T02:00:00.000Z',
  messages: [
    {
      id: 1, parent_id: null, role: 'USER', status: 'FINISHED', inserted_at: '2026-11-10T02:00:00.000Z',
      fragments: [{ type: 'REQUEST', content: 'OLDER_CONVERSATION_MUST_NOT_IMPORT' }],
    },
    {
      id: 2, parent_id: 1, role: 'ASSISTANT', status: 'FINISHED', inserted_at: '2026-11-10T02:00:02.000Z',
      fragments: [{ type: 'RESPONSE', content: 'Old notes.' }],
    },
  ],
}

/**
 * Build a `deepseek_data` ZIP whose index lists three conversations newest
 * first: the newest has no archive entry, so the second is imported and the
 * third exceeds the one-Session limit.
 * @returns the archive bytes.
 */
function chatExportArchive(): Uint8Array {
  return new Uint8Array(zipSync({
    'manifest.json': strToU8(JSON.stringify({ export_format_version: 3 })),
    'chat_session_index.json': strToU8(JSON.stringify([
      {
        id: 'missing-answer', title: 'Missing answer', pinned: false,
        inserted_at: '2026-11-12T03:00:00.000Z', updated_at: '2026-11-12T03:00:02.000Z', message_count: 2,
      },
      {
        id: EXPORT_IMPORTED.id, title: EXPORT_IMPORTED.title, pinned: false,
        inserted_at: EXPORT_IMPORTED.inserted_at, updated_at: '2026-11-11T02:00:02.000Z',
        message_count: EXPORT_IMPORTED.messages.length,
      },
      {
        id: EXPORT_OMITTED.id, title: EXPORT_OMITTED.title, pinned: false,
        inserted_at: EXPORT_OMITTED.inserted_at, updated_at: '2026-11-10T02:00:02.000Z',
        message_count: EXPORT_OMITTED.messages.length,
      },
    ])),
    [`chat_sessions/${EXPORT_IMPORTED.id}.json`]: strToU8(JSON.stringify(EXPORT_IMPORTED)),
    [`chat_sessions/${EXPORT_OMITTED.id}.json`]: strToU8(JSON.stringify(EXPORT_OMITTED)),
  }))
}

describe('TUI recorded-session replay', () => {
  it.skipIf(process.platform === 'win32').each([false, true])('auto-review-temperature (malformed JSON: %s)', async (malformedJson) => {
    const manifest = parseSnapshotManifest(await readFile(join(root, 'snapshot.yml'), 'utf8'))
    expect(manifest).toMatchObject({ profile: 'tui', recording: 'authored', header: { pin: true } })
    const [name] = sessionFixtureNames(await readdir(root))
    if (name === undefined) throw new Error('missing TUI Session fixture')
    const fixture = await readFile(join(root, name), 'utf8')
    assertSessionFixtureVersion(name, fixture)
    const user = parseSessionLog(fixture).find(event => event.type === 'user/message' && event.data.source?.kind === 'user')
    if (user?.type !== 'user/message') throw new Error('TUI Session fixture has no human task')
    const task = user.data.content.filter(block => block.type === 'text').map(block => block.text).join('')
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-tui-recorded-'))
    try {
      const run = await runTuiScript(cwd, ['--patch', join(root, 'cordis.snapshot.yml')], [
        { marker: 'cli-mock/cli-mock', keys: '/theme nord\r' },
        { marker: 'theme: Nord', keys: '/permission auto\r' },
        { marker: '/permission: preset auto', keys: `${task}\r` },
        { marker: 'CLI tool round trip complete: CLI_TOOL_ROUND_TRIP', keys: '\u0007\u001b[H\u001b[B' },
        { marker: 'row 2/', keys: '\u0007/sandbox\r' },
        { marker: 'Sandbox backend', keys: '' },
        { marker: 'Shift+↑ read · Shift+↓ status', keys: '\u001b' },
        { marker: 'Shift+↑ read · Shift+↓ status', keys: '' },
      ], cliPatch, { LINES: '40', DSH_CLI_MOCK_MALFORMED_REVIEW_ONCE: malformedJson ? '1' : '0',
        ...malformedJson ? {} : { NO_COLOR: '', FORCE_COLOR: '1', COLORTERM: '' },
        ...mode === 'record' ? {} : { DSH_TUI_SNAPSHOT_SESSION: join(root, name) } })
      expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(0)
      expect(run.stdout).toContain('CLI tool round trip complete: CLI_TOOL_ROUND_TRIP')
      expect(run.stdout).toContain('├─ status: "CLI_TOOL_ROUND_TRIP"')
      expect(run.stdout).toContain('╰─ items:')
      expect(run.stdout).toContain('├─ [0]: 1')
      expect(run.stdout).toContain('╰─ [1]: true')
      if (!malformedJson) {
        expect(run.raw).toContain('\u001b[38;5;117mstatus\u001b[39m')
        expect(run.raw).toContain('\u001b[38;5;150m"CLI_TOOL_ROUND_TRIP"\u001b[39m')
      }
      expect(run.stdout).toMatch(/[⠁⠈⠐⠠⢀⡀⠄⠂] Prove the CLI tool round trip\. · \d+s/u)
      expect(run.stdout).toContain(`❯ ${task}`)
      expect(run.stdout).toContain('row 2/')
      expect(run.stdout).toContain('Sandbox backend')
      expect(run.stdout).toContain('Container unavailable:')
      expect(run.stdout).toContain('Access preview · Local')
      expect(run.stdout).toContain('Sandbox bypassed: commands run on the host, regardless of backend choice.')
      expect(run.stdout).toContain('Full access also removes file-tool read restrictions.')
      expect(await readFile(join(cwd, '.auto-review-requests'), 'utf8')).toBe(malformedJson ? 'reviewed\nreviewed\n' : 'reviewed\n')
      const storage = join(cwd, '.sessions')
      const paths = latestPersistedSessionPaths(await readdir(storage, { recursive: true }))
      expect(paths).toHaveLength(1)
      const raw = await readFile(join(storage, paths[0]!), 'utf8')
      const version = assertPersistedSessionVersion(basename(paths[0]!), raw)
      const context = fixtureContext(raw)
      const prompts = normalizedSystemPrompts(raw, context)
      const schemas = normalizedToolSchemas(raw, context)
      expect(prompts).toHaveLength(1)
      const prompt = formatSystemPromptSnapshot(prompts[0]!)
      const tools = formatToolSchemasSnapshot(schemas[0]!, schemas.slice(1))
      if (mode === 'replay') {
        const expectedReviews = parseSessionLog(raw).filter(event => event.type === 'plugin:auto-review/review')
        expect(expectedReviews).toHaveLength(1)
        expect(expectedReviews[0]?.data).toMatchObject({ kind: 'reviewed', attempts: malformedJson ? 2 : 1 })
        const comparableRaw = malformedJson
          ? raw.split('\n').map((line) => {
            if (line.trim() === '') return line
            const parsed = JSON.parse(line) as { type?: string; data?: { attempts?: number } }
            if (parsed.type === 'plugin:auto-review/review' && parsed.data?.attempts === 2) {
              return JSON.stringify({ ...parsed, data: { ...parsed.data, attempts: 1 } })
            }
            return line
          }).join('\n')
          : raw
        expect(normalizeSessionSnapshots([comparableRaw], context, { nativeWriterOutput: true }))
          .toEqual(normalizeSessionSnapshots([fixture], fixtureContext(fixture), { nativeWriterOutput: true }))
        expect(schemas).toHaveLength(1 + (manifest.header?.changes ?? 0))
        expect(prompt).toBe(await readFile(join(root, 'system-prompt.expected.md'), 'utf8'))
        expect(tools).toBe(await readFile(join(root, 'tool-schemas.expected.json'), 'utf8'))
      } else if (!malformedJson) {
        const [normalized] = redactSessionSnapshotIds([normalizeSessionSnapshot(raw, context, { identityMode: 'preserve' })])
        await writeFile(join(root, sessionFixtureName(0, version)), normalized!)
        if (manifest.header?.systemPromptSource === undefined) {
          await writeFile(join(root, 'system-prompt.expected.md'), prompt)
        }
        await writeFile(join(root, 'tool-schemas.expected.json'), tools)
      }
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }, 75_000)

  it.skipIf(process.platform === 'win32')('default-auto-permission starts new sessions in auto without DSH_PERMISSION_MODE', async () => {
    const manifest = parseSnapshotManifest(await readFile(join(defaultAutoRoot, 'snapshot.yml'), 'utf8'))
    expect(manifest).toMatchObject({ profile: 'tui', recording: 'authored', header: { pin: true } })
    expect(manifest.permission).toBeUndefined()
    const [name] = sessionFixtureNames(await readdir(defaultAutoRoot))
    if (name === undefined) throw new Error('missing default-auto-permission Session fixture')
    const fixture = await readFile(join(defaultAutoRoot, name), 'utf8')
    assertSessionFixtureVersion(name, fixture)
    const user = parseSessionLog(fixture).find(event => event.type === 'user/message' && event.data.source?.kind === 'user')
    if (user?.type !== 'user/message') throw new Error('default-auto-permission Session fixture has no human task')
    const task = user.data.content.filter(block => block.type === 'text').map(block => block.text).join('')
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-tui-default-auto-snapshot-'))
    try {
      const run = await runTuiScript(cwd, ['--patch', join(defaultAutoRoot, 'cordis.snapshot.yml')], [
        { marker: 'cli-mock/cli-mock', keys: '\u001b[1;2B' },
        { marker: 'effort default · auto', keys: '\u001b' },
        { marker: 'Shift+↑ read · Shift+↓ status', keys: '/permission\r' },
        { marker: 'Permission preset', keys: 'z'.repeat(140) },
        { marker: 'no row matches', keys: '\u001b' },
        { marker: 'type to filter', keys: '' },
        { marker: 'Shift+↑ read · Shift+↓ status', keys: '\u001b' },
        { marker: 'Shift+↑ read · Shift+↓ status', keys: `${task}\r` },
        { marker: 'CLI tool round trip complete: CLI_TOOL_ROUND_TRIP', keys: '' },
      ], cliPatch, {
        DSH_PERMISSION_MODE: undefined,
        ...mode === 'record' ? {} : { DSH_TUI_SNAPSHOT_SESSION: join(defaultAutoRoot, name) },
      })
      expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(0)
      expect(run.stdout).toContain('effort default · auto · ')
      expect(run.stdout).toMatch(/❯ [^\n]*auto[^\n]*✓/u)
      expect(run.stdout).toContain('no row matches')
      expect(run.stdout).toContain(`❯ ${task}`)
      expect(run.stdout).toContain('CLI tool round trip complete: CLI_TOOL_ROUND_TRIP')
      expect(await readFile(join(cwd, '.auto-review-requests'), 'utf8')).toBe('reviewed\n')
      const storage = join(cwd, '.sessions')
      const paths = latestPersistedSessionPaths(await readdir(storage, { recursive: true }))
      expect(paths).toHaveLength(1)
      const raw = await readFile(join(storage, paths[0]!), 'utf8')
      const version = assertPersistedSessionVersion(basename(paths[0]!), raw)
      const events = parseSessionLog(raw)
      expect(events.filter(event => event.type === 'permission/preset').map(event => event.data.preset)).toEqual(['auto'])
      const context = fixtureContext(raw)
      const prompts = normalizedSystemPrompts(raw, context)
      const schemas = normalizedToolSchemas(raw, context)
      expect(prompts).toHaveLength(1)
      const prompt = formatSystemPromptSnapshot(prompts[0]!)
      const tools = formatToolSchemasSnapshot(schemas[0]!, schemas.slice(1))
      if (mode === 'replay') {
        expect(normalizeSessionSnapshots([raw], context, { nativeWriterOutput: true }))
          .toEqual(normalizeSessionSnapshots([fixture], fixtureContext(fixture), { nativeWriterOutput: true }))
        expect(schemas).toHaveLength(1 + (manifest.header?.changes ?? 0))
        expect(prompt).toBe(await readFile(join(defaultAutoRoot, 'system-prompt.expected.md'), 'utf8'))
        expect(tools).toBe(await readFile(join(defaultAutoRoot, 'tool-schemas.expected.json'), 'utf8'))
      } else {
        const [normalized] = redactSessionSnapshotIds([normalizeSessionSnapshot(raw, context, { identityMode: 'preserve' })])
        await writeFile(join(defaultAutoRoot, sessionFixtureName(0, version)), normalized!)
        if (manifest.header?.systemPromptSource === undefined) {
          await writeFile(join(defaultAutoRoot, 'system-prompt.expected.md'), prompt)
        }
        if (manifest.header?.toolSchemasSource === undefined) {
          await writeFile(join(defaultAutoRoot, 'tool-schemas.expected.json'), tools)
        }
      }
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }, 75_000)

  it.skipIf(process.platform === 'win32')('external-subagent', async () => {
    const manifest = parseSnapshotManifest(await readFile(join(externalRoot, 'snapshot.yml'), 'utf8'))
    expect(manifest).toMatchObject({ profile: 'tui', recording: 'authored', header: { pin: true } })
    const [name] = sessionFixtureNames(await readdir(externalRoot))
    if (name === undefined) throw new Error('missing TUI Session fixture')
    const fixture = await readFile(join(externalRoot, name), 'utf8')
    assertSessionFixtureVersion(name, fixture)
    const user = parseSessionLog(fixture).find(event => event.type === 'user/message' && event.data.source?.kind === 'user')
    if (user?.type !== 'user/message') throw new Error('TUI Session fixture has no human task')
    const task = user.data.content.filter(block => block.type === 'text').map(block => block.text).join('')
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-tui-external-'))
    try {
      // The authored model script drives every mode: the mock's built-in script cannot delegate.
      const run = await runTuiScript(cwd, ['--patch', join(externalRoot, 'cordis.snapshot.yml')], [
        { marker: 'cli-mock/cli-mock', keys: `${task}\r` },
        // The task omits the recorded answer, so this marker waits for the finished turn.
        { marker: 'EXTERNAL_TUI_DONE', keys: '/subagents\r' },
        { marker: 'external task · no local session', keys: '\r' },
        // Only the detail page joins these words with a colon.
        { marker: 'external task: no local session', keys: '\u001b' },
        // Leaving the detail reopens the list on the row just read. That frame ends in the footer legend,
        // so the first legend marker closes the list and the second waits for the editor to return.
        { marker: 'Subagent sessions', keys: '' },
        { marker: 'Shift+↑ read · Shift+↓ status', keys: '\u001b' },
        { marker: 'Shift+↑ read · Shift+↓ status', keys: '' },
      ], cliPatch, { DSH_TUI_SNAPSHOT_SESSION: join(externalRoot, name) })
      expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(0)
      expect(run.stdout).toContain(`❯ ${task}`)
      expect(run.stdout).toContain('EXTERNAL_TUI_DONE')
      expect(run.stdout).toContain('Subagent sessions')
      expect(run.stdout).toContain('external snapshot task')
      expect(run.stdout).toContain('external task · no local session')
      expect(run.stdout).toContain('external task: no local session')
      expect(run.stdout).not.toContain('◆ subagent view')
      const storage = join(cwd, '.sessions')
      const paths = latestPersistedSessionPaths(await readdir(storage, { recursive: true }))
      expect(paths).toHaveLength(1)
      const raw = await readFile(join(storage, paths[0]!), 'utf8')
      const catalog = raw.split('\n')
        .filter(line => line.trim() !== '')
        .map(line => JSON.parse(line) as { type?: string; data?: { mode?: string } })
        .filter(row => row.type === 'subagent/catalog')
      expect(catalog.map(row => row.data?.mode)).toEqual(['external'])
      const version = assertPersistedSessionVersion(basename(paths[0]!), raw)
      const context = fixtureContext(raw)
      const prompts = normalizedSystemPrompts(raw, context)
      const schemas = normalizedToolSchemas(raw, context)
      expect(prompts).toHaveLength(1)
      const prompt = formatSystemPromptSnapshot(prompts[0]!)
      const tools = formatToolSchemasSnapshot(schemas[0]!, schemas.slice(1))
      if (mode === 'replay') {
        expect(normalizeSessionSnapshots([raw], context, { nativeWriterOutput: true }))
          .toEqual(normalizeSessionSnapshots([fixture], fixtureContext(fixture), { nativeWriterOutput: true }))
        expect(schemas).toHaveLength(1 + (manifest.header?.changes ?? 0))
        expect(prompt).toBe(await readFile(join(externalRoot, 'system-prompt.expected.md'), 'utf8'))
        expect(tools).toBe(await readFile(join(externalRoot, 'tool-schemas.expected.json'), 'utf8'))
      } else {
        const [normalized] = redactSessionSnapshotIds([normalizeSessionSnapshot(raw, context, { identityMode: 'preserve' })])
        await writeFile(join(externalRoot, sessionFixtureName(0, version)), normalized!)
        await writeFile(join(externalRoot, 'system-prompt.expected.md'), prompt)
        await writeFile(join(externalRoot, 'tool-schemas.expected.json'), tools)
      }
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }, 75_000)

  it.skipIf(process.platform === 'win32')('preset-chat keeps the selected chat preset across a resume', async () => {
    const manifest = parseSnapshotManifest(await readFile(join(presetRoot, 'snapshot.yml'), 'utf8'))
    expect(manifest).toMatchObject({ profile: 'tui', recording: 'authored', header: { pin: true } })
    const [name] = sessionFixtureNames(await readdir(presetRoot))
    if (name === undefined) throw new Error('missing preset-chat Session fixture')
    const fixture = await readFile(join(presetRoot, name), 'utf8')
    assertSessionFixtureVersion(name, fixture)
    const user = parseSessionLog(fixture).find(event => event.type === 'user/message' && event.data.source?.kind === 'user')
    if (user?.type !== 'user/message') throw new Error('preset-chat Session fixture has no human task')
    const task = user.data.content.filter(block => block.type === 'text').map(block => block.text).join('')
    const chatReply = 'CHAT_PRESET_TURN_OK'
    const resumedReply = 'CHAT_PRESET_RESUMED_OK'
    const resumedTask = 'Name one fruit in a short sentence.'
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-tui-preset-chat-'))
    try {
      const patch = join(presetRoot, 'cordis.snapshot.yml')
      // Record replies with the keyless text hook because the chat preset admits no bash call;
      // replay feeds the same text from the recorded script and asserts the committed pins.
      const live = await runTuiScript(cwd, ['--patch', patch], [
        { marker: 'cli-mock/cli-mock', keys: '/preset chat\r' },
        { marker: 'agent preset: chat', keys: `${task}\r` },
        { marker: `❯ ${task}`, keys: '' },
        { marker: chatReply, keys: '' },
      ], cliPatch, mode === 'record'
        ? { DSH_CLI_MOCK_TEXT_REPLY: chatReply }
        : { DSH_TUI_SNAPSHOT_SESSION: join(presetRoot, name) })
      expect(live.exitCode, `${live.stderr}\n${live.stdout}`).toBe(0)
      expect(live.stdout).toContain('agent preset: chat')
      expect(live.stdout).toContain(`❯ ${task}`)
      expect(live.stdout).toContain(chatReply)
      const storage = join(cwd, '.sessions')
      const paths = latestPersistedSessionPaths(await readdir(storage, { recursive: true }))
      expect(paths).toHaveLength(1)
      const path = join(storage, paths[0]!)
      const raw = await readFile(path, 'utf8')
      const version = assertPersistedSessionVersion(basename(path), raw)
      const header = JSON.parse(raw.split('\n')[0]!) as { id: string; agentPreset?: string }
      // The creation header keeps the stock launch default (ptc); the typed selection is the durable record.
      expect(header.agentPreset).toBe('ptc')
      const events = parseSessionLog(raw)
      expect(events.filter(event => event.type === 'agent-preset/selected').map(event => event.data.agentPreset)).toEqual(['chat'])
      expect(events.filter(event => event.type === 'request/header')).toHaveLength(1)
      const context = fixtureContext(raw)
      const prompts = normalizedSystemPrompts(raw, context)
      const schemas = normalizedToolSchemas(raw, context)
      expect(prompts).toHaveLength(1)
      const prompt = formatSystemPromptSnapshot(prompts[0]!)
      const tools = formatToolSchemasSnapshot(schemas[0]!, schemas.slice(1))
      if (mode === 'replay') {
        expect(normalizeSessionSnapshots([raw], context, { nativeWriterOutput: true }))
          .toEqual(normalizeSessionSnapshots([fixture], fixtureContext(fixture), { nativeWriterOutput: true }))
        expect(schemas).toHaveLength(1 + (manifest.header?.changes ?? 0))
        expect(prompt).toBe(await readFile(join(presetRoot, 'system-prompt.expected.md'), 'utf8'))
        expect(tools).toBe(await readFile(join(presetRoot, 'tool-schemas.expected.json'), 'utf8'))
      } else {
        const [normalized] = redactSessionSnapshotIds([normalizeSessionSnapshot(raw, context, { identityMode: 'preserve' })])
        await writeFile(join(presetRoot, sessionFixtureName(0, version)), normalized!)
        if (manifest.header?.systemPromptSource === undefined) {
          await writeFile(join(presetRoot, 'system-prompt.expected.md'), prompt)
        }
        await writeFile(join(presetRoot, 'tool-schemas.expected.json'), tools)
      }
      // The resumed process has no replay script: the recorded preset mounts from the log
      // before the history draws, and the inert text hook answers the follow-up turn.
      const resumed = await runTuiScript(cwd, ['--patch', patch, '--resume', header.id], [
        { marker: chatReply, keys: `${resumedTask}\r` },
        { marker: `❯ ${resumedTask}`, keys: '' },
        { marker: resumedReply, keys: '' },
      ], cliPatch, { DSH_TUI_SNAPSHOT_SESSION: undefined, DSH_CLI_MOCK_TEXT_REPLY: resumedReply })
      expect(resumed.exitCode, `${resumed.stderr}\n${resumed.stdout}`).toBe(0)
      expect(resumed.stdout).toContain(chatReply)
      expect(resumed.stdout).toContain(resumedReply)
      const finalEvents = parseSessionLog(await readFile(path, 'utf8'))
      expect(finalEvents.slice(0, events.length)).toEqual(events)
      const appended = finalEvents.slice(events.length)
      expect(appended[0]).toMatchObject({ type: 'session/end-seed', data: {} })
      const requests = finalEvents.filter(event => event.type === 'request/header')
      expect(requests).toHaveLength(2)
      const firstRequest = requests[0]
      const resumedRequest = requests[1]
      if (firstRequest?.type !== 'request/header' || resumedRequest?.type !== 'request/header') {
        throw new Error('preset-chat resumed turn made no model request')
      }
      expect(resumedRequest.data.header.tools?.map(tool => tool.name))
        .toEqual(firstRequest.data.header.tools?.map(tool => tool.name))
      expect(finalEvents.filter(event => event.type === 'user/message' && event.data.source.kind === 'latest-reminder')).toHaveLength(2)
      expect(finalEvents.filter(event => event.type === 'agent-preset/selected')).toHaveLength(1)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }, 150_000)

  it.skipIf(process.platform === 'win32')('import-chat reports the export result and persists one imported Session', async () => {
    const manifest = parseSnapshotManifest(await readFile(join(importRoot, 'snapshot.yml'), 'utf8'))
    expect(manifest).toMatchObject({ profile: 'tui', recording: 'authored', header: { pin: true } })
    const [name] = sessionFixtureNames(await readdir(importRoot))
    if (name === undefined) throw new Error('missing import-chat Session fixture')
    const fixture = await readFile(join(importRoot, name), 'utf8')
    assertSessionFixtureVersion(name, fixture)
    const user = parseSessionLog(fixture).find(event => event.type === 'user/message' && event.data.source?.kind === 'user')
    if (user?.type !== 'user/message') throw new Error('import-chat Session fixture has no human task')
    const task = user.data.content.filter(block => block.type === 'text').map(block => block.text).join('')
    const reply = 'IMPORT_CHAT_TURN_OK'
    const parent = await mkdtemp(join(tmpdir(), 'dsh-tui-import-chat-'))
    // The fixed basename makes the Workspace title in the report deterministic.
    const cwd = join(parent, 'import-workspace')
    try {
      await mkdir(cwd)
      await writeFile(join(cwd, 'export.zip'), chatExportArchive())
      const patch = join(importRoot, 'cordis.snapshot.yml')
      const run = await runTuiScript(cwd, ['--patch', patch], [
        { marker: 'cli-mock/cli-mock', keys: '/import-chat export.zip\r' },
        { marker: 'conversation(s) exceeded the import limit.', keys: `${task}\r` },
        { marker: `❯ ${task}`, keys: '' },
        { marker: reply, keys: '' },
      ], cliPatch, mode === 'record'
        ? { DSH_CLI_MOCK_TEXT_REPLY: reply }
        : { DSH_TUI_SNAPSHOT_SESSION: join(importRoot, name) })
      expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(0)
      expect(run.stdout).toContain('Imported 1 session(s) into import-workspace.')
      expect(run.stdout).toContain('1 conversation(s) were skipped.')
      expect(run.stdout).toContain('missing-answer: the export has no file for this conversation')
      expect(run.stdout).toContain('1 conversation(s) exceeded the import limit.')
      expect(run.stdout).toContain(reply)
      const storage = join(cwd, '.sessions')
      const logs = await Promise.all(latestPersistedSessionPaths(await readdir(storage, { recursive: true })).map(async (relative) => ({
        path: relative,
        raw: await readFile(join(storage, relative), 'utf8'),
      })))
      expect(logs).toHaveLength(2)
      const main = logs.find(log => log.raw.includes('"type":"command/run"'))
      const imported = logs.find(log => log !== main)
      if (main === undefined || imported === undefined) {
        throw new Error('import-chat stored neither one main Session and one imported Session')
      }
      const version = assertPersistedSessionVersion(basename(main.path), main.raw)
      const mainHeader = JSON.parse(main.raw.split('\n')[0]!) as { agentPreset?: string }
      expect(mainHeader.agentPreset).toBe('standard')
      const events = parseSessionLog(main.raw)
      expect(events.filter(event => event.type === 'request/header')).toHaveLength(1)
      // The report stays in the durable log, not only on the terminal.
      const commands = main.raw.split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line) as {
        type?: string
        data?: { name?: string; text?: string }
      })
      expect(commands.filter(record => record.type === 'command/run').map(record => record.data?.name)).toEqual(['import-chat'])
      const done = commands.filter(record => record.type === 'command/done')
      expect(done).toHaveLength(1)
      expect(done[0]?.data?.text).toContain('Imported 1 session(s) into import-workspace.')
      expect(done[0]?.data?.text).toContain('missing-answer: the export has no file for this conversation')
      expect(done[0]?.data?.text).toContain('1 conversation(s) exceeded the import limit.')
      // The imported Session is a stored Session of its own: its recorded history ends at the
      // seed marker, and only the composition's startup rows follow it.
      const importedEvents = parseSessionLog(imported.raw)
      const seedEnd = importedEvents.findIndex(event => event.type === 'session/end-seed')
      expect(seedEnd).toBeGreaterThan(0)
      expect(importedEvents[seedEnd]).toMatchObject({ type: 'session/end-seed', data: {} })
      expect(importedEvents.slice(seedEnd + 1).map(event => event.type))
        .toEqual(['permission/preset', 'sandbox/mode', 'approval/policy', 'team/mode'])
      expect(importedEvents.some(event => event.type === 'request/header')).toBe(false)
      const title = importedEvents.find(event => event.type === 'session/title')
      expect(title?.type === 'session/title' ? title.data.title : undefined).toBe(EXPORT_IMPORTED.title)
      expect(imported.raw).toContain('List three things to pack for a day trip.')
      expect(imported.raw).not.toContain(EXPORT_OMITTED.title)
      expect(imported.raw).not.toContain('OLDER_CONVERSATION_MUST_NOT_IMPORT')
      const context = fixtureContext(main.raw)
      const prompts = normalizedSystemPrompts(main.raw, context)
      const schemas = normalizedToolSchemas(main.raw, context)
      expect(prompts).toHaveLength(1)
      const prompt = formatSystemPromptSnapshot(prompts[0]!)
      const tools = formatToolSchemasSnapshot(schemas[0]!, schemas.slice(1))
      if (mode === 'replay') {
        expect(normalizeSessionSnapshots([main.raw], context, { nativeWriterOutput: true }))
          .toEqual(normalizeSessionSnapshots([fixture], fixtureContext(fixture), { nativeWriterOutput: true }))
        expect(schemas).toHaveLength(1 + (manifest.header?.changes ?? 0))
        expect(prompt).toBe(await readFile(join(importRoot, 'system-prompt.expected.md'), 'utf8'))
        expect(tools).toBe(await readFile(join(importRoot, 'tool-schemas.expected.json'), 'utf8'))
      } else {
        const [normalized] = redactSessionSnapshotIds([normalizeSessionSnapshot(main.raw, context, { identityMode: 'preserve' })])
        await writeFile(join(importRoot, sessionFixtureName(0, version)), normalized!)
        if (manifest.header?.systemPromptSource === undefined) {
          await writeFile(join(importRoot, 'system-prompt.expected.md'), prompt)
        }
        if (manifest.header?.toolSchemasSource === undefined) {
          await writeFile(join(importRoot, 'tool-schemas.expected.json'), tools)
        }
      }
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }, 90_000)
})
