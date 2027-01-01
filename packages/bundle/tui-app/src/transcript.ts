/**
 * Pure transcript formatting: durable session facts and tool presentation
 * views become plain text rows for the terminal components to draw. Nothing
 * here touches the terminal, the palette, or the agent.
 * @module @deepseek-ai/dsh-tui-app/transcript
 */

import type { ContentBlock, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { TurnEndReason } from '@deepseek-ai/dsh-session'
import type { FileDiff, ToolCallView, ToolResultView } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { diffLines, hunks, type DiffLine, type DiffMark } from './diff.ts'
import { jsonTreeText, type JsonRowStyle } from './json-tree.ts'
import { rawInputBody } from './stream-args.ts'

/** Unchanged rows shown around each diff hunk. */
const DIFF_CONTEXT_LINES = 2

/**
 * Join the text of the text blocks in `blocks`; other block kinds are
 * summarized in brackets so a card never hides that they exist.
 * @param blocks - model or tool content.
 * @returns the readable text.
 */
export function contentText(blocks: readonly ContentBlock[]): string {
  return blocks.map((block) => {
    if (block.type === 'text') return block.text
    if (block.type === 'reasoning') return ''
    return `[${block.type}]`
  }).filter(part => part !== '').join('\n')
}

/**
 * Join the blocks of one kind in an assistant message, one blank line apart,
 * so consecutive blocks read as paragraphs instead of one run of words.
 * @param blocks - the message's content blocks, in model order.
 * @param type - which kind of block to collect.
 * @returns the joined text; empty when the message holds none of that kind.
 */
export function assistantBlockText(blocks: readonly ContentBlock[], type: 'text' | 'reasoning'): string {
  return blocks
    .flatMap(block => (block.type === 'text' || block.type === 'reasoning') && block.type === type && block.text !== '' ? [block.text] : [])
    .join('\n\n')
}

/**
 * Add the failure reason a tool recorded outside its model-facing content as
 * the last row of a failed card's body.
 * @param body - the card body rows and their parallel presentation arrays.
 * @param reason - the durable `error.reason`, when the tool recorded one.
 * @returns `body` unchanged when the reason is absent or blank, otherwise a
 * copy ending on a `reason:` row, with every parallel array kept as long as the rows.
 */
export function withFailureReason(body: ToolBody, reason: string | undefined): ToolBody {
  const line = reason?.replace(/\s+/gu, ' ').trim()
  if (line === undefined || line === '') return body
  const rows = body.lines.length
  const extend = <T>(parallel: readonly (T | undefined)[] | undefined): (T | undefined)[] | undefined => {
    if (parallel === undefined) return undefined
    return [...parallel, ...Array.from({ length: rows + 1 - parallel.length }, () => undefined)]
  }
  const code = extend(body.code)
  const json = extend(body.json)
  const diff = extend(body.diff)
  return {
    ...body,
    lines: [...body.lines, `reason: ${line}`],
    ...code === undefined ? {} : { code },
    ...json === undefined ? {} : { json },
    ...diff === undefined ? {} : { diff },
  }
}

/**
 * The notice one prune pass earns: the pruner shortens old tool results in
 * the model's context while each card keeps the output the user saw.
 * @param count - how many results the pass pruned.
 * @param tokens - the estimated tokens those results held before pruning.
 * @returns the notice text.
 */
export function pruneNotice(count: number, tokens: number): string {
  const noun = count === 1 ? 'tool result' : 'tool results'
  return `pruned ${String(count)} ${noun} to head and tail in the model's context (~${formatTokens(tokens)} tokens before) · cards keep the full output`
}

/**
 * The notice one answered approval request earns.
 * @param toolName - the tool the question was about.
 * @param outcome - how the answerer chain settled it.
 * @param reason - the asker's explanation, when it gave one.
 * @returns e.g. `bash: allowed once · writes outside the workspace`.
 */
export function approvalNotice(toolName: string, outcome: ApprovalOutcome, reason: string | undefined): string {
  const label = outcome === 'allowed-once' ? 'allowed once' : outcome
  const why = reason?.replace(/\s+/gu, ' ').trim()
  return why === undefined || why === '' ? `${toolName}: ${label}` : `${toolName}: ${label} · ${why}`
}

/**
 * Compact token count with a thousands/millions/billions unit: `950`, `1.2k`,
 * `12.3k`, `3.4M`, `1.2B`. A trailing `.0` is dropped so `1000` reads `1k`.
 * @param count - a non-negative token count.
 * @returns the formatted count.
 */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count)
  if (count < 1_000_000) return formatScaled(count / 1000, 'k')
  if (count < 1_000_000_000) return formatScaled(count / 1_000_000, 'M')
  return formatScaled(count / 1_000_000_000, 'B')
}

