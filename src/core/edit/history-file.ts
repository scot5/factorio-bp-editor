import { z } from 'zod'
import { HISTORY_LIMIT, type History, type HistoryEntry } from './history'

/**
 * The undo history of a library entry on disk (docs/spec/08-library.md § Undo
 * history): `{ version: 1, history }`. Read back with Zod, since the file is
 * untrusted; a history that does not parse is dropped, never half-used.
 */

export const HISTORY_FILE_VERSION = 1

/** Above this size (JSON characters) the oldest steps are dropped before saving. */
export const MAX_HISTORY_FILE_CHARS = 32 * 1024 * 1024

const key = z.union([z.string(), z.number()])
const PatchSchema = z.object({
  op: z.enum(['add', 'replace', 'remove']),
  path: z.array(key),
  value: z.unknown().optional()
})
const OrderSchema = z.object({ path: z.array(key), keys: z.array(z.string()) })
const EntrySchema = z.object({
  id: z.int().positive(),
  label: z.string().max(200),
  patches: z.array(PatchSchema),
  inverse: z.array(PatchSchema),
  activePath: z.array(z.int().nonnegative()),
  mergeKey: z.string().optional(),
  time: z.number(),
  orderBefore: z.array(OrderSchema),
  orderAfter: z.array(OrderSchema)
})
const HistorySchema = z.object({
  undo: z.array(EntrySchema).max(HISTORY_LIMIT),
  redo: z.array(EntrySchema).max(HISTORY_LIMIT),
  cleanId: z.int().nonnegative(),
  nextId: z.int().positive()
})
const FileSchema = z.object({ version: z.literal(HISTORY_FILE_VERSION), history: HistorySchema })

export interface HistoryFile {
  version: typeof HISTORY_FILE_VERSION
  history: History
}

/**
 * The file for a history as saved: `cleanId` is the saved step, and the oldest
 * steps go when the JSON would exceed `maxChars` (redo steps first, as they
 * are the least likely to be used).
 */
export function historyFile(
  history: History,
  savedStep: number,
  maxChars = MAX_HISTORY_FILE_CHARS
): HistoryFile {
  const undo = [...history.undo]
  const redo = [...history.redo]
  const size = (entry: HistoryEntry): number => JSON.stringify(entry).length
  let total = [...undo, ...redo].reduce((n, e) => n + size(e), 0)
  while (total > maxChars) {
    const dropped = redo.shift() ?? undo.shift()
    if (!dropped) break
    total -= size(dropped)
  }
  return {
    version: HISTORY_FILE_VERSION,
    history: { undo, redo, cleanId: savedStep, nextId: history.nextId }
  }
}

/** The history in a file read from disk, or null when it does not parse. */
export function readHistoryFile(value: unknown): History | null {
  const parsed = FileSchema.safeParse(value)
  if (!parsed.success) return null
  const { undo, redo, cleanId, nextId } = parsed.data.history
  const ids = [...undo, ...redo].map((e) => e.id)
  // Ids must be unique and below nextId, or new steps could collide with old ones.
  if (new Set(ids).size !== ids.length || ids.some((id) => id >= nextId)) return null
  return { undo, redo, cleanId, nextId } as History
}
