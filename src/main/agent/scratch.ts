import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

/**
 * Per-session scratch directories (docs/spec/07-agent-acp.md § Permissions).
 * The agent's `cwd` is one of these, and ACP file reads and writes are allowed
 * only inside it. Everything else is denied without asking.
 */
export class ScratchDirs {
  constructor(private readonly root: string) {}

  /** Creates a new, empty directory for one session. */
  async create(): Promise<string> {
    const dir = join(this.root, randomUUID())
    await mkdir(dir, { recursive: true })
    return dir
  }

  /**
   * Removes one session's directory (New chat), if it can. On Windows the
   * agent may still hold it as its working directory (EBUSY); `clear` removes
   * it on the next stop or start.
   */
  async remove(dir: string): Promise<void> {
    const target = resolve(dir)
    if (target === resolve(this.root) || !within(resolve(this.root), target)) return
    await rm(target, { recursive: true, force: true }).catch(() => undefined)
  }

  /** Removes every scratch directory (on stop, and stale ones from a crash). */
  async clear(): Promise<void> {
    await rm(this.root, { recursive: true, force: true })
  }
}

/** Error text for a path outside the session's scratch directory. */
export const OUTSIDE_SCRATCH = 'Access denied: the agent may only use its session scratch directory'

/**
 * Resolves `path` and checks it lies inside `dir`, also after following
 * symlinks of the deepest part that exists. Throws when it does not.
 */
export function insideScratch(dir: string, path: string): string {
  if (!isAbsolute(path)) throw new Error(OUTSIDE_SCRATCH)
  const target = resolve(path)
  const root = realpathSync(dir)
  if (!within(resolve(dir), target) && !within(root, target)) throw new Error(OUTSIDE_SCRATCH)
  // Follow symlinks: the nearest existing ancestor must still be inside the root.
  let existing = target
  while (!existsSync(existing)) {
    const parent = dirname(existing)
    if (parent === existing) break
    existing = parent
  }
  if (!within(root, realpathSync(existing))) throw new Error(OUTSIDE_SCRATCH)
  return target
}

function within(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** Largest file the agent may read or write in its scratch directory. */
export const MAX_SCRATCH_FILE_BYTES = 8 * 1024 * 1024

/** ACP `fs/read_text_file`: `line` is 1-based, `limit` counts lines. */
export async function readScratchFile(
  dir: string,
  path: string,
  line?: number | null,
  limit?: number | null
): Promise<string> {
  const text = await readFile(insideScratch(dir, path), 'utf8')
  if (!line && !limit) return text
  const lines = text.split('\n')
  const start = Math.max(0, (line ?? 1) - 1)
  const end = limit ? start + limit : undefined
  return lines.slice(start, end).join('\n')
}

/** ACP `fs/write_text_file`, creating parent directories inside the scratch directory. */
export async function writeScratchFile(dir: string, path: string, content: string): Promise<void> {
  if (content.length > MAX_SCRATCH_FILE_BYTES) throw new Error('File is too large')
  const target = insideScratch(dir, path)
  await mkdir(dirname(target), { recursive: true })
  insideScratch(dir, target) // a symlinked parent created meanwhile must not escape
  await writeFile(target, content, 'utf8')
}