/**
 * One decimal place and a unit letter, dropping a trailing `.0`.
 * @param value - the count already divided by the unit's base.
 * @param unit - `k`, `M`, or `B`.
 * @returns the compact count.
 */
function formatScaled(value: number, unit: string): string {
  const fixed = value.toFixed(1)
  return `${fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed}${unit}`
}

/**
 * Compact elapsed time for the live counters: `0s`, `8s`, `1m12s`, `1h04m`,
 * `26h07m`. Seconds are truncated rather than rounded, so a counter never
 * reports a second that has not passed, and a negative input — a clock that
 * moved backwards between two samples — reads `0s`. A unit under a larger one
 * is padded to two digits so the text keeps its width while a counter runs,
 * and past an hour the seconds are dropped. `formatDuration` in `status.ts`
 * reports recorded model and tool times instead: tenths under a minute, and
 * no hour unit.
 * @param ms - elapsed milliseconds.
 * @returns the formatted duration.
 */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor(total / 60) % 60
  const seconds = total % 60
  if (hours > 0) return `${String(hours)}h${String(minutes).padStart(2, '0')}m`
  if (minutes > 0) return `${String(minutes)}m${String(seconds).padStart(2, '0')}s`
  return `${String(seconds)}s`
}

/**
 * `YYYY-MM-DD HH:MM` in UTC: how this terminal dates a recorded moment, in
 * the session picker, the subagent details, and the status bar alike.
 * @param ms - a Unix timestamp in milliseconds.
 * @returns the formatted timestamp.
 */
export function formatTimestamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
}

/** Cumulative usage across the session's committed assistant messages. */
export interface UsageTotals {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  /** The most recent request's prompt size, the live context estimate. */
  lastInputTokens: number
}

/** The zero totals a fresh session starts from. */
export const EMPTY_USAGE: UsageTotals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, lastInputTokens: 0 }

/** Characters treated as one token when the provider has not yet reported usage. */
const CHARS_PER_TOKEN = 4

/**
 * Approximate a token count from streamed character length, the same 4-chars
 * rule the Cursor adapter uses when a provider omits prompt usage.
 * @param chars - non-negative character count; a negative value counts as 0.
 * @returns `ceil(chars / 4)`.
 */
export function estimateTokens(chars: number): number {
  return Math.ceil(Math.max(0, chars) / CHARS_PER_TOKEN)
}

/** Prompt tokens occupying the context window: uncached input plus cache read. */
function promptTokens(usage: TokenUsage): number {
  return usage.inputTokens + (usage.cacheReadTokens ?? 0)
}

/**
 * Billed prompt tokens of one usage record: uncached input plus cache read
 * and cache write.
 * @param usage - one model call's usage.
 * @returns the billed send count.
 */
export function billedInputTokens(usage: TokenUsage): number {
  return promptTokens(usage) + (usage.cacheWriteTokens ?? 0)
}

/**
 * Fold an in-flight model call into the session totals for the footer.
 * @param totals - committed totals so far.
 * @param live - the current call; absent leaves `totals` unchanged.
 * @returns the totals the footer should draw right now.
 */
export function withLiveUsage(totals: UsageTotals, live: TokenUsage | undefined): UsageTotals {
  if (live === undefined) return totals
  const prompt = promptTokens(live)
  return {
    inputTokens: totals.inputTokens + live.inputTokens,
    outputTokens: totals.outputTokens + live.outputTokens,
    cacheReadTokens: totals.cacheReadTokens + (live.cacheReadTokens ?? 0),
    lastInputTokens: prompt > 0 ? prompt : totals.lastInputTokens,
  }
}

/**
 * The ↑send ↓receive suffix the working spinner draws for the current call.
 * @param usage - the in-flight call; absent or zero draws nothing.
 * @returns the suffix without a leading space, or the empty string.
 */
export function formatLiveUsage(usage: TokenUsage | undefined): string {
  if (usage === undefined) return ''
  const send = billedInputTokens(usage)
  const parts: string[] = []
  if (send > 0) parts.push(`↑${formatTokens(send)}`)
  if (usage.outputTokens > 0) parts.push(`↓${formatTokens(usage.outputTokens)}`)
  return parts.length === 0 ? '' : `${parts.join(' ')} tokens`
}

/**
 * Fold one committed usage record into the totals.
 * @param totals - the totals so far.
 * @param usage - the message's usage.
 * @returns the new totals.
 */
