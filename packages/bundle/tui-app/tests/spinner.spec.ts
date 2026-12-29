/** Working-indicator frames, activity and tool-family mapping, wall-clock steps, phase stagger, and the activity-word shimmer. */

import { describe, expect, it } from 'vitest'
import { visibleWidth } from '@earendil-works/pi-tui'
import {
  ACTIVITY_SPINNERS,
  COMPACTING_ACTIVITY,
  SPINNER_CYCLE,
  THINKING_SPINNER,
  TOOL_SPINNERS,
  activityStatus,
  toolActivityLabel,
  shimmer,
  spinnerFrame,
  staggerPhase,
  toolFamily,
  type ActivityStatus,
  type SpinnerFrames,
  type ToolFamily,
} from '../src/spinner.ts'
import { createPalette } from '../src/style.ts'
import { TODO_GLYPH } from '../src/todos.ts'

/** Every animation the terminal draws: the activity statuses and the tool families. */
const ALL_SPINNERS: ReadonlyArray<readonly [string, SpinnerFrames]> = [
  ...Object.entries(ACTIVITY_SPINNERS),
  ...Object.entries(TOOL_SPINNERS),
]

/** Flower glyphs used by the tool-family animations. */
const FLOWERS = new Set(['✾', '✿', '❀', '❁', '⚘', '⁕', '❦', '❧', '❅', '❆', '⌘'])

/** Bloom glyphs: teardrop, pinwheel, and asterisk forms. */
const BLOOMS = new Set(['✢', '✽', '❋', '✤', '✲', '✱', '❃', '✣', '❊', '❉', '✥', '✼', '✻', '❈', '✺', '⎈', '⧆'])

/** Star glyphs used by the tool-family animations. */
const STARS = new Set(['✧', '✸', '✹', '✩', '✭', '✮', '❂', '⋆', '✵', '✶', '✷', '✦', '✪', '✫', '☆', '✬', '★', '✰', '∗', '⁎', '⚝', '⚹', '✯', '⭑', '⁑', '⭒'])

/** Worktree frames that are neither flowers, blooms, nor stars: Miscellaneous Technical symbols chosen for font coverage. */
const TECHNICAL = new Set(['⌠', '⌂'])

/**
 * The instants of one cycle at which two indicators of `frames` draw the same glyph.
 * @param frames - the animation both draw.
 * @param phase - the first indicator's phase.
 * @param other - the second indicator's phase.
 * @returns how many of the cycle's frame periods they coincide in.
 */
function sharedInstants(frames: SpinnerFrames, phase: number, other: number): number {
  let count = 0
  for (let step = 0; step < SPINNER_CYCLE; step += 1) {
    if (spinnerFrame(frames, step * 100, 100, phase) === spinnerFrame(frames, step * 100, 100, other)) count += 1
  }
  return count
}

