import { z } from 'zod'
import { HISTORY_LIMIT, type History, type HistoryEntry } from './history'
import { ENVELOPE_KEY } from './state'

/**
 * The undo history of a library entry on disk (docs/spec/08-library.md § Undo
 * history): `{ version: 2, history }`. Read back with Zod, since the file is
 * untrusted; a history that does not parse is dropped, never half-used.
 *
 * Version 2 patch paths start at the edit state (`'envelope'` or `'links'`,
 * docs/spec/10-variants.md § Edit state). Version 1 paths started at the
 * envelope, so reading one puts `'envelope'` in front of every path.
 */

export const HISTORY_FILE_VERSION = 2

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
  // `activePath` (the book item shown, from when documents were books) is read and dropped.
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
const FileSchema = z.object({
  version: z.literal([1, HISTORY_FILE_VERSION]),
  history: HistorySchema
})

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
  const history = { undo, redo, cleanId, nextId } as History
  return parsed.data.version === 1 ? fromVersion1(history) : history
}

type Path = readonly (string | number)[]
const underEnvelope = <T extends { path: Path }>(item: T): T => ({
  ...item,
  path: [ENVELOPE_KEY, ...item.path]
})

/** A version 1 history (paths from the envelope) with paths from the edit state. */
function fromVersion1(history: History): History {
  const entry = (e: HistoryEntry): HistoryEntry => ({
    ...e,
    patches: e.patches.map(underEnvelope),
    inverse: e.inverse.map(underEnvelope),
    orderBefore: e.orderBefore.map(underEnvelope),
    orderAfter: e.orderAfter.map(underEnvelope)
  })
  return { ...history, undo: history.undo.map(entry), redo: history.redo.map(entry) }
}