export function addUsage(totals: UsageTotals, usage: TokenUsage): UsageTotals {
  return {
    inputTokens: totals.inputTokens + usage.inputTokens,
    outputTokens: totals.outputTokens + usage.outputTokens,
    cacheReadTokens: totals.cacheReadTokens + (usage.cacheReadTokens ?? 0),
    lastInputTokens: promptTokens(usage),
  }
}

/**
 * The one-line usage summary drawn in the footer.
 * @param totals - the cumulative totals.
 * @returns the summary, or an empty string before the first committed message.
 */
export function formatUsage(totals: UsageTotals): string {
  if (totals.inputTokens === 0 && totals.outputTokens === 0) return ''
  const parts = [`↑${formatTokens(totals.inputTokens)}`, `↓${formatTokens(totals.outputTokens)}`]
  if (totals.cacheReadTokens > 0) parts.push(`cache ${formatTokens(totals.cacheReadTokens)}`)
  parts.push(`last prompt ${formatTokens(totals.lastInputTokens)}`)
  return parts.join(' ')
}

/**
 * Next-step guidance appended to final turn-failure notices for known failure
 * codes, adapted from Web `failure-copy.ts` for terminal commands. Unknown
 * codes keep only their diagnostic line.
 */
const TURN_FAILURE_GUIDANCE: Readonly<Record<string, string>> = {
  MISSING_CREDENTIAL: 'Set an API key or sign in with /login, or choose another model with /model.',
  INVALID_CREDENTIAL: 'Check or replace the API key and send again.',
  AUTH: 'Check the API key and provider base URL, or sign in again with /login.',
  ACCOUNT_SIGN_IN_REQUIRED: 'Sign in with /login and send again, or check the provider base URL.',
  ACCOUNT_TOKEN_INVALID: 'Sign in again with /login, then send again.',
  QUOTA: 'Top up your balance with the model provider, or choose another model with /model.',
  ACCOUNT_QUOTA: 'Check your account balance and top up, or choose another model with /model.',
  TRANSPORT: 'Check your network, proxy, or firewall, then send again or use /retry.',
  TIMEOUT: 'Try again later, or use /retry.',
  STREAM_CLOSED: 'Send again or use /retry.',
  RATE_LIMIT: 'Wait a moment, then send again or use /retry.',
  SERVER: 'The provider had a temporary error; try again later or use /retry.',
  EMPTY_RESPONSE: 'Send again or use /retry.',
  INVALID_TOOL_ARGUMENTS: 'Send again or use /retry.',
  MALFORMED_RESPONSE: 'Send again; if it keeps happening, check the provider base URL.',
  INVALID_RESPONSE: 'Send again; if it keeps happening, check the provider base URL.',
  PI_AI_ERROR: 'Send again, or choose another model with /model.',
  NO_ADAPTER: 'Choose an available model with /model.',
  UNKNOWN_MODEL: 'Choose another model with /model.',
  MODEL_UNSUPPORTED: 'Choose another model with /model.',
  CLIENT_UPGRADE_REQUIRED: 'Upgrade DeepSeek Harness, or choose another model with /model.',
  UNSUPPORTED_REASONING_EFFORT: 'Choose another reasoning effort with /effort.',
  INVALID_CONFIG: 'Check the model configuration and base URL.',
  CONTEXT_WINDOW_EXCEEDED: 'Run /compact and send again, or start a new session with /new.',
  MODEL_SWITCH_COMPACTION_FAILED: 'Send again, or choose a model with a larger context window using /model.',
  CONTENT_REFUSED: 'Edit your message and send again.',
  UNSUPPORTED_CONTENT: 'Remove unsupported content or choose another model with /model.',
  FILES_API: 'Send again.',
  IMAGE_OFFLOAD_REQUIRED: 'Remove some images, or start a new session with /new.',
  INVALID_REQUEST: 'Choose another model with /model, or start a new session with /new.',
}

const HTTP_FAILURE_GUIDANCE = 'Check the provider base URL and model (/model), then try again.'

/**
 * Look up an actionable next step for a final turn failure code.
 * @param code - failure code recorded on `turn/end`.
 * @returns guidance for known codes and `HTTP_*` statuses; undefined otherwise.
 */
function turnFailureGuidance(code: string): string | undefined {
  if (Object.hasOwn(TURN_FAILURE_GUIDANCE, code)) return TURN_FAILURE_GUIDANCE[code]
  if (/^HTTP_\d+$/u.test(code)) return HTTP_FAILURE_GUIDANCE
  return undefined
}

/**
 * The notice a closed turn earns, or undefined for an ordinary completion.
 * @param reason - the durable turn-end reason.
 * @returns the notice text.
 */