describe('spinner frames', () => {
  it('gives every animation one cycle of one-column frames, each different from the next', () => {
    expect(SPINNER_CYCLE).toBe(8)
    for (const [, frames] of ALL_SPINNERS) {
      expect(frames).toHaveLength(SPINNER_CYCLE)
      for (const [index, frame] of frames.entries()) {
        expect(visibleWidth(frame)).toBe(1)
        expect(frame).not.toMatch(/\p{Emoji}/u)
        expect(frame).not.toBe(frames[(index + 1) % SPINNER_CYCLE])
      }
    }
  })

  it('draws braille on the activity line alone', () => {
    const braille = /^[⠀-⣿]$/u
    for (const frames of Object.values(ACTIVITY_SPINNERS)) {
      for (const frame of frames) expect(frame).toMatch(braille)
    }
    const cardAndBoard = [...Object.values(TOOL_SPINNERS).flat(), ...Object.values(TODO_GLYPH)]
    for (const glyph of cardAndBoard) expect(glyph).not.toMatch(braille)
  })

  it('gives every tool family eight different frames and no glyph another family draws', () => {
    const seen = new Set<string>()
    for (const [name, frames] of Object.entries(TOOL_SPINNERS)) {
      expect(new Set(frames).size, name).toBe(SPINNER_CYCLE)
      for (const frame of frames) {
        expect(seen.has(frame), `${name} ${frame}`).toBe(false)
        seen.add(frame)
      }
    }
  })

  it('mixes a flower, a bloom, and a star in every tool family', () => {
    for (const [name, frames] of Object.entries(TOOL_SPINNERS)) {
      const kinds = { flower: 0, bloom: 0, star: 0 }
      for (const frame of frames) {
        if (FLOWERS.has(frame)) kinds.flower += 1
        else if (BLOOMS.has(frame)) kinds.bloom += 1
        else if (STARS.has(frame)) kinds.star += 1
        else if (name === 'worktree' && TECHNICAL.has(frame)) continue
        else expect(frame, `${name} has a frame outside the flower, bloom, and star glyphs`).toBe('')
      }
      expect(kinds.flower, name).toBeGreaterThan(0)
      expect(kinds.bloom, name).toBeGreaterThan(0)
      expect(kinds.star, name).toBeGreaterThan(0)
    }
  })

  it('keeps every worktree frame one UTF-16 unit wide, and its technical frames in the Miscellaneous Technical block', () => {
    for (const frame of TOOL_SPINNERS.worktree) expect(frame.length, frame).toBe(1)
    for (const frame of TECHNICAL) {
      const code = frame.codePointAt(0) ?? 0
      expect(TOOL_SPINNERS.worktree, frame).toContain(frame)
      expect(code, frame).toBeGreaterThanOrEqual(0x2300)
      expect(code, frame).toBeLessThanOrEqual(0x23ff)
    }
  })

  it('steps one frame per period of wall clock and wraps after the last', () => {
    const frames = ACTIVITY_SPINNERS.thinking
    expect(spinnerFrame(frames, 0, 100)).toBe('⠙')
    expect(spinnerFrame(frames, 99, 100)).toBe('⠙')
    expect(spinnerFrame(frames, 100, 100)).toBe('⠸')
    expect(spinnerFrame(frames, 700, 100)).toBe('⠋')
    expect(spinnerFrame(frames, 800, 100)).toBe('⠙')
    expect(spinnerFrame(frames, 239, 120)).toBe('⠸')
    expect(spinnerFrame(frames, 240, 120)).toBe('⢰')
  })

  it('runs a phase that many frames ahead of the clock', () => {
    expect(spinnerFrame(TOOL_SPINNERS.shell, 0, 100, 3)).toBe(TOOL_SPINNERS.shell[3])
    expect(spinnerFrame(TOOL_SPINNERS.shell, 400, 100, 3)).toBe(TOOL_SPINNERS.shell[7])
    expect(spinnerFrame(TOOL_SPINNERS.shell, 500, 100, 3)).toBe(TOOL_SPINNERS.shell[0])
  })

  it('keeps the beat when the activity changes animation', () => {
    for (const step of [0, 3, 7]) {
      const now = step * 100 + 50
      for (const frames of Object.values(ACTIVITY_SPINNERS)) {
        expect(spinnerFrame(frames, now, 100)).toBe(frames[step])
      }
    }
  })
})

