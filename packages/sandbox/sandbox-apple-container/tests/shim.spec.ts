/** Exec-shim logic: argument codec, environment file, guest wrapper, and the run/sentinel/signal paths. */

import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  EXIT_PROBE_MAX_ATTEMPTS,
  GUEST_RUN_DIR,
  PID_WAIT_MAX_ATTEMPTS,
  PROBE_ALIVE_EXIT,
  SHIM_FAILURE_EXIT,
  SHIM_FAILURE_PREFIX,
  encodeShimArgs,
  envFileText,
  execArgs,
  isDenied,
  killArgs,
  parseShimArgs,
  probeArgs,
  runShim,
  wrapperScript,
} from '../src/shim.ts'
import type { ShimArgs, ShimDeps } from '../src/shim.ts'

const ARGS: ShimArgs = { executable: '/bin/container', container: 'dsh-1', runDir: '/host/run/dsh-1', denylist: ['PATH', 'XPC_*'], argv: ['bash', '-c', 'true'] }

describe('shim arguments', () => {
  it('round-trips through the argv codec', () => {
    const encoded = encodeShimArgs(ARGS)
    expect(encoded).toEqual(['/bin/container', 'dsh-1', '/host/run/dsh-1', 'PATH,XPC_*', '--', 'bash', '-c', 'true'])
    expect(parseShimArgs(encoded)).toEqual(ARGS)
    expect(parseShimArgs(encodeShimArgs({ ...ARGS, denylist: [] })).denylist).toEqual([])
  })

  it('rejects a malformed invocation', () => {
    expect(() => parseShimArgs(['/bin/container', 'dsh-1', '/run', ''])).toThrow('usage: exec-shim')
    expect(() => parseShimArgs(['/bin/container', 'dsh-1', '/run', '', 'x', 'true'])).toThrow('usage: exec-shim')
    expect(() => parseShimArgs(['/bin/container', 'dsh-1', '/run', '', '--'])).toThrow('usage: exec-shim')
    expect(() => parseShimArgs(['/bin/container', 'dsh-1', '', '--', 'true'])).toThrow('usage: exec-shim')
  })
})

describe('environment forwarding', () => {
  it('matches whole names with star wildcards anywhere, ignoring case', () => {
    expect(isDenied('PATH', ARGS.denylist)).toBe(true)
    expect(isDenied('XPC_SERVICE_NAME', ARGS.denylist)).toBe(true)
    expect(isDenied('PATHS', ARGS.denylist)).toBe(false)
    expect(isDenied('DEEPSEEK_API_KEY', ['*KEY*'])).toBe(true)
    expect(isDenied('github_token', ['*TOKEN*'])).toBe(true)
    expect(isDenied('A.B', ['A.B'])).toBe(true)
    expect(isDenied('AXB', ['A.B'])).toBe(false)
  })

  it('writes allowed single-line variables only', () => {
    const text = envFileText({
      PATH: '/usr/bin',
      XPC_FLAGS: '0',
      FOO: 'bar baz',
      MULTI: 'a\nb',
      'NOT-A-NAME': 'x',
      EMPTY: '',
      HTTPS_PROXY: 'http://user:hunter2@proxy:8080',
      NO_AUTH_PROXY: 'http://proxy:8080',
      UNSET: undefined,
    }, ARGS.denylist)
    expect(text).toBe('FOO=bar baz\nEMPTY=\nNO_AUTH_PROXY=http://proxy:8080\n')
  })
})

