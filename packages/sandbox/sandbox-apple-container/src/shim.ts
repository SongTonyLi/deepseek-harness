/**
 * Host-side exec shim logic. The provider's confined argv runs this shim on
 * the host; the shim runs the caller's argv in the guest through
 * `container exec`, carrying the host spawn's working directory and filtered
 * environment. `container exec` never delivers a host signal to the command's
 * process group: 1.5.0 forwards none, and 1.6.1 forwards it only to the
 * `setsid` process it started, whose exit closes `container exec` while the
 * group keeps running. The shim therefore records the guest process-group id
 * and signals that group itself, keeping the record until every group signal
 * and post-signal exit probe has run. The guest wrapper writes a
 * process-group-id file and a start sentinel into a host directory mounted at
 * {@link GUEST_RUN_DIR} before the command starts, removing the pid file in an
 * `EXIT` trap while preserving the sentinel until the shim finishes. The shim
 * tells a runtime failure (exit {@link SHIM_FAILURE_EXIT} with a
 * {@link SHIM_FAILURE_PREFIX} line) from a command that ran and failed by
 * checking that sentinel on the host, without another `container exec`.
 * If `exec-shim` itself receives POSIX `SIGKILL`, in-process teardown cannot
 * run, so `ContainerPool.sweep()` reclaims orphaned env directories left by
 * dead shim PIDs.
 * @module @deepseek-ai/dsh-sandbox-apple-container/shim
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { constants } from 'node:os'
import { fileURLToPath } from 'node:url'

/** Exit status of a shim or container-runtime failure that happened before the command started. */
export const SHIM_FAILURE_EXIT = 125

/** Prefix of the single stderr line the shim writes for {@link SHIM_FAILURE_EXIT}. */
export const SHIM_FAILURE_PREFIX = 'dsh-container-exec: '

/** Guest path of each container's run directory, a writable bind mount of a host directory. */
export const GUEST_RUN_DIR = '/run/dsh'

/** Exit status returned by {@link probeArgs} while the guest process group is still alive. */
export const PROBE_ALIVE_EXIT = 75

/** Delay between host-side pidfile checks when a signal arrives before the command records its group id. */
const PID_POLL_INTERVAL_MS = 25

/** Maximum host-side pidfile checks before giving up on delivering an early signal. */
export const PID_WAIT_MAX_ATTEMPTS = 200

/** Delay between guest process-group liveness probes after forwarding a signal. */
const EXIT_PROBE_INTERVAL_MS = 50

/** Maximum guest process-group liveness probes before returning the forwarded signal status. */
export const EXIT_PROBE_MAX_ATTEMPTS = 20

/** The decoded shim invocation. */
export interface ShimArgs {
  /** The `container` CLI executable. */
  executable: string
  /** Name of the running container the argv executes in. */
  container: string
  /** Host directory mounted at {@link GUEST_RUN_DIR} in that container. */
  runDir: string
  /** Environment keys not forwarded to the guest; a trailing `*` matches a prefix. */
  denylist: readonly string[]
  /** The caller's exact argv. */
  argv: readonly string[]
}

/**
 * Encode a shim invocation as the argument list that follows the shim entry.
 * @param args - the invocation; denylist entries are environment names and never contain commas.
 * @returns `[executable, container, runDir, denylist, '--', ...argv]`.
 */
export function encodeShimArgs(args: ShimArgs): string[] {
  return [args.executable, args.container, args.runDir, args.denylist.join(','), '--', ...args.argv]
}

/**
 * Decode the argument list produced by {@link encodeShimArgs}.
 * @param args - the shim process arguments after the entry path.
 * @returns the decoded invocation.
 * @throws {Error} when the list is malformed or the argv is empty.
 */
