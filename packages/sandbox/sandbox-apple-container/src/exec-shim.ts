/**
 * Exec-shim process entry: binds {@link runShim} to Node's process, child
 * process, and filesystem facilities. The provider's confined argv runs this
 * file under plain Node (built `lib/`) or tsx (source checkout).
 * POSIX `SIGKILL` to `exec-shim` itself cannot be caught in-process, so the
 * env directory embeds this shim's PID and `ContainerPool.sweep()` reclaims
 * orphaned `dsh-container-env-<pid>-*` directories left by dead shim PIDs.
 * @module @deepseek-ai/dsh-sandbox-apple-container/exec-shim
 */
/* v8 ignore file -- a child-process entry; tests/shim.spec.ts covers runShim and the real-runtime e2e covers this binding. */

import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { SHIM_FAILURE_EXIT, SHIM_FAILURE_PREFIX, parseShimArgs, runShim } from './shim.ts'

const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const

/** Bind the shim to this process and exit with its outcome; every failure is reported here. */
async function main(): Promise<void> {
  try {
    const args = parseShimArgs(process.argv.slice(2))
    process.exitCode = await runShim(args, {
      token: randomUUID(),
      cwd: process.cwd(),
      env: process.env,
      tty: process.stdin.isTTY,
      spawn: (executable, spawnArgs) => spawn(executable, spawnArgs, { stdio: 'inherit' }),
      run: (executable, runArgs) => new Promise((resolve) => {
        execFile(executable, runArgs, (error) => {
          resolve(error === null ? 0 : typeof error.code === 'number' ? error.code : SHIM_FAILURE_EXIT)
        })
      }),
      consumeFile: (path) => {
        try {
          unlinkSync(path)
          return true
        } catch (error: unknown) {
        // ENOENT means the guest wrapper never wrote the file; any other failure must surface.
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
          throw error
        }
      },
      hasFile: path => existsSync(path),
      wait: async (ms, signal) => {
        if (signal.aborted) return
        try {
          await delay(ms, undefined, { signal })
        } catch (error: unknown) {
          // Aborting the wait stops polling as soon as the child closes.
          if (error instanceof Error && error.name === 'AbortError') return
          throw error
        }
      },
      writeEnvFile: (text) => {
        const path = join(mkdtempSync(join(tmpdir(), `dsh-container-env-${process.pid}-`)), 'env')
        writeFileSync(path, text, { mode: 0o600 })
        return path
      },
      removeEnvFile: (path) => { rmSync(join(path, '..'), { recursive: true, force: true }) },
      onSignal: (handler) => {
        for (const signal of SIGNALS) process.on(signal, handler)
        return () => { for (const signal of SIGNALS) process.off(signal, handler) }
      },
      stderr: (text) => { process.stderr.write(text) },
    })
  } catch (error: unknown) {
    process.stderr.write(`${SHIM_FAILURE_PREFIX}${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = SHIM_FAILURE_EXIT
  }
}

void main()
