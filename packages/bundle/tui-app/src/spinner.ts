/**
 * Working indicators: a braille status glyph and a shimmer on the activity
 * line above the prompt, flower, bloom, and star glyphs on running tool
 * cards, folded subagent rows, and the activity board's in-progress todo rows.
 *
 * Pure. Every animation has {@link SPINNER_CYCLE} frames, and a frame lookup
 * reads a wall-clock instant and a frame period the caller passes in, so
 * every surface drawn at the same moment steps at the same instant and the
 * application owns the one tick that redraws them. Only the activity line
 * draws braille, so its glyph never repeats a card's; indicators of one card
 * family spin at different phases ({@link staggerPhase}).
 * @module @deepseek-ai/dsh-tui-app/spinner
 */

import { stripTerminalSequences, truncateToWidth } from '@earendil-works/pi-tui'
import { cardHeadline, isSubagentTool } from './transcript.ts'
import type { ToolCallView } from '@deepseek-ai/dsh-tools'
import type { Palette } from './style.ts'

/**
 * One working animation: eight frames, each one column wide like the glyph
 * it replaces, and every two adjacent frames, the last and the first
 * included, different.
 */
export type SpinnerFrames = readonly [string, string, string, string, string, string, string, string]

/** Frames in every working animation; one cycle lasts this many frame periods. */
export const SPINNER_CYCLE: SpinnerFrames['length'] = 8

/**
 * The activity line's animation for each working status. Every glyph is
 * braille and no card or todo row draws braille. A presentation choice of
 * this terminal surface, not a deployment setting.
 */
export const ACTIVITY_SPINNERS = {
  /** Model reasoning, and any label with no status of its own: three dots circling the cell. */
  thinking: ['⠙', '⠸', '⢰', '⣠', '⣄', '⡆', '⠇', '⠋'],
  /** Visible reply text streaming in: lines filling the cell, then streaming up out of it. */
  writing: ['⠉', '⠛', '⠿', '⣿', '⣶', '⣤', '⣀', '⣉'],
  /** A tool call streamed or running, whichever tool it names: one dot orbiting the cell. */
  calling: ['⠁', '⠈', '⠐', '⠠', '⢀', '⡀', '⠄', '⠂'],
  /** A scheduled model-request retry: a bar sliding down the cell and back. */
  retrying: ['⠉', '⠛', '⠶', '⣤', '⣀', '⣤', '⠶', '⠛'],
  /** Condensing older history into a summary: a full cell settling and refilling. */
  compacting: ['⣿', '⣷', '⣶', '⣦', '⣤', '⣦', '⣶', '⣷'],
} as const satisfies Record<string, SpinnerFrames>

/** One status of the activity line, named by what the agent is doing. */
export type ActivityStatus = keyof typeof ACTIVITY_SPINNERS

/**
 * The animation a running tool card draws, by tool family; a folded subagent
 * row draws `subagent`, and the activity board's in-progress todo rows draw
 * `todo`. Each cycle mixes flowers, blooms, and stars; the `worktree` family
 * also draws two Miscellaneous Technical symbols, chosen for font coverage.
 * No frame is braille, no two families share a glyph, and the eight frames of
 * one family all differ, so two indicators of that family at different phases
 * never draw the same glyph at the same instant. A presentation choice of this
 * terminal surface, not a deployment setting.
 */
export const TOOL_SPINNERS = {
  /** Command execution: four-pointed stars, teardrop blooms, and florettes. */
  shell: ['✧', '✢', '✽', '✿', '❋', '✸', '❀', '✹'],
  /** File mutation: florettes between outlined stars and an open bloom. */
  edit: ['✩', '✤', '✾', '❁', '✭', '✮', '❂', '✲'],
  /** Reading and searching: flowers and an open bloom among stars. */
  search: ['⋆', '✱', '✵', '⚘', '❃', '✶', '⁕', '✷'],
  /** Delegation, a folded subagent row included: floral hearts, pinwheel blooms, and stars. */
  subagent: ['✦', '✣', '❊', '❦', '❉', '✪', '✫', '❧'],
  /** Planning and scheduling, and an in-progress todo row: a florette, teardrop blooms, and stars. */
  todo: ['☆', '✥', '✼', '❅', '✻', '✬', '★', '✰'],
  /** Worktree entry and exit: a four-lobed loop, a helm, a squared asterisk, small stars, and two technical symbols. */
  worktree: ['⌘', '⎈', '⭑', '⌠', '⌂', '⁑', '⧆', '⭒'],
  /** A tool with no family of its own: a sparkle and a florette among stars. */
  other: ['∗', '❈', '⁎', '❆', '⚝', '✺', '⚹', '✯'],
} as const satisfies Record<string, SpinnerFrames>

/**
 * Bloom frames for the live Thinking header, disjoint from every tool
 * family; completed reasoning keeps its static `✻`. No frame has the Unicode
 * `Emoji` property, so a terminal never draws one from a colour emoji font.
 */
export const THINKING_SPINNER: SpinnerFrames = ['☙', '⊛', '✠', '☼', '※', '⁜', '⁂', '⍟']