export function parseShimArgs(args: readonly string[]): ShimArgs {
  const [executable, container, runDir, denylist, separator, ...argv] = args
  if (executable === undefined || container === undefined || runDir === undefined || denylist === undefined || separator !== '--' || argv.length === 0) {
    throw new Error('usage: exec-shim <executable> <container> <run-dir> <denylist> -- <argv...>')
  }
  return { executable, container, runDir, denylist: denylist === '' ? [] : denylist.split(','), argv }
}

/**
 * Whether the denylist withholds `key` from the guest.
 * @param key - an environment variable name.
 * @param denylist - name globs where `*` matches any run of characters; matching ignores case.
 * @returns true when `key` is withheld.
 */
export function isDenied(key: string, denylist: readonly string[]): boolean {
  return denylist.some(entry => new RegExp(`^${entry.split('*').map(part => part.replaceAll(/[.+?^${}()|[\]\\]/gu, String.raw`\$&`)).join('.*')}$`, 'iu').test(key))
}

/** A URL carrying `user:password@` credentials, such as an authenticated proxy. */
const URL_CREDENTIALS = /:\/\/[^/\s@]*:[^/\s@]*@/u

/**
 * The `--env-file` text for `env`: one `KEY=value` line per forwarded
 * variable. Denied keys and values embedding URL credentials are withheld;
 * names outside POSIX identifier syntax and values containing a line break are
 * omitted because the file format cannot carry them.
 * @param env - the shim's environment.
 * @param denylist - keys withheld from the guest.
 * @returns the file contents.
 */
export function envFileText(env: NodeJS.ProcessEnv, denylist: readonly string[]): string {
  let text = ''
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || isDenied(key, denylist) || URL_CREDENTIALS.test(value)) continue
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) || /[\r\n]/u.test(value)) continue
    text += `${key}=${value}\n`
  }
  return text
}

/** File name of one run's process-group-id file in the run directory. */
function pidFileName(token: string): string {
  return `${token}.pid`
}

/** File name of one run's start sentinel in the run directory. */
function startedFileName(token: string): string {
  return `${token}.started`
}

/** Quote a value as a single POSIX shell word. */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/** POSIX shell snippet that loads `pid` from `pidFile` only when it is a positive decimal integer. */
function readValidPid(pidFile: string): string {
  return `pidfile=${shellQuote(pidFile)}; [ -f "$pidfile" ] && pid=$(cat "$pidfile" 2>/dev/null) || exit 0; case "$pid" in ''|0*|*[!0-9]*) exit 0 ;; esac`
}

/**
 * The guest `sh -c` wrapper: atomically records its process-group id and
 * creates a start sentinel, removes the pid file in an `EXIT` trap while
 * preserving the command's exit status, and runs the argv. When either file
 * cannot be written, the argv never runs and the wrapper exits
 * {@link SHIM_FAILURE_EXIT}.
 * @param token - the run's unique token.
 * @returns the script text.
 */
export function wrapperScript(token: string): string {
  const pidFile = shellQuote(`${GUEST_RUN_DIR}/${pidFileName(token)}`)
  const startedFile = shellQuote(`${GUEST_RUN_DIR}/${startedFileName(token)}`)
  return `pidfile=${pidFile}; started=${startedFile}; echo $$ > "$pidfile.tmp" && mv -f "$pidfile.tmp" "$pidfile" && : > "$started" || { rm -f "$pidfile.tmp" "$pidfile" "$started"; exit ${SHIM_FAILURE_EXIT}; }; trap 'rc=$?; rm -f "$pidfile"; exit $rc' EXIT; "$@"`
}

/**
 * The `container exec` arguments that run the caller's argv in its own guest session.
 * @param args - the shim invocation.
 * @param run - the host working directory, environment file, TTY state, and run token.
 * @returns the arguments after the `container` executable.
 */
export function execArgs(args: ShimArgs, run: { cwd: string; envFile: string; tty: boolean; token: string }): string[] {
  return [
    'exec', '-i', ...run.tty ? ['-t'] : [], '-w', run.cwd, '--env-file', run.envFile, args.container,
    'setsid', '-w', 'sh', '-c', wrapperScript(run.token), 'sh', ...args.argv,
  ]
}

