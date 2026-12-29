/**
 * @deepseek-ai/dsh-tui-app — the interactive terminal runner. The bundle patch
 * rides over dsh-base without Host, HTTP, or browser plugins; this runner
 * creates, resumes, and forks Agents through the core registry as the
 * terminal application's session host, and on quit flushes the bound Session
 * and requests exit.
 *
 * @module @deepseek-ai/dsh-tui-app
 */

import { randomUUID } from 'node:crypto'
import { FiberState, type Context, type Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type { AgentHandle, AgentOptions, AgentSetup, AgentStartOptions, CreateAgentOptions, ModelSelection } from '@deepseek-ai/dsh-agent'
import { BTW_SANDBOXED_TOOLS, BTW_TOOLS, btwSeed, restrictBtwAgent } from './btw.ts'
import { installSubagentNarration } from './subagent-narration.ts'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { launchedThroughSsh, launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { SessionLogOffset, type Session, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-session-data'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { agentPresetProjectionDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
// Empty type imports carry the loader Context merge for the settlement await
// and the cmdline Context merge for the appExit host value.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-cmdline'
import { TuiApp, type BoundSession, type SessionHost } from './app.ts'
import { CONTEXT_PREVIEW_LINES } from './blocks.ts'
import { FADE_STEPS, FADE_TICK_MS } from './fade.ts'
import { STREAM_PACE_FRAMES, TOOL_REVEAL_FRAMES } from './pace.ts'
import { FOCUS_PREVIEW_LINES } from './inspector.ts'
import { AUTO_PRESET_ID } from './permission.ts'
import { QUIT_NOTICE_MS, quitOutcome, runQuit, safeWork, type QuitWork } from './quit.ts'
import { READER_MIN_COLUMNS } from './reader.ts'
import { setSetting } from './catalog.ts'
import { createPalette } from './style.ts'
import { ThemeSelectionSchema, type ThemeSelection } from './theme.ts'
import { internals, type TuiHost } from './internals.ts'
import { TOAST_MS } from './toast.ts'
import { describeFailure } from './transcript.ts'
import { attachSessionToWorkspace } from './workspace.ts'

/** Stable Cordis plugin name. */
export const name = 'tui-app'

/** Core services required before the terminal can start. */
export const inject = ['agentDefaultModel', 'agents', 'sessionData', 'sessions']

/** Plugin config: the invocation resolved from this app's injected provider service, plus presentation tunables. */
export interface Config {
  /** A first prompt submitted as soon as the terminal is up. */
  prompt?: string
  /** A persisted session id to resume instead of starting a new session. */
  resume?: string
  /**
   * Body rows a folded tool card draws before `Space` on the focused card, or
   * `Ctrl+O`, expands it. A settled `read` or search card folds to its
   * headline whatever the value, and a shell card keeps the end of its output.
   */
  toolPreviewLines: number
  /**
   * Rows a system prompt or an injected context block draws in the transcript
   * before `Space` on the focused block, or `Ctrl+O`, expands it. One
   * injection can carry more rows than the conversation around it, so the
   * transcript shows this many and names the key that draws the rest. The
   * model-facing text is never cut from what the keyboard reads: the docked
   * inspector folds the focused section at `focusPreviewLines` and the walk
   * itself addresses every row. A taller budget reads more of each injection
   * at once and leaves less of the conversation on screen.
   */
  contextPreviewLines: number
  /**
   * Rows of the focused transcript section the docked inspector shows before
   * its fold marker names what is left. `Shift+Up` puts the keyboard on the
   * newest block and the inspector draws the section it holds, folded at this
   * budget whatever kind of section it is - a system prompt and an injected
   * context block included, so one injection cannot fill the screen above the
   * editor. The model-facing text itself is never cut: the rest of the
   * section is one key away. A taller budget reads more of a long reply or
   * tool result at once and leaves less of the conversation on screen.
   */
  focusPreviewLines: number
  /**
   * Columns the full-screen reader needs before it draws the held turn beside
   * the turn list. `Ctrl+G` reads the conversation full screen in two panels:
   * every turn listed on the left, the turn the list holds scrolling on the
   * right. Below this width one panel is drawn at a time — the list, or the
   * turn `Right` opens from it — so a narrow terminal keeps readable text
   * instead of two cramped columns. A lower value splits a narrower terminal.
   */
  readerMinColumns: number
  /**
   * Draw fenced code, `read` and diff file rows, and shell commands — a `!` /
   * `!!` draft, a `$ command` user-shell row, and a terminal tool card — in
   * syntax colours, from a theme picked by the terminal's own background. The
   * grammars load on the first block that asks for one, so a session with no
   * code in it loads none; a language with no grammar here, and a terminal that
   * reports neither 24-bit nor 256 colours, draw the block plain. Turn it off
   * to read every block in one colour.
   */
  codeHighlight: boolean
  /**
   * How long a transient key-feedback line - `press Esc again to stop turn
   * <n>`, `press Ctrl+C again to quit` - holds at full strength before it
   * fades out, in milliseconds. It is also the window in which a second `Esc`
   * stops the running turn and a second `Ctrl+C` quits: the arm lasts exactly
   * as long as any part of the line is on screen, so there is no invisible
   * window in which the key means something else. The line floats over the
   * conversation and is never written into it; facts worth keeping stay
   * transcript notices.
   */
  toastMs: number
  /**
   * How long quitting waits for the stop to finish, in milliseconds: the turn
   * is cancelled, the Agent goes idle, the session log is flushed, and the
   * binding is disposed, which stops the commands, background jobs, and
   * subagents it owns. When this budget runs out the terminal reports what may
   * still be running and exits with code 1; the launcher's own five-second
   * disposal and exit-time process kill follow. A second `Ctrl+C` while the
   * stop is pending ends the wait at once.
   */
  quitGraceMs: number
  /**
   * Period in milliseconds of the terminal's one repeating redraw: it
   * advances the running-turn counter in the status bar and the per-child
   * counters in the subagent panel, and re-reads the subagent listing a live
   * signal marked stale. The terminal arms the interval only while a turn is
   * running, a listed child is timing an open turn, or the listing is stale,
   * and disarms it as soon as none of those hold, so an idle session runs no
   * timer. A shorter period redraws more often; a longer one lets a counter
   * lag behind by up to one period.
   */
  liveRefreshMs: number
  /**
   * How long one streamed fade lasts, in `streamFadeStepMs` ticks: reply text
   * fades in from near the terminal background toward the terminal foreground,
   * while reasoning and tool cards appear at a lifted color and recede to the
   * colors they settle in, over `streamFadeSteps * streamFadeStepMs`. Each
   * reply word carries the moment it appeared, so a fast stream leaves a
   * longer trail of brightening words and never a darker one. Two is the
   * shortest step count that still shows a ramp; more steps spread the same
   * duration over a softer trailing edge. Text that has settled is never
   * dimmed again.
   */
  streamFadeSteps: number
  /**
   * How long one frame lasts, in milliseconds: the fade tick, the repaint
   * period while anything is still moving, and the period at which paced
   * stream text is drawn. The default of 16 draws about 60 frames per
   * second. Duration of each fade is `streamFadeSteps * streamFadeStepMs`,
   * and the app's own chrome motions - the keyboard landing on a region and
   * a step of a walk - run for their own step counts at this same tick. The
   * terminal arms this repaint only while something still differs from its
   * settled drawing and disarms it as soon as the last one settles, so an
   * idle session runs no timer. A shorter period draws a smoother fade at the
   * cost of more redraws.
   */
  streamFadeStepMs: number
  /**
   * How many `streamFadeStepMs` frames a backlog of streamed reply text or
   * tool arguments takes to reach the screen. Thinking stays on that queue
   * only while its block is open; a finished thinking block, or the first
   * reply or tool-call delta after it, is drawn at once. The live stream is
   * queued as it arrives and never waits on a redraw; each frame draws a
   * share of the queue proportional to its length, so a network burst
   * spreads over several frames instead of landing at once, and drawn text
   * trails the stream by at most about this many frames. `0` draws every
   * delta as it arrives, and so does `reducedMotion`.
   */
  streamPaceFrames: number
  /**
   * How many `streamFadeStepMs` frames one full-width row of a tool card
   * takes to flow out when the card appears or grows. The card draws its
   * columns left to right, row after row, at that constant pace whatever it
   * holds; a shorter row takes proportionally less time. Each column
   * brightens from the terminal background to its settled color over
   * `streamFadeSteps` frames. A call or result that lands while the card
   * flows is drawn behind the columns already on their way and never waits
   * for them. A card whose flowing row has scrolled above the part of the
   * screen the renderer can repaint draws its columns at once, and unfolding
   * a card draws its rows at once. `0` draws every card whole with no
   * animation, and so does `reducedMotion`.
   */
  toolRevealFrames: number
  /**
   * How long one frame of every working animation lasts, in milliseconds:
   * the activity line's status glyph and the shimmer across its word, the
   * glyph of each running tool card, each folded subagent row, and each
   * in-progress todo on the activity board. They all step together, on one
   * tick of this period that runs only while one of them is drawn. Every
   * animation has eight frames, so one cycle lasts `8 * spinnerMs`.
   */
  spinnerMs: number
  /**
   * Draw streamed assistant text, streamed reasoning, tool cards, and the
   * app's own chrome at the colors they settle in, for users who do not want
   * what is on screen to change after it is drawn: no brightness ramp on
   * arriving text, no lift where the keyboard lands or steps, and no repeating
   * repaint for any of them. A transient key-feedback line still holds for
   * `toastMs` and then disappears, because the window it names has to end.
   */
  reducedMotion: boolean
  /**
   * Make every key the screen names clickable. Keys are drawn as italic
   * chips whether or not this is on - `Ctrl+G`, `Esc`, `Shift+↑`, and the
   * rest, in legends, pickers, notices, and the reader - and with it on, a
   * click on a chip presses that key, exactly as typing it would. Turning it
   * on turns the terminal's mouse reports on, so the terminal sends the wheel
   * and plain click-drag to the application instead of scrolling its
   * scrollback or selecting text. The wheel opens and scrolls the full-screen
   * reader unless a modal prompt is open. Most terminals still scroll native
   * scrollback and select text with `Shift` held (`Option` in iTerm2). A click
   * on a card's fold row toggles that card alone, or opens it in the reader
   * once it has scrolled above the repaint window.
   */
  mouse: boolean
  /** Permit local default-browser handoff for authorization pages. */
  openBrowser: boolean
  /**
   * The color theme the terminal starts with: a {@link ThemeSelection} with a
   * preset and optional `#rrggbb` role overrides. `/theme` previews the presets
   * and saves the accepted selection through the settings service.
   */
  theme: Volatile<ThemeSelection>
  /**
   * Global tools a `/btw` side agent may call. Every other global tool is
   * hidden from it and refused if called. Name only tools that read: the side
   * agent shares the workspace with the working agent it was opened beside.
   * Names this composition does not register are skipped.
   */
  btwTools: string[]
  /**
   * Command tools a `/btw` side agent may call only when the composed command
   * executor confines commands to a sandbox. The side agent's session runs in
   * the `read-only` sandbox mode with the `never` approval policy, so writes
   * are refused and cannot be approved. Without a confining executor these
   * tools stay hidden.
   */
  btwSandboxedTools: string[]
}

export const Config = z.object({
  prompt: z.string(),
  resume: z.string(),
  toolPreviewLines: z.natural().min(1).default(8),
  contextPreviewLines: z.natural().min(1).default(CONTEXT_PREVIEW_LINES),
  focusPreviewLines: z.natural().min(1).default(FOCUS_PREVIEW_LINES),
  readerMinColumns: z.natural().min(40).default(READER_MIN_COLUMNS),
  codeHighlight: z.boolean().default(true),
  toastMs: z.natural().min(500).default(TOAST_MS),
  quitGraceMs: z.natural().min(1000).default(10_000),
  liveRefreshMs: z.natural().min(100).default(1000),
  streamFadeSteps: z.natural().min(2).default(FADE_STEPS),
  streamFadeStepMs: z.natural().min(16).default(FADE_TICK_MS),
  streamPaceFrames: z.natural().default(STREAM_PACE_FRAMES),
  toolRevealFrames: z.natural().default(TOOL_REVEAL_FRAMES),
  spinnerMs: z.natural().min(80).default(100),
  reducedMotion: z.boolean().default(false),
  mouse: z.boolean().default(false),
  openBrowser: z.boolean().default(true),
  theme: ThemeSelectionSchema.volatile(),
  btwTools: z.array(z.string()).default([...BTW_TOOLS]),
  btwSandboxedTools: z.array(z.string()).default([...BTW_SANDBOXED_TOOLS]),
})

/**
 * Events the terminal binds after the Agent has taken the write handle.
 * The live Session already includes interrupted-turn closers resume appended.
 * @param ctx - plugin context carrying the session query engine.
 * @param id - the session the Agent just resumed.
 * @returns the persisted events in log order, closers included.
 * @throws when no query engine is composed.
 */
async function observeBoundHistory(ctx: Context, id: SessionId): Promise<readonly SessionEvent[]> {
  const query = ctx.get('sessionQuery')
  if (query === undefined) throw new Error('tui-app: resuming a session needs a composed session query engine')
  using observation = await query.observeSession(id, { projectionMode: 'none' })
  return await observation.data.readEvents(SessionLogOffset(0), SessionLogOffset(observation.cursor + 1))
}

/** The injected core services, read together after settlement. */
interface CoreServices {
  agents: NonNullable<Context['agents']>
  defaultModel: NonNullable<Context['agentDefaultModel']>
  sessionData: NonNullable<Context['sessionData']>
  sessions: NonNullable<Context['sessions']>
}

/**
 * Read the injected services from the global store.
 * @param ctx - plugin context.
 * @returns the services, or undefined when the tree already lost one of them.
 */
function coreServices(ctx: Context): CoreServices | undefined {
  const agents = ctx.get('agents')
  const defaultModel = ctx.get('agentDefaultModel')
  const sessionData = ctx.get('sessionData')
  const sessions = ctx.get('sessions')
  if (agents === undefined || defaultModel === undefined || sessionData === undefined || sessions === undefined) {
    return undefined
  }
  return { agents, defaultModel, sessionData, sessions }
}

/** Read the captured prefix without the interrupted-turn closers synthesized for a cold observation. */
function readForkPrefix(source: SessionObservation): Promise<readonly SessionEvent[]> {
  return source.data.readEvents(SessionLogOffset(0), source.persistedEventCount ?? SessionLogOffset(source.cursor + 1))
}

/**
 * The fork prefix of a session: its stored events through a completed turn,
 * up to the next turn's start.
 * @param ctx - plugin context carrying the session query engine.
 * @param id - the session to fork.
 * @param turn - the completed turn to cut after; the last one when omitted.
 * @returns the inherited events and the source header's working directory.
 * @throws when no query engine is composed or the session has no such completed turn.
 */
async function forkSeed(
  ctx: Context,
  id: SessionId,
  turn: number | undefined,
): Promise<{ seed: SessionEvent[]; cwd: string | undefined }> {
  const query = ctx.get('sessionQuery')
  if (query === undefined) throw new Error('forking a session needs a composed session query engine')
  using source = await query.observeSession(id)
  const events = await readForkPrefix(source)
  const boundary = events.findLast(event => event.type === 'turn/end' && (turn === undefined || event.data.turn === turn))
  if (boundary === undefined) {
    throw new Error(turn === undefined
      ? `session ${id} has no completed turn to fork from`
      : `session ${id} has no completed turn ${String(turn)} to fork from`)
  }
  let cut = boundary.seq + 1
  while (cut < events.length && events[cut]?.type !== 'turn/start') cut += 1
  return {
    seed: events.slice(0, cut),
    cwd: source.header.cwd,
  }
}

/**
 * The AgentOptions that carry one selection as the Agent's initial route.
 * @param selection - the provider, model, and optional explicit effort.
 * @returns AgentOptions naming the same route.
 */
function agentOptionsFor(selection: ModelSelection): AgentOptions {
  return {
    provider: selection.provider,
    model: selection.model,
    ...selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort },
  }
}

/**
 * Read the latest preset selection carried by a fork or side-agent seed.
 * @param seed - inherited events in log order.
 * @param created - creation-time preset of the source Session, if recorded.
 * @returns the latest recorded preset, or undefined when the seed records none.
 */
function seedPreset(seed: readonly SessionEvent[], created?: string): string | undefined {
  let preset = created ?? null
  for (const event of seed) preset = agentPresetProjectionDefinition.apply(preset, event)
  return preset ?? undefined
}

/**
 * Apply `auto` to a newly created TUI Session when the Auto integration is
 * live and neither `DSH_PERMISSION_MODE` nor `permission.defaultPreset`
 * overrides the deployment default.
 * @param ctx - plugin context carrying optional launch environment and permission services.
 * @param session - fresh unpublished Session in its creation setup window.
 */
function applyTuiDefaultPermission(ctx: Context, session: Session): void {
  const permissionPresets = ctx.get('permissionPresets')
  if (permissionPresets === undefined) return
  if (launchEnvironmentOf(ctx).get('DSH_PERMISSION_MODE') !== undefined) return
  if (permissionPresets.configuredDefaultPreset !== undefined) return
  if (!permissionPresets.names.includes(AUTO_PRESET_ID)) return
  permissionPresets.set(session, AUTO_PRESET_ID)
}

/**
 * The terminal's session host over the core Agent registry. Every Agent gets
 * the model-switch notice installed, so `/model` writes the durable selection
 * through `agent.model` and the notice names the new route on the next
 * admitted request. Each operation supplies its initial route as AgentOptions:
 * create and fork use the requested or default selection, resume uses the
 * launch default and lets the session projection replay the route recorded in
 * the log, and aside uses the parent's current selection.
 * @param ctx - plugin context.
 * @param core - the injected services.
 * @param cwd - the workspace root recorded on new sessions.
 * @param btw - the tools a `/btw` side agent may call.
 * @returns the host.
 */
export function sessionHost(ctx: Context, core: CoreServices, cwd: string, btw: Pick<Config, 'btwTools' | 'btwSandboxedTools'>): SessionHost {
  const { agents, defaultModel, sessionData } = core
  const presets = ctx.get('agentPresets')
  // `/model` writes the durable selection through `agent.model`; the Agent
  // scope only needs the pre-step notice that names a changed route.
  const agentSetup: AgentSetup = async (agentCtx, agent) => {
    if (presets !== undefined) {
      const recorded = presets.presetForSession(agent.session)
      await presets.mount(agentCtx, recorded ?? undefined)
    }
    installModelSelection(agentCtx)
  }
  const freshSetup: AgentSetup = async (agentCtx, agent) => {
    await agentSetup(agentCtx, agent)
    applyTuiDefaultPermission(ctx, agent.session)
  }
  /** Start an Agent on a new Session; a non-empty prefix is stored with the parent it came from. */
  const start = async (
    meta: NonNullable<CreateAgentOptions['meta']>,
    inherited: { parent: SessionId; seed: readonly SessionEvent[]; inheritedEventCount: SessionLogOffset } | undefined,
    options: AgentStartOptions,
  ): Promise<AgentHandle> => {
    const sessionId = brandString<SessionId>(`session-${randomUUID()}`)
    if (inherited === undefined || inherited.seed.length === 0) return agents.create({ sessionId, meta, ...options })
    const { parent, seed, inheritedEventCount } = inherited
    const data = await sessionData.create(sessionId, { ...meta, isSeeded: true }, {
      seed,
      inheritedEventCount,
      parentSource: { sessionId: parent, endSeq: inheritedEventCount },
    })
    return agents.createFromData(data, options)
  }
  const bind = async (
    open: (setup: AgentSetup) => Promise<AgentHandle>,
    history: readonly SessionEvent[],
    sessionCwd: string,
    setup: AgentSetup = agentSetup,
  ): Promise<BoundSession> => {
    const handle = await open(setup)
    await handle.agent.whenIdle()
    try {
      await attachSessionToWorkspace(ctx, handle.agent.id, sessionCwd)
    } catch (error: unknown) {
      await handle.dispose()
      throw error
    }
    return { agent: handle.agent, history, dispose: () => handle.dispose() }
  }
  const create = (
    fork: { parent: SessionId; seed: SessionEvent[]; cwd: string | undefined } | undefined,
    initialSelection?: ModelSelection,
  ): Promise<BoundSession> => bind((setup) => {
    const model = initialSelection ?? defaultModel.currentSelection()
    const parent = fork === undefined ? undefined : agents.get(fork.parent)
    const agentPreset = fork === undefined ? presets?.defaultId : seedPreset(fork.seed, parent?.session.header.agentPreset)
    return start(
      {
        cwd: fork?.cwd ?? cwd,
        ...agentPreset === undefined ? {} : { agentPreset },
        ...fork === undefined ? {} : { parentSession: fork.parent },
      },
      fork === undefined
        ? undefined
        : { parent: fork.parent, seed: fork.seed, inheritedEventCount: SessionLogOffset(fork.seed.length) },
      { agentOptions: agentOptionsFor(model), setup },
    )
  }, fork?.seed ?? [], fork?.cwd ?? cwd, fork === undefined ? freshSetup : agentSetup)
  const resume = async (id: SessionId): Promise<BoundSession> => {
    const launch = defaultModel.currentSelection()
    const handle = await agents.resume({
      resumeSessionId: id,
      agentOptions: agentOptionsFor(launch),
      setup: agentSetup,
    })
    await handle.agent.whenIdle()
    if (handle.agent.session.header.cwd !== undefined) {
      try {
        await attachSessionToWorkspace(ctx, handle.agent.id, handle.agent.session.header.cwd)
      } catch (error: unknown) {
        await handle.dispose()
        throw error
      }
    }
    return {
      agent: handle.agent,
      history: await observeBoundHistory(ctx, id),
      dispose: () => handle.dispose(),
    }
  }
  return {
    create: selection => create(undefined, selection),
    resume,
    fork: async (id, turn) => {
      const source = await forkSeed(ctx, id, turn)
      return create({ ...source, parent: id })
    },
    aside: async (parent) => {
      const session = parent.agent.session
      const query = ctx.get('sessionQuery')
      if (query === undefined) throw new Error('btw needs a composed session query engine')
      let events: readonly SessionEvent[]
      {
        using observed = await query.observeSession(session.id, { projectionMode: 'none' })
        events = await readForkPrefix(observed)
      }
      const { seed, inheritedEventCount } = btwSeed(events)
      const model = parent.agent.model.current() ?? defaultModel.currentSelection()
      const agentPreset = presets?.composedPreset(parent.agent.ctx) ?? seedPreset(seed, session.header.agentPreset)
      // The side agent starts in the directory the working session works in now.
      /* v8 ignore next -- TUI sessions record cwd on create; process cwd is the fallback when a header omitted it */
      const workdir = ctx.get('workingDirectory')?.get(session) ?? session.header.cwd ?? cwd
      const aside = await bind(() => {
        // No parent Agent and no subagent catalog entry: the working Agent
        // neither owns nor lists the side agent, and the side agent is not
        // its continuable child, so it cannot message it.
        return start(
          {
            cwd: workdir,
            parentSession: session.id,
            origin: 'subagent',
            ...agentPreset === undefined ? {} : { agentPreset },
          },
          { parent: session.id, seed, inheritedEventCount },
          {
            agentOptions: agentOptionsFor(model),
            setup: (agentCtx, agent) => {
              if (presets !== undefined) presets.composeFrom(agentCtx, parent.agent.ctx)
              installModelSelection(agentCtx)
              restrictBtwAgent(agentCtx, agent, btw)
            },
          },
        )
      }, [], workdir)
      // The seed's inbox splices carry the parent's queued prompts and context,
      // which the parent's own Agent claims. Left pending here, the side agent's
      // first turn would claim them ahead of the user's question.
      aside.agent.inbox.clear()
      return aside
    },
    observe: async (id) => {
      const resident = agents.get(id)
      if (resident !== undefined) {
        // A resident subagent is owned by the run that started it; the view
        // reads it live and releases nothing.
        return {
          agent: resident,
          history: await observeBoundHistory(ctx, id),
          dispose: () => Promise.resolve(),
        }
      }
      return resume(id)
    },
  }
}

/** Report an unexpected runner failure and request a failing exit. */
function fail(host: TuiHost, error: unknown): void {
  host.stderr.write(`dsh: ${describeFailure(error)}\n`)
  host.exit(1)
}

/** Dispose a session opened during startup without masking fiber unload behind a failing exit. */
async function disposeStartupHandle(ctx: Context, handle: BoundSession): Promise<void> {
  try {
    await handle.dispose()
  } catch (error: unknown) {
    ctx.logger.warn(`tui-app: disposing startup session failed: ${describeFailure(error)}`)
  }
}

/**
 * Create or resume the first Agent, start the terminal application over the
 * session host, and request process exit when the user quits.
 * @param ctx - plugin context carrying the Agent, default model, Session, and launcher services.
 * @param config - the validated invocation and tunables.
 * @param host - process-facing effects.
 * @returns cleanup that removes the `SIGHUP` handler and stops the application to quiescence, or a no-op when startup aborts on unload.
 */
async function run(ctx: Context, config: Config, host: TuiHost): Promise<() => Promise<void>> {
  // Loader siblings mount concurrently. Await the complete application before
  // creating an Agent so its scoped tools and adapters are not half-composed.
  await ctx.get('loader')?.await()
  const core = coreServices(ctx)
  // Early process shutdown can dispose the tree while settlement is pending.
  // Before the first Agent opens, a child plugin fiber may still be LOADING.
  const startupLive = ctx.fiber.uid !== null
    && (ctx.fiber.state === FiberState.ACTIVE || ctx.fiber.state === FiberState.LOADING)
  if (!startupLive || core === undefined) return () => Promise.resolve()
  const cwd = process.cwd()
  const sessions = sessionHost(ctx, core, cwd, config)
  const initial = config.resume === undefined
    ? await sessions.create()
    : await sessions.resume(brandString<SessionId>(config.resume))
  if (ctx.fiber.state !== FiberState.ACTIVE || coreServices(ctx) === undefined) {
    await disposeStartupHandle(ctx, initial)
    return () => Promise.resolve()
  }
  const openUrl = config.openBrowser
    && host.canOpenUrl()
    && !launchedThroughSsh(launchEnvironmentOf(ctx))
    ? (url: string): Promise<void> => host.openUrl(url)
    : undefined

  let started: TuiApp | undefined
  let removeSighup: (() => void) | undefined
  try {
    const app = new TuiApp({
      ctx,
      host: sessions,
      initial,
      terminal: host.createTerminal(),
      palette: createPalette(host.color, config.mouse, host.depth, config.theme.get()),
      saveTheme: async (selection) => {
        await setSetting(ctx, ctx.fiber.entry?.options.id ?? name, 'theme', JSON.stringify(selection))
      },
      toolPreviewLines: config.toolPreviewLines,
      contextPreviewLines: config.contextPreviewLines,
      focusPreviewLines: config.focusPreviewLines,
      readerMinColumns: config.readerMinColumns,
      codeHighlight: config.codeHighlight,
      toastMs: config.toastMs,
      liveRefreshMs: config.liveRefreshMs,
      fadeSteps: config.streamFadeSteps,
      fadeStepMs: config.streamFadeStepMs,
      streamPaceFrames: config.streamPaceFrames,
      toolRevealFrames: config.toolRevealFrames,
      spinnerMs: config.spinnerMs,
      reducedMotion: config.reducedMotion,
      env: process.env,
      now: () => Date.now(),
      tick: (callback, delayMs) => {
        const dispose = ctx.effect(() => {
          const timer = setInterval(() => {
            if (ctx.fiber.state !== FiberState.ACTIVE) return
            callback()
          }, delayMs)
          // A redraw timer must not hold the process open once the user quits.
          timer.unref()
          return () => { clearInterval(timer) }
        }, 'tui-app: repeating redraw')
        return () => void dispose()
      },
      cwd,
      ...openUrl === undefined ? {} : { openUrl },
      releaseInput: () => { host.releaseInput() },
      onQuit: (bound, request) => {
        void (async () => {
          const { agent } = bound
          // Registered as an effect so the listener cannot outlive the plugin. It resolves the force
          // signal with the census taken right here: the launcher's own SIGINT handler runs on the
          // same signal and begins disposing the composition, after which nothing can be counted.
          const interrupts: PromiseWithResolvers<QuitWork> = Promise.withResolvers()
          const stopListening = ctx.fiber.state === FiberState.ACTIVE
            ? ctx.effect(
              () => host.onSignal('SIGINT', () => { interrupts.resolve(safeWork(() => app.liveWork())) }),
              'tui-app: quit interrupt',
            )
            : undefined
          let outcome: ReturnType<typeof quitOutcome>
          try {
            const report = await runQuit({
              bound: {
                agent,
                dispose: async () => {
                  const errors = [...await app.disposeViews()]
                  try {
                    await app.disposeSession(bound)
                  } catch (error: unknown) {
                    errors.push(error)
                  }
                  if (errors.length === 1) throw errors[0]
                  if (errors.length > 1) throw new Error(errors.map(describeFailure).join('; '))
                },
              },
              work: () => app.liveWork(),
              // The result only says whether a durability listener took part; the hint is printed either way.
              flush: async () => { await core.sessions.flush(agent.session) },
              say: (line) => { host.stderr.write(`${line}\n`) },
              graceMs: config.quitGraceMs,
              noticeMs: QUIT_NOTICE_MS,
              forced: interrupts.promise,
            }, request.work)
            outcome = quitOutcome(report, { sessionId: agent.session.id, graceMs: config.quitGraceMs, cause: request.cause })
          } finally {
            void stopListening?.()
          }
          for (const line of outcome.lines) host.stderr.write(`${line}\n`)
          host.exit(outcome.code)
        })().catch((error: unknown) => { fail(host, error) })
      },
    })
    started = app
    app.start(config.prompt)
    // Re-read fiber state after `app.start()` because startup callbacks can unload the fiber synchronously.
    const fiberStateAfterStart = (): FiberState => ctx.fiber.state
    if (fiberStateAfterStart() === FiberState.ACTIVE) {
      // The terminal closing is a quit the user did not type: same sequence, no terminal to draw on.
      removeSighup = host.onSignal('SIGHUP', () => {
        host.swallowStreamErrors()
        try {
          app.hangup()
        } catch (error) {
          fail(host, error)
        }
      })
    }
    return async () => {
      removeSighup?.()
      await app.dispose()
    }
  } catch (error: unknown) {
    removeSighup?.()
    if (started !== undefined) await started.dispose()
    else await disposeStartupHandle(ctx, initial)
    throw error
  }
}

/**
 * Mount the terminal runner.
 * @param ctx - plugin context carrying core services and the launcher-provided exit request.
 * @param config - validated invocation config.
 */
export function apply(ctx: Context, config: Config): void {
  // Read through the global service store, not the property proxy: appExit is
  // an optional host value, never an injected dependency.
  const exit = ctx.get('appExit')
  if (exit === undefined) {
    throw new Error('tui-app: the launcher must provide ctx.appExit before the tree mounts')
  }
  const host: TuiHost = {
    createTerminal: internals.createTerminal,
    releaseInput: internals.releaseInput,
    stderr: internals.stderr,
    color: internals.color,
    depth: internals.depth,
    canOpenUrl: internals.canOpenUrl,
    openUrl: internals.openUrl,
    onSignal: internals.onSignal,
    swallowStreamErrors: internals.swallowStreamErrors,
    exit,
  }
  installSubagentNarration(ctx)
  ctx.effect(() => run(ctx, config, host).catch((error: unknown) => {
    if (ctx.fiber.state === FiberState.ACTIVE || ctx.fiber.state === FiberState.LOADING) fail(host, error)
    else ctx.logger.warn(`tui-app: startup failed during unload: ${describeFailure(error)}`)
    return () => Promise.resolve()
  }), 'tui-app: runtime')
}