describe('spinner mapping', () => {
  it('names a tool call with plain working phrases', () => {
    expect(toolActivityLabel(undefined)).toBe('Working')
    expect(toolActivityLabel('')).toBe('Working')
    expect(toolActivityLabel('bash')).toBe('Running command')
    expect(toolActivityLabel('bash', { title: 'pnpm test', description: 'Run the API tests' })).toBe('Running the API tests')
    expect(toolActivityLabel('bash', { title: 'pnpm test' })).toBe('Running pnpm test')
    expect(toolActivityLabel('read', { title: 'Read src/api/client.ts' })).toBe('Reading src/api/client.ts')
    expect(toolActivityLabel('edit', { title: 'Edit src/api/client.ts' })).toBe('Editing src/api/client.ts')
    expect(toolActivityLabel('write', { title: 'Write src/api/client.ts' })).toBe('Writing src/api/client.ts')
    expect(toolActivityLabel('apply_patch', { title: 'Apply patch (2 files)' })).toBe('Editing 2 files')
    expect(toolActivityLabel('grep', { title: 'Grep get\\(' })).toBe('Searching get\\(')
    expect(toolActivityLabel('web_fetch', { title: 'https://example.com/a' })).toBe('Fetching https://example.com/a')
    expect(toolActivityLabel('web_search', { title: 'tokyo night' })).toBe('Searching tokyo night')
    expect(toolActivityLabel('skill', { title: 'Load skill brainstorming' })).toBe('Load skill brainstorming')
    expect(toolActivityLabel('subagent', { title: 'Audit pickers' })).toBe('Delegating Audit pickers')
    expect(toolActivityLabel('custom_tool')).toBe('Working on custom_tool')
  })

  it('still names a call whose presenter gave no headline, and prefers a delegation description', () => {
    expect(toolActivityLabel('str_replace_editor')).toBe('Editing')
    expect(toolActivityLabel('skill')).toBe('Loading a skill')
    expect(toolActivityLabel('subagent', { title: 'Explore', description: 'Audit pickers' })).toBe('Delegating Audit pickers')
  })

  it('shows a shell description as written unless it starts with Run', () => {
    const say = (description: string): string => toolActivityLabel('bash', { title: 'ls', description })
    expect(say('List files in current directory')).toBe('List files in current directory')
    expect(say('Show working tree status')).toBe('Show working tree status')
    expect(say('run the linter')).toBe('Running the linter')
  })

  it('reads the string editor command as its verb', () => {
    const say = (title: string): string => toolActivityLabel('str_replace_editor', { title })
    expect(say('view /a.ts')).toBe('Reading /a.ts')
    expect(say('create /a.ts')).toBe('Writing /a.ts')
    expect(say('str_replace /a.ts')).toBe('Editing /a.ts')
    expect(say('insert /a.ts')).toBe('Editing /a.ts')
  })

  it('keeps one bounded line of a long or multi-line subject', () => {
    const heredoc = `cat <<'EOF' > notes.txt\n${'line\n'.repeat(30)}EOF`
    expect(toolActivityLabel('bash', { title: heredoc })).toBe("Running cat <<'EOF' > notes.txt")
    const long = toolActivityLabel('bash', { title: 'x'.repeat(200) })
    expect(long).toBe(`Running ${'x'.repeat(59)}…`)
  })

  it('maps each activity label to its status, and any label of a running tool to calling', () => {
    const cases: ReadonlyArray<readonly [string, ActivityStatus]> = [
      ['thinking', 'thinking'],
      ['writing', 'writing'],
      ['retrying (1/5) in 4s · RATE_LIMIT: busy', 'retrying'],
      [COMPACTING_ACTIVITY, 'compacting'],
      ['', 'thinking'],
      ['compacting context', 'thinking'],
      ['Running the API tests', 'thinking'],
    ]
    for (const [label, status] of cases) {
      expect(activityStatus(label), label).toBe(status)
    }
    for (const label of ['Running the API tests', 'List files', 'writing']) {
      expect(activityStatus(label, true), label).toBe('calling')
    }
  })

  it('maps each tool to its family, and a tool with none to other', () => {
    const cases: ReadonlyArray<readonly [string, ToolFamily]> = [
      ['bash', 'shell'],
      ['pwsh', 'shell'],
      ['run_code', 'shell'],
      ['terminal_send', 'shell'],
      ['edit', 'edit'],
      ['write', 'edit'],
      ['str_replace_editor', 'edit'],
      ['read', 'search'],
      ['read_image', 'search'],
      ['glob', 'search'],
      ['grep', 'search'],
      ['lsp', 'search'],
      ['skill', 'search'],
      ['web_fetch', 'search'],
      ['web_search', 'search'],
      ['load_workspace_dependencies', 'search'],
      ['list_subagent_models', 'search'],
      ['session_search', 'search'],
      ['cordis_inspect', 'search'],
      ['cordis_inspect_list', 'search'],
      ['cordis_inspect_query', 'search'],
      ['cordis_inspect_self', 'search'],
      ['list_mcp_resources', 'search'],
      ['read_mcp_resource', 'search'],
      ['subagent', 'subagent'],
      ['subagent_fork', 'subagent'],
      ['send_message', 'subagent'],
      ['interrupt_agent', 'subagent'],
      ['list_agents', 'subagent'],
      ['spawn_teammate', 'subagent'],
      ['wait_agent', 'subagent'],
      ['team_task_create', 'subagent'],
      ['todo_write', 'todo'],
      ['create_goal', 'todo'],
      ['get_goal', 'todo'],
      ['update_goal', 'todo'],
      ['schedule_create', 'todo'],
      ['enter_worktree', 'worktree'],
      ['exit_worktree', 'worktree'],
      ['ask_user_question', 'other'],
      ['exit_plan_mode', 'other'],
      ['plugin_manager', 'other'],
      ['present', 'other'],
      ['job_output', 'other'],
    ]
    for (const [name, family] of cases) {
      expect(toolFamily(name), name).toBe(family)
    }
  })
})

