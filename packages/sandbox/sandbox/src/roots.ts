/**
 * The writable-root derivation shared by every enforcement dialect that
 * expresses a mode as a canonical allow-list: `workspace-write` means "the
 * workspace root, explicit extra directories, and platform temp areas", and this module is that
 * meaning's one home. The Seatbelt profile
 * (`@deepseek-ai/dsh-sandbox-local`) and the in-process filesystem fence
 * (`@deepseek-ai/dsh-fs-sandbox`) both derive their allow-list here, so "the
 * write tool cannot write /tmp but bash can" asymmetries cannot arise between
 * them. The bwrap and Landlock dialects keep their own grant spellings (an
 * ephemeral `/tmp` mount, launcher-owned flags) — the honest per-runner
 * differences recorded in the sandbox RFC — with parity pinned by test.
 *
 * @module dsh-sandbox/roots
 */

import { realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SandboxExecutionPolicy, SandboxReadScope } from './index.ts'

/** A workspace root or explicit directory grant cannot be enforced without changing the caller's selected path. */
export class SandboxInvalidRootError extends HarnessError {
  /**
   * @param path - the rejected path, as the caller spelled it.
   * @param detail - why the path cannot be enforced.
   * @param subject - the role of the path in the policy, as the message names it.
   */
  constructor(path: string, detail: string, subject = 'additional writable directory') {
    super(`Invalid ${subject} ${JSON.stringify(path)}: ${detail}`, 'SANDBOX_INVALID_ROOT')
    this.name = 'SandboxInvalidRootError'
  }
}

/** Resolve existing directories, rejecting aliases that differ under the host's path comparison. */
function additionalRoot(path: string): string {
  let physical: string
  let directory: boolean
  try {
    physical = realpathSync.native(path)
    directory = statSync(physical).isDirectory()
  } catch (error) {
    throw new SandboxInvalidRootError(path, `cannot read the directory: ${String(error)}`)
  }
  if (!directory) throw new SandboxInvalidRootError(path, 'expected an existing directory')
  if (relative(path, physical) !== '') {
    throw new SandboxInvalidRootError(path, `use the physical directory path ${JSON.stringify(physical)}; symlinked grants are not supported`)
  }
  return physical
}

/**
 * Resolve a granted root to the path the enforcement layer actually compares:
 * canonical (symlinks resolved), because both Seatbelt filters and the fs
 * fence's containment check match resolved paths — `/tmp` IS `/private/tmp`
 * on darwin, and an as-spelled grant would match nothing.
 * @param path - the root as configured or platform-reported.
 * @returns the canonical path, or the spelling as-is when resolution fails
 *   (a missing root matches nothing until it exists — the conservative
 *   outcome; inventing a fallback would grant a path the caller never named).
 */
export function canonicalPath(path: string): string {
  try {
    // Node's JavaScript realpath implementation lexically collapses `..`
    // before resolving a preceding symlink on some platforms. The native
    // implementation follows the filesystem's component-by-component lookup,
    // matching chdir/spawn and the enforcement layers this identity feeds.
    return realpathSync.native(path)
  } catch {
    // realpathSync.native failed: the path (or a prefix) is missing or unreadable.
    return path
  }
}

/**
 * The workspace-owned writable roots — the policy's workspace root plus its
 * explicit extra directories, as a canonical, deduplicated allow-list. Both
 * the workspace and every extra root are included by the filesystem fence and
 * POSIX process backends; Windows process confinement ignores extra roots.
 * This derivation is separate from each backend's platform temp policy (Seatbelt and the fs
 * fence use {@link writableRoots}; bwrap and Landlock add their own temp
 * grants).
 * @param policy - the file-effect policy to derive the allow-list from.
 * @returns the canonical workspace-owned roots; empty under `read-only`.
 * @throws {SandboxInvalidRootError} An extra root cannot be inspected, is not a directory, or uses a symlink.
 */
export function workspaceWritableRoots(policy: SandboxExecutionPolicy): string[] {
  if (policy.mode !== 'workspace-write') return []
  const additional = (policy.additionalWritableRoots ?? []).map(additionalRoot)
  return [...new Set([canonicalPath(policy.workspaceRoot), ...additional])]
}

/**
 * The roots one confined execution may WRITE under — the mode's meaning as a
 * canonical, deduplicated allow-list. `read-only` allows nothing;
 * `workspace-write` allows the policy's workspace root, its explicit extra
 * directories, the host `/tmp`, and the per-user platform temp dir
 * (`os.tmpdir()` — the real temp area for mkstemp-family tools; omitting it
 * would deny what the mode promises).
 * @param policy - the file-effect policy to derive the allow-list from.
 * @returns the canonical writable roots; empty exactly under `read-only`.
 */
export function writableRoots(policy: SandboxExecutionPolicy): string[] {
  if (policy.mode !== 'workspace-write') return []
  return [...new Set([...workspaceWritableRoots(policy), canonicalPath('/tmp'), canonicalPath(tmpdir())])]
}

/**
 * Canonicalize a path that may not exist yet: the deepest existing ancestor
 * resolves through symlinks and the missing remainder is appended, after
 * lexical `.`/`..` collapse.
 * @param path - an absolute or process-relative path.
 * @returns the canonical spelling a containment check compares.
 */
function canonicalTarget(path: string): string {
  const absolute = resolve(path)
  const canonical = canonicalPath(absolute)
  if (canonical !== absolute) return canonical
  const parent = dirname(absolute)
  return parent === absolute ? absolute : join(canonicalTarget(parent), basename(absolute))
}

/**
 * Compile file-name globs, where `*` matches any run of characters and
 * matching ignores case, into one predicate. Compile once and reuse the
 * predicate when testing many names.
 * @param globs - patterns such as `.env.*` or `id_rsa*`.
 * @returns whether a single path component matches any whole pattern; always false for no globs.
 */
export function nameGlobMatcher(globs: readonly string[]): (name: string) => boolean {
  if (globs.length === 0) return () => false
  const patterns = globs.map(glob => glob.split('*').map(part => part.replaceAll(/[.+?^${}()|[\]\\]/gu, String.raw`\$&`)).join('.*'))
  const regex = new RegExp(`^(?:${patterns.join('|')})$`, 'iu')
  return name => regex.test(name)
}

/**
 * Whether the canonical file name of `path` matches a hidden-name glob of
 * `scope`, so a symlink cannot rename a hidden target into view.
 * @param path - the host path a reader is about to open or search.
 * @param scope - the read scope from `SandboxProvider.readScope`.
 * @returns true when the path is hidden regardless of its root.
 */
export function isHiddenIn(path: string, scope: SandboxReadScope): boolean {
  return nameGlobMatcher(scope.hiddenNames)(basename(canonicalTarget(path)))
}

/**
 * Whether `path` is readable within `scope`: it lies inside a root after both
 * are canonicalized (so neither `..` nor a symlink can leave the roots), and
 * its file name matches no hidden-name glob.
 * @param path - the host path a reader is about to open or search.
 * @param scope - the read scope from `SandboxProvider.readScope`.
 * @returns true when the path may be read.
 */
export function isReadableIn(path: string, scope: SandboxReadScope): boolean {
  if (isHiddenIn(path, scope)) return false
  const target = canonicalTarget(path)
  return scope.roots.some((root) => {
    const canonicalRoot = canonicalTarget(root)
    return target === canonicalRoot || target.startsWith(canonicalRoot.endsWith(sep) ? canonicalRoot : `${canonicalRoot}${sep}`)
  })
}