describe('guest commands', () => {
  it('runs the argv under setsid with a token wrapper that clears the pid file on exit', () => {
    expect(wrapperScript('t1')).toBe(
      'pidfile=\'/run/dsh/t1.pid\'; started=\'/run/dsh/t1.started\'; echo $$ > "$pidfile.tmp" && mv -f "$pidfile.tmp" "$pidfile" && : > "$started" || { rm -f "$pidfile.tmp" "$pidfile" "$started"; exit 125; }; trap \'rc=$?; rm -f "$pidfile"; exit $rc\' EXIT; "$@"',
    )
    expect(execArgs(ARGS, { cwd: '/ws', envFile: '/tmp/env', tty: false, token: 't1' })).toEqual([
      'exec', '-i', '-w', '/ws', '--env-file', '/tmp/env', 'dsh-1', 'setsid', '-w', 'sh', '-c', wrapperScript('t1'), 'sh', 'bash', '-c', 'true',
    ])
    expect(execArgs(ARGS, { cwd: '/ws', envFile: '/tmp/env', tty: true, token: 't1' }).slice(0, 3)).toEqual(['exec', '-i', '-t'])
  })

  it('signals the guest process group only when the pid file holds a positive integer', () => {
    expect(killArgs('dsh-1', 't1', 'SIGTERM')).toEqual([
      'exec', 'dsh-1', 'sh', '-c',
      'pidfile=\'/run/dsh/t1.pid\'; [ -f "$pidfile" ] && pid=$(cat "$pidfile" 2>/dev/null) || exit 0; case "$pid" in \'\'|0*|*[!0-9]*) exit 0 ;; esac; kill -TERM -"$pid" 2>/dev/null; true',
    ])
  })

  it('probes whether the guest process group is still alive', () => {
    expect(probeArgs('dsh-1', 't1')).toEqual([
      'exec', 'dsh-1', 'sh', '-c',
      `pidfile='/run/dsh/t1.pid'; [ -f "$pidfile" ] && pid=$(cat "$pidfile" 2>/dev/null) || exit 0; case "$pid" in ''|0*|*[!0-9]*) exit 0 ;; esac; kill -0 -"$pid" 2>/dev/null && exit ${PROBE_ALIVE_EXIT}; exit 0`,
    ])
  })

  // POSIX sh and process-group signalling are unavailable on Windows.
  it.skipIf(process.platform === 'win32')('removes the pid file while preserving the start sentinel and exit status', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-shim-wrapper-'))
    try {
      const script = wrapperScript('t1').replaceAll(GUEST_RUN_DIR, dir)
      const ok = spawnSync('sh', ['-c', script, 'sh', 'sh', '-c', `test -s '${dir}/t1.pid' && test -f '${dir}/t1.started'`], { encoding: 'utf8' })
      expect(ok.status).toBe(0)
      expect(existsSync(join(dir, 't1.pid'))).toBe(false)
      expect(existsSync(join(dir, 't1.started'))).toBe(true)

      const failedScript = wrapperScript('t2').replaceAll(GUEST_RUN_DIR, dir)
      const failed = spawnSync('sh', ['-c', failedScript, 'sh', 'sh', '-c', 'exit 3'], { encoding: 'utf8' })
      expect(failed.status).toBe(3)
      expect(existsSync(join(dir, 't2.pid'))).toBe(false)
      expect(existsSync(join(dir, 't2.started'))).toBe(true)

      const missingDir = join(dir, 'missing')
      const refusedScript = wrapperScript('t3').replaceAll(GUEST_RUN_DIR, missingDir)
      const marker = join(dir, 'ran')
      const refused = spawnSync('sh', ['-c', refusedScript, 'sh', 'sh', '-c', `echo ran > '${marker}'`], { encoding: 'utf8' })
      expect(refused.status).toBe(SHIM_FAILURE_EXIT)
      expect(existsSync(marker)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // POSIX sh and process-group signalling are unavailable on Windows.
  it.skipIf(process.platform === 'win32')('skips kill for missing, empty, zero, or non-numeric pid files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-shim-kill-'))
    try {
      const log = join(dir, 'kills.log')
      const script = (killArgs('dsh-1', 't1', 'SIGTERM').at(-1) as string).replaceAll(GUEST_RUN_DIR, dir)
      const runKill = (): string => {
        rmSync(log, { force: true })
        const res = spawnSync('sh', ['-c', 'log="$1"; shift; kill() { printf \'%s\\n\' "$*" >> "$log"; }; eval "$1"', 'sh', log, script], { encoding: 'utf8' })
        expect(res.status).toBe(0)
        return existsSync(log) ? readFileSync(log, 'utf8') : ''
      }

      // Missing pidfile
      expect(runKill()).toBe('')
      for (const content of ['', '\n', '   ', '0', '0\n', '00', '0123', 'abc', '42abc', '-42', '42\n99']) {
        writeFileSync(join(dir, 't1.pid'), content)
        expect(runKill()).toBe('')
      }
      writeFileSync(join(dir, 't1.pid'), '42\n')
      expect(runKill()).toBe('-TERM -42\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // POSIX sh and process-group signalling are unavailable on Windows.
  it.skipIf(process.platform === 'win32')('reports live and exited process groups accurately from probeArgs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-shim-probe-'))
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
    const exited = new Promise<void>((resolve) => { child.once('close', () => { resolve() }) })
    try {
      const script = (probeArgs('dsh-1', 't1').at(-1) as string).replaceAll(GUEST_RUN_DIR, dir)
      expect(spawnSync('sh', ['-c', script]).status).toBe(0)
      writeFileSync(join(dir, 't1.pid'), `${child.pid as number}\n`)
      expect(spawnSync('sh', ['-c', script]).status).toBe(PROBE_ALIVE_EXIT)
      process.kill(-(child.pid as number), 'SIGKILL')
      await exited
      expect(spawnSync('sh', ['-c', script]).status).toBe(0)
    } finally {
      if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
        try { process.kill(-child.pid, 'SIGKILL') } catch (error: unknown) {
          // ESRCH means the child process group already exited.
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
        }
        await exited
      }
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

interface Harness {
  deps: ShimDeps
  child: EventEmitter
  spawned: (readonly string[])[]
  controls: (readonly string[])[]
  removed: string[]
  consumed: string[]
  waits: { ms: number; signal: AbortSignal }[]
  stderr: string[]
  signal(name: NodeJS.Signals): void
  listening(): boolean
}

function harness(started: boolean | Error = true, pidExists: boolean = started === true): Harness {
  const child = new EventEmitter()
  const spawned: (readonly string[])[] = []
  const controls: (readonly string[])[] = []
  const removed: string[] = []
  const consumed: string[] = []
  const waits: { ms: number; signal: AbortSignal }[] = []
  const stderr: string[] = []
  let handler: ((signal: NodeJS.Signals) => void) | undefined
  const deps: ShimDeps = {
    token: 't1',
    cwd: '/ws',
    env: { FOO: 'bar', PATH: '/usr/bin' },
    tty: false,
    spawn: (executable, args) => {
      spawned.push([executable, ...args])
      return child
    },
    run: (executable, args) => {
      controls.push([executable, ...args])
      return Promise.resolve(0)
    },
    consumeFile: (path) => {
      consumed.push(path)
      if (started instanceof Error) throw started
      return path.endsWith('.pid') ? pidExists : started
    },
    hasFile: path => path.endsWith('.pid') && pidExists,
    wait: (ms, signal) => {
      waits.push({ ms, signal })
      return Promise.resolve()
    },
    writeEnvFile: (text) => {
      expect(text).toBe('FOO=bar\n')
      return '/tmp/env'
    },
    removeEnvFile: (path) => { removed.push(path) },
    onSignal: (listener) => {
      handler = listener
      return () => { handler = undefined }
    },
    stderr: (text) => { stderr.push(text) },
  }
  return {
    deps, child, spawned, controls, removed, consumed, waits, stderr,
    signal: (name) => { handler?.(name) },
    listening: () => handler !== undefined,
  }
}

/** Let `runShim` reach its first await so the child listeners are attached. */
async function settled(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve))
}

describe('runShim', () => {
  it('returns zero and consumes the start sentinel on the host', async () => {
    const h = harness()
    const run = runShim(ARGS, h.deps)
    await settled()
    h.child.emit('close', 0, null)
    await expect(run).resolves.toBe(0)
    expect(h.spawned).toEqual([['/bin/container', ...execArgs(ARGS, { cwd: '/ws', envFile: '/tmp/env', tty: false, token: 't1' })]])
    expect(h.controls).toEqual([])
    expect(h.consumed).toEqual(['/host/run/dsh-1/t1.pid', '/host/run/dsh-1/t1.started'])
    expect(h.removed).toEqual(['/tmp/env'])
    expect(h.listening()).toBe(false)
  })

  it('returns the command exit status once the start sentinel proves it ran, even after the pid file was cleared', async () => {
    const h = harness(true, false)
    const run = runShim(ARGS, h.deps)
    await settled()
    h.child.emit('close', 3, null)
    await expect(run).resolves.toBe(3)
    expect(h.controls).toEqual([])
    expect(h.stderr).toEqual([])
    expect(h.consumed).toEqual(['/host/run/dsh-1/t1.pid', '/host/run/dsh-1/t1.started'])
  })

  it('reports a runtime failure when the command never started', async () => {
    const h = harness(false)
    const run = runShim(ARGS, h.deps)
    await settled()
    h.child.emit('close', 1, null)
    await expect(run).resolves.toBe(SHIM_FAILURE_EXIT)
    expect(h.stderr).toEqual([`${SHIM_FAILURE_PREFIX}the container runtime failed before the command started (container exec exited 1)\n`])
  })

  it('reports a sentinel cleanup failure as a runtime failure', async () => {
    const h = harness(new Error('EACCES: permission denied, unlink'))
    const run = runShim(ARGS, h.deps)
    await settled()
    h.child.emit('close', 3, null)
    await expect(run).resolves.toBe(SHIM_FAILURE_EXIT)
    expect(h.stderr).toEqual([`${SHIM_FAILURE_PREFIX}EACCES: permission denied, unlink\n`])
    expect(h.removed).toEqual(['/tmp/env'])
  })

  it('maps a signal-terminated container CLI to 128 plus the signal number', async () => {
    const h = harness(true)
    const run = runShim(ARGS, h.deps)
    await settled()
    h.child.emit('close', null, 'SIGKILL')
    await expect(run).resolves.toBe(137)
  })

  it('forwards a signal to the guest process group and probes exit once', async () => {
    const h = harness(true)
    const run = runShim(ARGS, h.deps)
    await settled()
    h.signal('SIGTERM')
    h.signal('SIGINT')
    h.child.emit('close', 1, null)
    await expect(run).resolves.toBe(143)
    expect(h.controls).toEqual([
      ['/bin/container', ...killArgs('dsh-1', 't1', 'SIGTERM')],
      ['/bin/container', ...killArgs('dsh-1', 't1', 'SIGINT')],
      ['/bin/container', ...probeArgs('dsh-1', 't1')],
    ])
  })

  it('retries an early signal until the pid file appears and delivers once written', async () => {
    const h = harness(true, false)
    let checks = 0
    h.deps.hasFile = (path) => {
      if (!path.endsWith('.pid')) return false
      checks += 1
      return checks >= 3
    }
    const run = runShim(ARGS, h.deps)
    await settled()
    h.signal('SIGTERM')
    await settled()
    h.child.emit('close', 143, null)
    await expect(run).resolves.toBe(143)
    expect(h.waits).toHaveLength(2)
    expect(h.controls).toEqual([
      ['/bin/container', ...killArgs('dsh-1', 't1', 'SIGTERM')],
      ['/bin/container', ...probeArgs('dsh-1', 't1')],
    ])
  })

  it('gives up cleanly when the child closes before the pid file is written', async () => {
    const h = harness(false, false)
    let resolveWait: (() => void) | undefined
    h.deps.wait = (ms, signal) => {
      h.waits.push({ ms, signal })
      return new Promise((resolve) => {
        resolveWait = resolve
        signal.addEventListener('abort', () => { resolve() }, { once: true })
      })
    }
    const run = runShim(ARGS, h.deps)
    await settled()
    h.signal('SIGTERM')
    await settled()
    expect(resolveWait).toBeDefined()
    expect(h.controls).toEqual([])
    h.child.emit('close', 1, null)
    await expect(run).resolves.toBe(143)
    expect(h.waits).toHaveLength(1)
    expect(h.waits[0]?.signal.aborted).toBe(true)
    expect(h.controls).toEqual([])
  })

  it('bounds pid file polling when the child stays open without writing one', async () => {
    const h = harness(false, false)
    const run = runShim(ARGS, h.deps)
    await settled()
    h.signal('SIGTERM')
    await settled()
    h.child.emit('close', 1, null)
    await expect(run).resolves.toBe(143)
    expect(h.waits).toHaveLength(PID_WAIT_MAX_ATTEMPTS)
    expect(h.controls).toEqual([])
  })

  it('bounds post-signal exit probes when the guest group stays alive', async () => {
    const h = harness(true)
    h.deps.run = (executable, args) => {
      h.controls.push([executable, ...args])
      return Promise.resolve(args.at(-1)?.includes(`exit ${PROBE_ALIVE_EXIT}`) === true ? PROBE_ALIVE_EXIT : 0)
    }
    const run = runShim(ARGS, h.deps)
    await settled()
    h.signal('SIGTERM')
    h.child.emit('close', 143, null)
    await expect(run).resolves.toBe(143)
    expect(h.controls.filter(call => call.at(-1)?.includes(`exit ${PROBE_ALIVE_EXIT}`) === true)).toHaveLength(EXIT_PROBE_MAX_ATTEMPTS)
    expect(h.waits).toHaveLength(EXIT_PROBE_MAX_ATTEMPTS - 1)
  })

  it('stops post-signal exit probes early once the group exits or the probe command fails', async () => {
    const h = harness(true)
    let probes = 0
    h.deps.run = (executable, args) => {
      h.controls.push([executable, ...args])
      if (args.at(-1)?.includes(`exit ${PROBE_ALIVE_EXIT}`) !== true) return Promise.resolve(0)
      probes += 1
      return Promise.resolve(probes === 1 ? PROBE_ALIVE_EXIT : 0)
    }
    const run = runShim(ARGS, h.deps)
    await settled()
    h.signal('SIGTERM')
    h.child.emit('close', 143, null)
    await expect(run).resolves.toBe(143)
    expect(probes).toBe(2)

    const failing = harness(true)
    let failProbes = 0
    failing.deps.run = (executable, args) => {
      failing.controls.push([executable, ...args])
      if (args.at(-1)?.includes(`exit ${PROBE_ALIVE_EXIT}`) !== true) return Promise.resolve(0)
      failProbes += 1
      return Promise.resolve(1)
    }
    const failedRun = runShim(ARGS, failing.deps)
    await settled()
    failing.signal('SIGTERM')
    failing.child.emit('close', 143, null)
    await expect(failedRun).resolves.toBe(143)
    expect(failProbes).toBe(1)
  })

  it('stops post-signal exit probes when the pid file disappears while waiting', async () => {
    const h = harness(true)
    let present = true
    let probes = 0
    h.deps.hasFile = path => path.endsWith('.pid') && present
    h.deps.wait = (ms, signal) => {
      h.waits.push({ ms, signal })
      present = false
      return Promise.resolve()
    }
    h.deps.run = (executable, args) => {
      h.controls.push([executable, ...args])
      if (args.at(-1)?.includes(`exit ${PROBE_ALIVE_EXIT}`) !== true) return Promise.resolve(0)
      probes += 1
      return Promise.resolve(PROBE_ALIVE_EXIT)
    }
    const run = runShim(ARGS, h.deps)
    await settled()
    h.signal('SIGTERM')
    h.child.emit('close', 143, null)
    await expect(run).resolves.toBe(143)
    expect(probes).toBe(1)
  })

  it('keeps the start sentinel until every group signal and exit probe has run, including one sent while waiting', async () => {
    const h = harness(true)
    const pending: ((code: number) => void)[] = []
    h.deps.run = (executable, args) => {
      h.controls.push([executable, ...args])
      return new Promise((resolve) => { pending.push(resolve) })
    }
    const run = runShim(ARGS, h.deps)
    await settled()
    h.signal('SIGTERM')
    h.child.emit('close', 143, null)
    await settled()
    expect(h.consumed).toEqual([])
    h.signal('SIGINT')
    pending[0]?.(0)
    await settled()
    expect(h.consumed).toEqual([])
    pending[1]?.(0)
    await settled()
    expect(h.consumed).toEqual([])
    pending[2]?.(0)
    await expect(run).resolves.toBe(143)
    expect(h.consumed).toEqual(['/host/run/dsh-1/t1.pid', '/host/run/dsh-1/t1.started'])
    expect(h.controls).toEqual([
      ['/bin/container', ...killArgs('dsh-1', 't1', 'SIGTERM')],
      ['/bin/container', ...killArgs('dsh-1', 't1', 'SIGINT')],
      ['/bin/container', ...probeArgs('dsh-1', 't1')],
    ])
  })

  it('awaits a signal that arrives during the post-signal exit probe before consuming the pid file', async () => {
    const h = harness(true)
    const pending: ((code: number) => void)[] = []
    h.deps.run = (executable, args) => {
      h.controls.push([executable, ...args])
      return new Promise((resolve) => { pending.push(resolve) })
    }
    const run = runShim(ARGS, h.deps)
    await settled()
    h.signal('SIGTERM')
    h.child.emit('close', 143, null)
    await settled()
    pending[0]?.(0)
    await settled()
    expect(h.controls).toHaveLength(2)
    h.signal('SIGHUP')
    pending[1]?.(0)
    await settled()
    expect(h.consumed).toEqual([])
    pending[2]?.(0)
    await expect(run).resolves.toBe(143)
    expect(h.consumed).toEqual(['/host/run/dsh-1/t1.pid', '/host/run/dsh-1/t1.started'])
    expect(h.controls).toEqual([
      ['/bin/container', ...killArgs('dsh-1', 't1', 'SIGTERM')],
      ['/bin/container', ...probeArgs('dsh-1', 't1')],
      ['/bin/container', ...killArgs('dsh-1', 't1', 'SIGHUP')],
    ])
  })

  it('reports a container CLI that cannot spawn', async () => {
    const h = harness()
    const run = runShim(ARGS, h.deps)
    await settled()
    h.child.emit('error', new Error('spawn /bin/container ENOENT'))
    await expect(run).resolves.toBe(SHIM_FAILURE_EXIT)
    expect(h.stderr).toEqual([`${SHIM_FAILURE_PREFIX}spawn /bin/container ENOENT\n`])
    expect(h.removed).toEqual(['/tmp/env'])
  })
})