/** One tool family of {@link TOOL_SPINNERS}. */
export type ToolFamily = keyof typeof TOOL_SPINNERS

/** Blank steps between two shimmer passes, so the sweep pauses past the word's end. */
const SHIMMER_GAP = 6

/** Tool names that execute commands. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['bash', 'pwsh', 'run_code'])

/** Tool names that mutate files. */
const EDIT_TOOLS: ReadonlySet<string> = new Set(['edit', 'write', 'str_replace_editor'])

/** Tool names that read or search, beyond the `TOOL_PREFIXES` below. */
const SEARCH_TOOLS: ReadonlySet<string> = new Set([
  'read',
  'read_image',
  'glob',
  'grep',
  'lsp',
  'skill',
  'web_fetch',
  'web_search',
  'load_workspace_dependencies',
  'list_subagent_models',
  'cordis_inspect',
])

/** Tool names that delegate or steer a child agent, beyond `subagent` itself. */
const SUBAGENT_TOOLS: ReadonlySet<string> = new Set([
  'send_message',
  'interrupt_agent',
  'list_agents',
  'spawn_teammate',
  'wait_agent',
])

/** Tool names that plan or schedule work. */
const TODO_TOOLS: ReadonlySet<string> = new Set(['todo_write', 'create_goal', 'get_goal', 'update_goal'])

/** Tool names that move the Session into or out of a Git worktree. */
const WORKTREE_TOOLS: ReadonlySet<string> = new Set(['enter_worktree', 'exit_worktree'])

/**
 * Tool-name prefixes per family, checked after the exact sets above. An MCP
 * or custom tool that keeps its family's prefix inherits the animation.
 */
const TOOL_PREFIXES: ReadonlyArray<readonly [string, ToolFamily]> = [
  ['terminal_', 'shell'],
  ['session_', 'search'],
  ['cordis_inspect_', 'search'],
  ['list_mcp_', 'search'],
  ['read_mcp_', 'search'],
  ['team_task_', 'subagent'],
  ['schedule_', 'todo'],
]

/** The activity line's label while a compaction condenses history. */
export const COMPACTING_ACTIVITY = 'compacting'

/** Columns of a headline or description the activity line repeats. */
const ACTIVITY_SUBJECT_COLUMNS = 60

/** What the activity line calls each string editor command, which opens that tool's headline. */
const EDITOR_VERBS: ReadonlyMap<string, string> = new Map([
  ['view', 'Reading'],
  ['create', 'Writing'],
  ['str_replace', 'Editing'],
  ['insert', 'Editing'],
])

/**
 * @param text - a presenter headline or description.
 * @returns its first nonblank line, cut to {@link ACTIVITY_SUBJECT_COLUMNS}.
 */
function activitySubject(text: string): string {
  const line = text.trim().replace(/[\r\n][\s\S]*$/u, '')
  return stripTerminalSequences(truncateToWidth(line.trimEnd(), ACTIVITY_SUBJECT_COLUMNS, '…'))
}

/**
 * @param verb - what the call is doing.
 * @param subject - what it does that to; empty when the presenter named nothing.
 * @returns the verb, followed by the subject when there is one.
 */
function phrase(verb: string, subject: string): string {
  return subject === '' ? verb : `${verb} ${subject}`
}

/**
 * The activity line's plain working label for a tool call, using the
 * presenter's headline or description when available (for example
 * `Running the API tests` or `Reading src/api/client.ts`). A shell
 * description is shown as written, with a leading `Run` read as `Running`.
 * @param name - the tool name when one is known.
 * @param view - optional `presentCall` view for a richer label.
 * @returns one line naming the call, or `Working` before the name has arrived.
 */
export function toolActivityLabel(name: string | undefined, view?: Pick<ToolCallView, 'title'> & { description?: string }): string {
  if (!name) return 'Working'
  const title = activitySubject(view?.title === undefined ? '' : cardHeadline(name, view.title))
  const description = activitySubject(view?.description ?? '')
  if (name === 'read' || name === 'read_image') return phrase('Reading', title)
  if (name === 'write') return phrase('Writing', title)
  if (name === 'apply_patch') return phrase('Editing', title.replace(/^\((.*)\)$/u, '$1'))
  if (name === 'str_replace_editor') {
    const space = title.indexOf(' ')
    const verb = EDITOR_VERBS.get(title.slice(0, space))
    return verb === undefined ? phrase('Editing', title) : phrase(verb, title.slice(space + 1))
  }
  if (EDIT_TOOLS.has(name)) return phrase('Editing', title)
  if (name === 'web_fetch') return phrase('Fetching', title)
  // The skill headline is already a phrase of its own.
  if (name === 'skill') return title === '' ? 'Loading a skill' : title
  if (SEARCH_TOOLS.has(name)) return phrase('Searching', title)
  if (SHELL_TOOLS.has(name) || name.startsWith('terminal_')) {
    if (description !== '') return description.replace(/^run\s+/iu, 'Running ')
    return title === '' ? 'Running command' : `Running ${title}`
  }
  if (isSubagentTool(name) || SUBAGENT_TOOLS.has(name)) return phrase('Delegating', description === '' ? title : description)
  return `Working on ${name}`
}