describe('staggerPhase', () => {
  it('starts the first indicator on the clock', () => {
    expect(staggerPhase([])).toBe(0)
  })

  it('spreads indicators as far apart as the cycle allows', () => {
    expect(staggerPhase([0])).toBe(4)
    expect(staggerPhase([0, 4])).toBe(2)
    expect(staggerPhase([0, 4, 2])).toBe(6)
    expect(staggerPhase([3])).toBe(7)
  })

  it('gives each of the first eight indicators a phase of its own, where no two draw the same glyph', () => {
    const phases: number[] = []
    for (let count = 0; count < SPINNER_CYCLE; count += 1) phases.push(staggerPhase(phases))
    expect(new Set(phases).size).toBe(SPINNER_CYCLE)
    for (const [name, frames] of Object.entries(TOOL_SPINNERS)) {
      for (let phase = 0; phase < SPINNER_CYCLE; phase += 1) {
        for (let other = 0; other < SPINNER_CYCLE; other += 1) {
          expect(sharedInstants(frames, phase, other), `${name} ${String(phase)} beside ${String(other)}`).toBe(phase === other ? SPINNER_CYCLE : 0)
        }
      }
    }
  })

  it('takes the lowest phase the fewest indicators hold once every phase is held', () => {
    const full = Array.from({ length: SPINNER_CYCLE }, (_, index) => index)
    expect(staggerPhase(full)).toBe(0)
    expect(staggerPhase([...full, 0])).toBe(1)
    expect(staggerPhase([...full, 0, 1])).toBe(2)
    expect(staggerPhase([...full, 1])).toBe(0)
  })
})

describe('shimmer', () => {
  it('sweeps a bold character with plain neighbours across dim text, one character per period', () => {
    const on = createPalette(true)
    expect(shimmer(on, 'thinking', 0, 100)).toBe(`${on.bold('t')}h${on.dim('inking')}`)
    expect(shimmer(on, 'thinking', 300, 100)).toBe(`${on.dim('th')}i${on.bold('n')}k${on.dim('ing')}`)
    expect(shimmer(on, 'thinking', 360, 120)).toBe(shimmer(on, 'thinking', 300, 100))
    expect(visibleWidth(shimmer(on, 'thinking', 300, 100))).toBe(8)
  })

  it('rests past the end of the word before the next pass', () => {
    const on = createPalette(true)
    expect(shimmer(on, 'go', 400, 100)).toBe(on.dim('go'))
    expect(shimmer(on, 'go', 800, 100)).toBe(`${on.bold('g')}o`)
  })

  it('sweeps whole graphemes, so a combined character is never split', () => {
    const on = createPalette(true)
    expect(shimmer(on, 'éa', 0, 100)).toBe(`${on.bold('é')}a`)
  })

  it('returns the text unchanged on a disabled palette', () => {
    expect(shimmer(createPalette(false), 'calling bash', 200, 100)).toBe('calling bash')
  })
})

/**
 * The frames a terminal may draw from a colour emoji font: those with the
 * Unicode `Emoji` property.
 * @param frames - the frames of one animation.
 * @returns the frames that carry the property.
 */
function emojiCapable(frames: readonly string[]): string[] {
  return frames.filter(frame => /\p{Emoji}/u.test(frame))
}

describe('THINKING_SPINNER', () => {
  it('shares no glyph with any other animation, the braille frames, or the static reasoning glyph', () => {
    const taken = new Set<string>([...ALL_SPINNERS.flatMap(([_name, frames]) => frames), '✻'])
    for (const frame of THINKING_SPINNER) expect(taken.has(frame), frame).toBe(false)
    expect(new Set(THINKING_SPINNER).size).toBe(THINKING_SPINNER.length)
  })

  it('draws eight one-column frames, each different from the next', () => {
    expect(THINKING_SPINNER).toHaveLength(SPINNER_CYCLE)
    for (const [index, frame] of THINKING_SPINNER.entries()) {
      expect(visibleWidth(frame)).toBe(1)
      expect(frame).not.toBe(THINKING_SPINNER[(index + 1) % SPINNER_CYCLE])
    }
  })
})

describe('working animations', () => {
  it('draws no frame a terminal could take from a colour emoji font', () => {
    const animations: ReadonlyArray<readonly [string, SpinnerFrames]> = [
      ...ALL_SPINNERS,
      ['thinking header', THINKING_SPINNER],
    ]
    for (const [name, frames] of animations) expect(emojiCapable(frames), name).toEqual([])
    // The check rejects a frame with the property, such as a star some fonts draw in colour.
    expect(emojiCapable(['☙', '✴', '※'])).toEqual(['✴'])
  })
})