export function turnEndNotice(reason: TurnEndReason): string | undefined {
  switch (reason.kind) {
    case 'completed':
      return undefined
    case 'aborted':
      return 'turn stopped'
    case 'blocked':
      return 'turn blocked: the model produced nothing the loop could continue'
    case 'error': {
      const prefix = `turn failed: ${reason.error.code}: ${reason.error.message}`
      const guidance = turnFailureGuidance(reason.error.code)
      return guidance === undefined ? prefix : `${prefix} · ${guidance}`
    }
    case 'max-tokens':
      return 'turn reached the output token ceiling'
    case 'interrupted':
      return 'turn was interrupted by an earlier process exit'
    default:
      return `turn ended: ${reason.kind}`
  }
}

/**
 * One-line text for a failure value from a handler, a service, or the host.
 * @param error - the thrown or rejected value.
 * @returns the error message, or the value rendered as a string.
 */
export function describeFailure(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The source behind one card row, so the card can draw it in syntax colour:
 * the row is `prefix + source`, and only `source` is coloured.
 */
export interface CodeSpan {
  /** The language hint the highlighter resolves; unknown hints draw plain. */
  lang: string
  /** The row's own text before the source, which leads its first line only: a line number, a diff sign, an indent. */
  prefix: string
  /** The source text: one line without its newline, or several joined by `\n` when one row holds a multi-line command. */
  source: string
}

/** The prompt drawn before a user-typed or model-run shell command. */
export const SHELL_COMMAND_PREFIX = '$ '

/**
 * The transcript row for one shell command, with the prompt outside the source.
 * @param command - the command text, which may hold several lines.
 * @returns `$ ${command}`, still one row: the prompt leads the first line only.
 */
export function shellCommandRow(command: string): string {
  return `${SHELL_COMMAND_PREFIX}${command}`
}

/**
 * The span that colours one shell command after {@link SHELL_COMMAND_PREFIX}.
 * @param command - the command text the highlighter tokenises.
 * @returns the span; an unknown or unloaded grammar leaves the row plain.
 */
export function shellCommandSpan(command: string): CodeSpan {
  return { lang: 'shellscript', prefix: SHELL_COMMAND_PREFIX, source: command }
}

/**
 * One `$ command` row plus any following plain rows, with the span only on
 * the command so output, a cwd, or a description stays uncoloured.
 * @param command - the command text.
 * @param extra - rows drawn under the command.
 * @returns the body the card or the user-shell block paints.
 */
export function shellCommandBody(command: string, extra: readonly string[] = []): { lines: string[]; code: (CodeSpan | undefined)[] } {
  return {
    lines: [shellCommandRow(command), ...extra],
    code: [shellCommandSpan(command), ...extra.map(() => undefined)],
  }
}

/** Card body rows with, per row, the code span a highlighter may colour. */
export interface ToolBody {
  /** The plain rows, as the inspector and the keyboard walk read them. */
  lines: string[]
  /** One entry per row; absent, or undefined at an index, for a row that is not code. */
  code?: (CodeSpan | undefined)[]
  /** One entry per row; absent, or undefined at an index, for a row that is not a JSON tree row. */
  json?: (JsonRowStyle | undefined)[]
  /** One entry per row; absent, or undefined at an index, for a row that is not a diff addition or removal. */
  diff?: (DiffMark | undefined)[]
  /** Whether these rows are shell output to distinguish from the syntax-colored command. */
  shellOutput?: boolean
  /** Compact settled headline suffix for collapsed `read` and `search` cards (e.g. ` · 4 lines`). */
  summary?: string
}

/** A tool card's call half. */
export interface ToolCallText extends ToolBody {
  /** The card headline after the tool name; empty when the tool declares no presenter. */
  title: string
}

/**
 * The extension of a path, lowercased, as a language hint for its content.
 * @param path - a file path in either separator style.
 * @returns the extension without its dot, or undefined for a dotfile or an
 * extensionless name.
 */
function extensionOf(path: string): string | undefined {
  const base = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? undefined : base.slice(dot + 1).toLowerCase()
}

/**
 * Whether a tool delegates to a subagent, by the same name rule the browser's
 * process view applies: the `subagent` tool and every `subagent_*` tool.
 * @param name - the tool name.
 * @returns true for a tool whose card draws as one compact subagent row.
 */
export function isSubagentTool(name: string): boolean {
  return name === 'subagent' || name.startsWith('subagent_')
}

/** What a compact subagent row draws: the delegated task and its route. */
export interface SubagentRowFacts {
  /** The call's short task description; empty until the arguments carry one. */
  description: string
  /** Dim facts after the description: the requested model and the background mode, when the call names them. */
  meta: string[]
}

/**
 * Read a subagent call's arguments into the facts its compact row draws.
 * @param args - the parsed arguments, or undefined while they do not parse yet.
 * @returns the description and the dim facts; empty ones for arguments that carry none.
 */
export function subagentRowFacts(args: unknown): SubagentRowFacts {
  const record: Partial<Record<string, unknown>> = typeof args === 'object' && args !== null ? { ...args } : {}
  const text = (value: unknown): string | undefined => typeof value === 'string' && value !== '' ? value : undefined
  const meta: string[] = []
  const model = text(record.model)
  if (model !== undefined) meta.push(model)
  if (record.run_in_background === true) meta.push('background')
  return { description: text(record.description) ?? '', meta }
}

/**
 * Parse the model's raw argument JSON for presentation.
 * @param argumentsJson - the `tool/call` event's verbatim argument string.
 * @returns the parsed value, or undefined when it is not JSON.
 */
export function parseArguments(argumentsJson: string): unknown {
  let value: unknown
  try {
    value = JSON.parse(argumentsJson)
  } catch {
    // The model may emit malformed JSON; the card then shows the raw string.
    return undefined
  }
  return value
}

/**
 * Render a diff for a card body.
 * @param diff - one file's old and new text.
 * @returns rows prefixed with `+`, `-`, or two spaces, plus `…` gap markers.
 */
export function diffRows(diff: FileDiff): string[] {
  return diffBody(diff).lines
}

/**
 * Render a diff for a card body, with the code span behind each changed or
 * context row so the card can colour the file's own language. A diff that
 * names where its sides start in the file leads each row with its file line:
 * the new side's for an added or context row, the old side's for a removed one.
 * @param diff - one file's old and new text.
 * @returns the rows and their spans; the `…` gap markers carry no span.
 */
export function diffBody(diff: FileDiff): Required<Pick<ToolBody, 'lines' | 'code' | 'diff'>> {
  return paintDiffRows(hunkRows(diff), extensionOf(diff.path))
}

/** The rows one hunk shows, numbered, with `undefined` where unchanged rows were elided. */
function hunkRows(diff: FileDiff): (NumberedDiffLine | undefined)[] {
  return hunks(numberDiffLines(diffLines(diff.oldText, diff.newText), diff.oldStart, diff.newStart), DIFF_CONTEXT_LINES)
}

/**
 * Draw one file's rows behind one line-number gutter.
 * @param rows - the rows, `undefined` marking elided ones.
 * @param lang - the file's language; absent when its path names none.
 * @returns the drawn rows and their spans.
 */
function paintDiffRows(rows: readonly (NumberedDiffLine | undefined)[], lang: string | undefined): ReturnType<typeof diffBody> {
  const digits = rows.reduce((widest, row) => Math.max(widest, row?.number === undefined ? 0 : String(row.number).length), 0)
  const lines: string[] = []
  const code: (CodeSpan | undefined)[] = []
  const marks: (DiffMark | undefined)[] = []
  for (const row of rows) {
    if (row === undefined) {
      lines.push(`${' '.repeat(digits === 0 ? 0 : digits + 1)}  …`)
      code.push(undefined)
      marks.push(undefined)
      continue
    }
    const sign = row.kind === 'added' ? '+ ' : row.kind === 'removed' ? '- ' : '  '
    const gutter = digits === 0 ? '' : `${(row.number === undefined ? '' : String(row.number)).padStart(digits)} `
    const prefix = gutter + sign
    lines.push(prefix + row.text)
    code.push(lang === undefined ? undefined : { lang, prefix, source: row.text })
    marks.push(row.kind === 'context' ? undefined : row.kind)
  }
  return { lines, code, diff: marks }
}

/** One aligned diff row with the file line it sits on, when the diff names one. */
interface NumberedDiffLine extends DiffLine {
  number?: number
}

/**
 * Number aligned diff rows from where each side starts in the file.
 * @param lines - the aligned rows, in order.
 * @param oldStart - the old side's first file line; absent leaves removed rows unnumbered.
 * @param newStart - the new side's first file line; absent leaves added and context rows unnumbered.
 * @returns the rows, each carrying its file line when its side has a start.
 */
function numberDiffLines(lines: readonly DiffLine[], oldStart: number | undefined, newStart: number | undefined): NumberedDiffLine[] {
  let previous = oldStart
  let next = newStart
  return lines.map((line) => {
    const number = line.kind === 'removed' ? previous : next
    if (line.kind !== 'added' && previous !== undefined) previous += 1
    if (line.kind !== 'removed' && next !== undefined) next += 1
    return number === undefined ? line : { ...line, number }
  })
}

/**
 * Whether a card headline already names the file at `path`: as the path
 * itself, as its tail (an applied edit reports the resolved path), or as the
 * last word of a headline that opens with a command.
 * @param headline - the card headline.
 * @param path - a diff's file path.
 * @returns true when a path row under the headline would repeat it.
 */
function namesFile(headline: string, path: string): boolean {
  // A call's own argument may be written relative to the working directory.
  const tail = headline.replace(/^\.[\\/]/u, '')
  return tail !== '' && (path === tail || headline.endsWith(` ${path}`)
    || path.endsWith(`/${tail}`) || path.endsWith(`\\${tail}`))
}

/**
 * Concatenate bodies: a heading row per file, then that file's hunks, a gap
 * row between two hunks of one file.
 * @param diffs - the hunks in display order.
 * @param headline - the card headline above the rows; when every diff is one
 * file it names, the path row is left out. Absent keeps every path.
 * @returns one body for the whole card half.
 */
function diffsBody(diffs: readonly FileDiff[], headline?: string): ReturnType<typeof diffBody> {
  const files: { path: string; rows: (NumberedDiffLine | undefined)[] }[] = []
  for (const diff of diffs) {
    const rows = hunkRows(diff)
    const file = files.at(-1)
    if (file?.path !== diff.path) {
      files.push({ path: diff.path, rows })
      continue
    }
    // Each hunk marks its own elided rows; one gap row stands between two of them.
    if (file.rows.at(-1) === undefined) file.rows.pop()
    file.rows.push(undefined, ...rows[0] === undefined ? rows.slice(1) : rows)
  }
  const only = files.length === 1 ? files[0] : undefined
  const omit = only !== undefined && headline !== undefined && namesFile(headline, only.path)
  const lines: string[] = []
  const code: (CodeSpan | undefined)[] = []
  const marks: (DiffMark | undefined)[] = []
  for (const file of files) {
    if (!omit) {
      lines.push(file.path)
      code.push(undefined)
      marks.push(undefined)
    }
    const body = paintDiffRows(file.rows, extensionOf(file.path))
    lines.push(...body.lines)
    code.push(...body.code)
    marks.push(...body.diff)
  }
  return { lines, code, diff: marks }
}

/**
 * One tool name as a headline opens with it: lowercase, with `_` and `-` read
 * as spaces, so `web_search` matches a `Web search …` headline.
 * @param text - the tool name or the headline's opening run.
 * @returns the comparable form.
 */
function headlineWord(text: string): string {
  return text.toLowerCase().replaceAll(/[_-]+/gu, ' ')
}

/**
 * The headline drawn after a tool's own name, without the name a presenter
 * repeated. A view titled `Read src/app.ts` under the `read` tool draws
 * `src/app.ts`, so the name is read once wherever the two are drawn together.
 * @param toolName - the tool the call names.
 * @param title - the presenter's title.
 * @returns the title, or what follows the repeated name; empty when the title
 * is the name alone.
 */
export function cardHeadline(toolName: string, title: string): string {
  const name = headlineWord(toolName)
  if (name === '' || headlineWord(title.slice(0, name.length)) !== name) return title
  const rest = title.slice(name.length)
  if (rest === '') return ''
  return rest.startsWith(' ') ? rest.trimStart() : title
}

/**
 * Text for a tool call from its presentation view, falling back to the raw
 * arguments when the tool declares no presenter.
 * @param argumentsJson - the verbatim argument JSON.
 * @param view - the tool's `presentCall` view, when it has one.
 * @param toolName - the tool the call names, whose repeat the headline drops.
 * @param drawn - `standalone` where no headline is drawn above the rows, as in
 * an approval prompt, so every diff keeps its path.
 * @returns the card's call text.
 */
export function toolCallText(
  argumentsJson: string,
  view: ToolCallView | undefined,
  toolName: string,
  drawn: 'card' | 'standalone' = 'card',
): ToolCallText {
  if (view === undefined) {
    const parsed = parseArguments(argumentsJson)
    const summary = parsed === undefined ? argumentsJson : JSON.stringify(parsed)
    if (summary === '{}' || summary === '') return { title: '', lines: [] }
    return { title: '', ...jsonTreeText(summary) ?? { lines: [summary] } }
  }
  switch (view.card) {
    case 'generic': {
      const body = view.content === undefined
        ? rawInputBody(view.rawInput)
        : { lines: contentText(view.content).split('\n') }
      return { title: cardHeadline(toolName, view.title), ...body }
    }
    case 'terminal': {
      // The command is the card's own `$` row, so the headline carries the
      // call's summary instead and no card draws the command twice.
      const title = cardHeadline(toolName, view.description ?? '')
      const extra = view.cwd === undefined ? [] : [`cwd: ${view.cwd}`]
      if (view.title === '') return { title, lines: extra }
      return { title, ...shellCommandBody(view.title, extra) }
    }
    case 'diff': {
      const title = cardHeadline(toolName, view.title)
      return { title, ...diffsBody(view.diffs, drawn === 'card' ? title : undefined) }
    }
    default:
      return assertNever(view, 'tui tool call view')
  }
}

/** Plain text or a structured tree when the complete result is a JSON object or array. */
function contentResultBody(content: readonly ContentBlock[]): ToolBody {
  const text = contentText(content)
  const tree = jsonTreeText(text)
  if (tree !== undefined) return tree
  return { lines: text.split('\n').filter(line => line !== '') }
}

/**
 * Text rows for a completed tool call from its presentation view, falling
 * back to the model-facing result content.
 * @param view - the tool's `presentResult` view, when it has one.
 * @param content - the model-facing result content.
 * @returns the rows, before any preview truncation.
 */
export function toolResultLines(view: ToolResultView | undefined, content: readonly ContentBlock[]): string[] {
  return toolResultBody(view, content).lines
}

/**
 * {@link toolResultLines} with code spans for `read` and `diff` cards, JSON
 * token ranges for complete object or array output, the shell-output marker
 * for terminal cards, and compact summaries for collapsed `read`/`search` cards.
 * @param view - the tool's `presentResult` view, when it has one.
 * @param content - the model-facing result content.
 * @param includeDiffContent - retain result text alongside a diff view.
 * @param callTitle - card headline used to drop a redundant single-file diff path.
 * @returns the rows and their aligned presentation metadata.
 */
export function toolResultBody(
  view: ToolResultView | undefined,
  content: readonly ContentBlock[],
  includeDiffContent = false,
  callTitle?: string,
): ToolBody {
  if (view === undefined) return contentResultBody(content)
  switch (view.card) {
    case 'generic':
      return contentResultBody(view.content ?? content)
    case 'terminal': {
      const tree = jsonTreeText(view.output ?? '')
      const lines = tree?.lines ?? (view.output ?? '').split('\n')
      const json: (JsonRowStyle | undefined)[] | undefined = tree === undefined ? undefined : [...tree.json]
      while (tree === undefined && lines.length > 0 && lines.at(-1) === '') lines.pop()
      if (view.exitCode !== undefined && view.exitCode !== 0) {
        lines.push(`exit ${String(view.exitCode)}`)
        json?.push(undefined)
      }
      if (view.signal !== undefined) {
        lines.push(`signal ${view.signal}`)
        json?.push(undefined)
      }
      return { lines, shellOutput: true, ...json === undefined ? {} : { json } }
    }
    case 'diff': {
      const body = diffsBody(view.diffs, callTitle)
      if (!includeDiffContent) return body
      const text = contentText(content)
      if (text === '') return body
      const lines = text.split('\n')
      const prefix = lines.map(() => undefined)
      return { lines: [...lines, ...body.lines], code: [...prefix, ...body.code], diff: [...prefix, ...body.diff] }
    }
    case 'search': {
      const lines = view.shape === 'matches'
        ? view.files.flatMap(file => file.matches.map(match => `${file.path}:${String(match.lineNumber)}: ${match.line}`))
        : [...view.paths]
      if (view.truncated) lines.push(`… ${String(view.total)} total`)
      // A truncated result's total is exact, counted before the cap.
      const found = view.shape === 'matches'
        ? view.files.reduce((sum, file) => sum + file.matches.length, 0)
        : view.paths.length
      const count = String(view.truncated ? view.total : found)
      const unit = view.shape === 'matches'
        ? (count === '1' ? 'match' : 'matches')
        : (count === '1' ? 'file' : 'files')
      return { lines, summary: ` · ${count} ${unit}` }
    }
    case 'read': {
      const lang = view.lang
      const rows = view.lines.map(line => ({ prefix: `${String(line.number).padStart(4)}│ `, source: line.text }))
      const count = rows.length
      return {
        lines: rows.map(row => `${row.prefix}${row.source}`),
        summary: ` · ${String(count)} ${count === 1 ? 'line' : 'lines'}`,
        ...lang === undefined ? {} : { code: rows.map(row => ({ lang, ...row })) },
      }
    }
    case 'web': {
      if (view.kind === 'fetch') return { lines: [`${view.url} (${String(view.statusCode)})`] }
      const lines = view.sources.flatMap(({ title, url, image }) => {
        const page = title === undefined ? url : `${title} — ${url}`
        if (image === undefined) return [page]
        return [page, image.alt === undefined ? `Image: ${image.url}` : `Image: ${image.alt} — ${image.url}`]
      })
      if (view.answer !== undefined) lines.unshift(view.answer)
      return { lines }
    }
    default:
      return assertNever(view, 'tui tool result view')
  }
}

/**
 * Draw card rows in syntax colour where a highlighter and a span allow it.
 * Consecutive spans of one language are coloured as one block, so a comment
 * or string that spans rows keeps its colour; a group the highlighter cannot
 * colour yet, or colours to a different number of lines than its sources
 * hold, draws plain and is drawn again once its grammar lands.
 * @param lines - the plain rows.
 * @param code - the span behind each row, aligned by index; absent rows draw plain.
 * @param highlight - the highlighter; absent draws every row plain.
 * @returns the rows to draw, same length as `lines`.
 */
export function paintCodeRows(
  lines: readonly string[],
  code: readonly (CodeSpan | undefined)[] | undefined,
  highlight: { lines(code: string, lang: string | undefined): string[] | undefined } | undefined,
): string[] {
  if (code === undefined || highlight === undefined) return [...lines]
  const out = [...lines]
  let index = 0
  while (index < lines.length) {
    const span = code[index]
    if (span === undefined) {
      index += 1
      continue
    }
    let end = index + 1
    while (end < lines.length && code[end]?.lang === span.lang) end += 1
    const group = code.slice(index, end) as CodeSpan[]
    // The highlighter answers one line per source line, and a row may hold several.
    const heights = group.map(row => row.source.split('\n').length)
    const coloured = highlight.lines(group.map(row => row.source).join('\n'), span.lang)
    if (coloured !== undefined && coloured.length === heights.reduce((total, height) => total + height, 0)) {
      let taken = 0
      for (const [offset, row] of group.entries()) {
        const height = heights[offset] as number
        out[index + offset] = `${row.prefix}${coloured.slice(taken, taken + height).join('\n')}`
        taken += height
      }
    }
    index = end
  }
  return out
}

/**
 * Cut rows to a maximum, naming what was left out on one trailing row. Every
 * surface that shows part of something longer folds it this way - the collapsed
 * tool card, an approval's call detail, the focused-section inspector - and each
 * names the key that shows the rest.
 * @param lines - the full rows.
 * @param keep - rows kept ahead of the marker.
 * @param marker - builds the trailing row from the number of rows left out.
 * @returns the rows to draw; a copy of `lines` when they all fit.
 */
export function foldRows(lines: readonly string[], keep: number, marker: (hidden: number) => string): string[] {
  if (lines.length <= keep) return [...lines]
  return [...lines.slice(0, keep), marker(lines.length - keep)]
}

/**
 * Cut rows to a maximum, keeping the last `keep` rows and naming what was left
 * out on one leading row.
 * @param lines - the full rows.
 * @param keep - rows kept after the marker.
 * @param marker - builds the leading row from the number of rows left out.
 * @returns the rows to draw; a copy of `lines` when they all fit.
 */
export function foldTailRows(lines: readonly string[], keep: number, marker: (hidden: number) => string): string[] {
  if (lines.length <= keep) return [...lines]
  return [marker(lines.length - keep), ...lines.slice(-keep)]
}

/**
 * The fold marker for earlier rows hidden above a shell card's tail.
 * @param hidden - rows omitted before the kept tail.
 * @returns e.g. `+12 earlier rows` or `+1 earlier row`.
 */
export function shellFoldMarker(hidden: number): string {
  return `+${String(hidden)} earlier row${hidden === 1 ? '' : 's'}`
}

/** Where folded rows are drawn, which decides the key their marker names. */
export type FoldOpener =
  /** The transcript block the walk marks, which one press of `Space` opens. */
  | 'marked'
  /** Any other block in the conversation; `Ctrl+O` opens every one of them. */
  | 'transcript'
  /** The docked inspector, whose remaining rows the reader draws. */
  | 'inspector'

/** The key the docked inspector's fold marker names, kept as a literal for the single-owner check. */
const INSPECTOR_FOLD_KEY = 'Ctrl+G reads it'

/**
 * The fold grammar for rows left out of a folded preview: transcript cards
 * show only the count (`+5 rows`, with keys living in legends and help), while
 * the docked inspector still names `Ctrl+G reads it`.
 * @param hidden - rows the fold left out.
 * @param opens - where the folded rows are drawn.
 * @returns the marker row, unstyled.
 */
export function foldMarker(hidden: number, opens: FoldOpener): string {
  if (opens === 'inspector') return `… ${String(hidden)} more row${hidden === 1 ? '' : 's'} · ${INSPECTOR_FOLD_KEY}`
  return `+${String(hidden)} row${hidden === 1 ? '' : 's'}`
}