/**
 * The status the activity line animates for its label.
 * @param activity - the label: `thinking`, `writing`, a tool call's phrase, a
 * scheduled retry starting with `retrying`, or {@link COMPACTING_ACTIVITY}.
 * @param calling - whether the label names a running tool call, whose phrase
 * can be any words.
 * @returns the label's status; `thinking` for any other label.
 */
export function activityStatus(activity: string, calling = false): ActivityStatus {
  if (calling) return 'calling'
  if (activity === 'writing') return 'writing'
  if (activity.startsWith('retrying')) return 'retrying'
  if (activity === COMPACTING_ACTIVITY) return 'compacting'
  return 'thinking'
}

/**
 * The family whose animation a running tool card draws for `name`.
 * @param name - the tool the model called.
 * @returns the tool's family, or `other` for a tool with no family.
 */
export function toolFamily(name: string): ToolFamily {
  if (SHELL_TOOLS.has(name)) return 'shell'
  if (EDIT_TOOLS.has(name)) return 'edit'
  if (SEARCH_TOOLS.has(name)) return 'search'
  if (isSubagentTool(name) || SUBAGENT_TOOLS.has(name)) return 'subagent'
  if (TODO_TOOLS.has(name)) return 'todo'
  if (WORKTREE_TOOLS.has(name)) return 'worktree'
  for (const [prefix, family] of TOOL_PREFIXES) {
    if (name.startsWith(prefix)) return family
  }
  return 'other'
}

/**
 * The frame an indicator draws at one instant. The frame index advances
 * once per `periodMs` of wall clock, so indicators drawn at the same instant
 * step together, and a change of animation keeps the beat.
 * @param frames - the animation drawn.
 * @param now - the current time in milliseconds.
 * @param periodMs - how long each frame lasts, in milliseconds; positive.
 * @param phase - how many frames the indicator runs ahead of the clock, from 0 to {@link SPINNER_CYCLE} - 1.
 * @returns the frame at that instant.
 */
export function spinnerFrame(frames: SpinnerFrames, now: number, periodMs: number, phase = 0): string {
  const index = (Math.floor(now / periodMs) + phase) % SPINNER_CYCLE
  /* v8 ignore next -- the modulo keeps the index inside the frame list */
  return frames[index] ?? frames[0]
}

/**
 * The phase a new indicator spins at beside the indicators of the same
 * animation already spinning. Every {@link TOOL_SPINNERS} animation uses
 * eight different frames, so two indicators of one family at different phases
 * never draw the same glyph. A phase no indicator holds is taken, the one
 * farthest from its nearest neighbour first and the lowest on a tie; once
 * every phase is held, the lowest phase held by the fewest indicators.
 * @param taken - the phases of the indicators of that animation spinning now, one per indicator.
 * @returns a phase from 0 to {@link SPINNER_CYCLE} - 1.
 */
export function staggerPhase(taken: readonly number[]): number {
  let best = 0
  let fewest = Number.POSITIVE_INFINITY
  let widest = -1
  for (let phase = 0; phase < SPINNER_CYCLE; phase += 1) {
    let holders = 0
    let gap: number = SPINNER_CYCLE
    for (const other of taken) {
      if (other === phase) holders += 1
      const distance = Math.abs(phase - other)
      gap = Math.min(gap, distance, SPINNER_CYCLE - distance)
    }
    if (holders < fewest || (holders === fewest && gap > widest)) {
      best = phase
      fewest = holders
      widest = gap
    }
  }
  return best
}

/**
 * Draw `text` dim with a bright highlight sweeping across it, one character
 * per `periodMs`: the character under the sweep is bold, its neighbours are
 * drawn at the plain foreground, and the sweep rests for {@link SHIMMER_GAP}
 * steps past the end before starting again.
 * @param palette - the palette the sweep is drawn with; a disabled palette returns `text` unchanged.
 * @param text - the plain text to draw.
 * @param now - the current time in milliseconds.
 * @param periodMs - how long the sweep rests on each character, in milliseconds; positive.
 * @returns the styled text, the same visible width as `text`.
 */
export function shimmer(palette: Palette, text: string, now: number, periodMs: number): string {
  const chars = Array.from(new Intl.Segmenter().segment(text), part => part.segment)
  const at = Math.floor(now / periodMs) % (chars.length + SHIMMER_GAP)
  const tone = (index: number): 'bright' | 'plain' | 'dim' => {
    const distance = Math.abs(index - at)
    return distance === 0 ? 'bright' : distance === 1 ? 'plain' : 'dim'
  }
  let out = ''
  let run = ''
  let current: ReturnType<typeof tone> | undefined
  const flush = (): void => {
    if (current === undefined || run === '') return
    out += current === 'bright' ? palette.bold(run) : current === 'plain' ? run : palette.dim(run)
    run = ''
  }
  for (const [index, char] of chars.entries()) {
    const next = tone(index)
    if (next !== current) {
      flush()
      current = next
    }
    run += char
  }
  flush()
  return out
}