/**
 * The `container exec` arguments that deliver `signal` to the run's guest
 * process group when its pid file exists and holds a positive integer.
 * @param container - the container name.
 * @param token - the run's token.
 * @param signal - the host signal to deliver.
 * @returns the arguments after the `container` executable.
 */
export function killArgs(container: string, token: string, signal: NodeJS.Signals): string[] {
  const read = readValidPid(`${GUEST_RUN_DIR}/${pidFileName(token)}`)
  return ['exec', container, 'sh', '-c', `${read}; kill -${signal.slice(3)} -"$pid" 2>/dev/null; true`]
}

/**
 * The `container exec` arguments that exit {@link PROBE_ALIVE_EXIT} while the
 * run's guest process group still responds to `kill -0`, and `0` once the pid
 * file is absent, invalid, or the group is gone.
 * @param container - the container name.
 * @param token - the run's token.
 * @returns the arguments after the `container` executable.
 */
export function probeArgs(container: string, token: string): string[] {
  const read = readValidPid(`${GUEST_RUN_DIR}/${pidFileName(token)}`)
  return ['exec', container, 'sh', '-c', `${read}; kill -0 -"$pid" 2>/dev/null && exit ${PROBE_ALIVE_EXIT}; exit 0`]
}

/** The child-process events the shim consumes. */
export interface ShimChild {
  once(event: 'error', listener: (error: Error) => void): unknown
  once(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
}

/** Process facilities the shim runs against; the entry binds them to Node. */
export interface ShimDeps {
  /** Unique token naming this run's guest files. */
  token: string
  /** Host working directory, used as the guest working directory. */
  cwd: string
  /** Host environment, filtered into the guest environment. */
  env: NodeJS.ProcessEnv
  /** Whether stdin is a terminal. */
  tty: boolean
  /** Spawn `container exec` with inherited stdio. */
  spawn(executable: string, args: readonly string[]): ShimChild
  /** Run a control command to completion and return its exit status. */
  run(executable: string, args: readonly string[]): Promise<number>
  /** Remove a host file and return whether it existed. */
  consumeFile(path: string): boolean
  /** Whether a host file currently exists. */
  hasFile(path: string): boolean
  /** Wait for `ms` milliseconds, resolving early when `signal` aborts. */
  wait(ms: number, signal: AbortSignal): Promise<void>
  /** Write a private environment file and return its path. */
  writeEnvFile(text: string): string
  /** Remove the environment file. */
  removeEnvFile(path: string): void
  /** Subscribe to termination signals; returns the unsubscribe function. */
  onSignal(handler: (signal: NodeJS.Signals) => void): () => void
  /** Write diagnostic text to stderr. */
  stderr(text: string): void
}

/** The exit status a shell reports for a process killed by `signal`. */
function signalExit(signal: NodeJS.Signals): number {
  return 128 + constants.signals[signal]
}

/**
 * Run the caller's argv in the guest and return the shim's exit status: the
 * command's status, `128 + n` after a forwarded or terminating signal, or
 * {@link SHIM_FAILURE_EXIT} when the runtime failed before the command started.
 * @param args - the decoded invocation.
 * @param deps - process facilities.
 * @returns the exit status.
 */
export async function runShim(args: ShimArgs, deps: ShimDeps): Promise<number> {
  const envFile = deps.writeEnvFile(envFileText(deps.env, args.denylist))
  const pidPath = join(args.runDir, pidFileName(deps.token))
  const startedPath = join(args.runDir, startedFileName(deps.token))
  const childClosed = new AbortController()
  const probeAbort = new AbortController()
  let forwarded: NodeJS.Signals | undefined
  let delivered = false
  const kills: Promise<number>[] = []
  let drainedKills = 0

  async function deliverSignal(signal: NodeJS.Signals): Promise<number> {
    if (!deps.hasFile(pidPath)) {
      for (let attempt = 0; attempt < PID_WAIT_MAX_ATTEMPTS && !childClosed.signal.aborted; attempt += 1) {
        await deps.wait(PID_POLL_INTERVAL_MS, childClosed.signal)
        if (deps.hasFile(pidPath)) break
      }
      if (!deps.hasFile(pidPath)) return 0
    }
    delivered = true
    return deps.run(args.executable, killArgs(args.container, deps.token, signal))
  }

  async function drainKills(): Promise<void> {
    // Re-check length after each await because signals can arrive while waiting.
    while (drainedKills < kills.length) {
      await kills[drainedKills]
      drainedKills += 1
    }
  }

  async function waitForGroupExit(): Promise<void> {
    if (!delivered || !deps.hasFile(pidPath)) return
    for (let attempt = 0; attempt < EXIT_PROBE_MAX_ATTEMPTS; attempt += 1) {
      const status = await deps.run(args.executable, probeArgs(args.container, deps.token))
      if (status !== PROBE_ALIVE_EXIT) return
      if (attempt + 1 >= EXIT_PROBE_MAX_ATTEMPTS) return
      await deps.wait(EXIT_PROBE_INTERVAL_MS, probeAbort.signal)
      if (!deps.hasFile(pidPath)) return
    }
  }

  const unsubscribe = deps.onSignal((signal) => {
    forwarded ??= signal
    kills.push(deliverSignal(signal))
  })
  try {
    const child = deps.spawn(args.executable, execArgs(args, { cwd: deps.cwd, envFile, tty: deps.tty, token: deps.token }))
    const exit = await new Promise<number>((resolve, reject) => {
      child.once('error', (error) => {
        childClosed.abort()
        reject(error)
      })
      child.once('close', (code, signal) => {
        childClosed.abort()
        resolve(code ?? signalExit(signal as NodeJS.Signals))
      })
    })
    // Keep the guest pid file until every signal command and post-signal exit probe completes,
    // including signals that arrive while waiting.
    if (forwarded !== undefined) {
      await drainKills()
      await waitForGroupExit()
      await drainKills()
    }
    const pidCleared = deps.consumeFile(pidPath)
    const started = deps.consumeFile(startedPath) || pidCleared
    if (forwarded !== undefined) return signalExit(forwarded)
    if (exit === 0 || started) return exit
    deps.stderr(`${SHIM_FAILURE_PREFIX}the container runtime failed before the command started (container exec exited ${exit})\n`)
    return SHIM_FAILURE_EXIT
  } catch (error: unknown) {
    // The child's `error` event and a failed run-directory cleanup both carry an Error.
    deps.stderr(`${SHIM_FAILURE_PREFIX}${(error as Error).message}\n`)
    return SHIM_FAILURE_EXIT
  } finally {
    childClosed.abort()
    probeAbort.abort()
    unsubscribe()
    deps.removeEnvFile(envFile)
  }
}

/**
 * The exec-shim launch prefix for a provider module at `moduleUrl`: the built
 * sibling `exec-shim.js` under plain Node when present, otherwise the source
 * entry through tsx pinned to this checkout's TypeScript paths.
 * @param moduleUrl - the provider module's `import.meta.url`.
 * @returns `[node, ...loader, entry]`.
 */
export function shimInvocation(moduleUrl: string): string[] {
  const built = fileURLToPath(new URL('./exec-shim.js', moduleUrl))
  if (existsSync(built)) return [process.execPath, built]
  const source = fileURLToPath(new URL('./exec-shim.ts', moduleUrl))
  const tsconfig = fileURLToPath(new URL('../../../../tsconfig.base.json', moduleUrl))
  const registration = `import { register } from ${JSON.stringify(import.meta.resolve('tsx/esm/api'))}; register({ tsconfig: ${JSON.stringify(tsconfig)} });`
  return [process.execPath, '--import', `data:text/javascript,${encodeURIComponent(registration)}`, source]
}
