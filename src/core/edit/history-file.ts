import { z } from 'zod'
import { HISTORY_LIMIT, type History, type HistoryEntry } from './history'
import { ENVELOPE_KEY } from './state'

/**
 * The undo history of a library entry on disk (docs/spec/08-library.md § Undo
 * history): `{ version: 3, history }`. Read back with Zod, since the file is
 * untrusted; a history that does not parse is dropped, never half-used.
 *
 * Patch paths start at the edit state (`'envelope'` or `'links'`,
 * docs/spec/10-variants.md § Edit state). Version 1 paths started at the
 * envelope, so reading one puts `'envelope'` in front of every path. Up to
 * version 2, `links.instances` held a list per book path (`''` for the
 * document's blueprint); reading one takes the `''` key out of the paths and
 * values, and drops a history that touched another key.
 */

export const HISTORY_FILE_VERSION = 3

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
  version: z.literal([1, 2, HISTORY_FILE_VERSION]),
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
  const version = parsed.data.version
  const v2 = version === 1 ? fromVersion1(history) : history
  return version === HISTORY_FILE_VERSION ? v2 : fromVersion2(v2)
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

/**
 * Thrown inside `fromVersion2` when a step cannot be converted: it touched
 * another book item's links, or replaced the whole state with a non-object.
 */
class OtherItem extends Error {}

const LINKS_KEY = 'links'
const INSTANCES_KEY = 'instances'
/** The key of the document's blueprint in a version 2 `instances` record. */
const ROOT_ITEM = ''

/** A version 2 `instances` record as the list of the document's blueprint. */
function rootList(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new OtherItem()
  const record = value as Record<string, unknown>
  if (Object.keys(record).some((k) => k !== ROOT_ITEM)) throw new OtherItem()
  return record[ROOT_ITEM] ?? []
}

/** A version 2 links object with its instances as one list. */
function linksValue(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || !(INSTANCES_KEY in value)) return value
  const links = value as Record<string, unknown>
  return { ...links, [INSTANCES_KEY]: rootList(links[INSTANCES_KEY]) }
}

/** A version 2 whole edit state with its instances as one list; it must be an object. */
function stateValue(state: unknown): unknown {
  if (typeof state !== 'object' || state === null || Array.isArray(state)) throw new OtherItem()
  if (!(LINKS_KEY in state)) return state
  const links = (state as Record<string, unknown>)[LINKS_KEY]
  return { ...state, [LINKS_KEY]: linksValue(links) }
}

/** A version 2 path (and the value written there) with `instances` as one list. */
function toVersion3<T extends { path: Path; value?: unknown }>(item: T): T {
  const [first, second, third, ...rest] = item.path
  const has = 'value' in item
  if (item.path.length === 0) return has ? { ...item, value: stateValue(item.value) } : item
  if (first !== LINKS_KEY) return item
  if (item.path.length === 1) return has ? { ...item, value: linksValue(item.value) } : item
  if (second !== INSTANCES_KEY) return item
  if (item.path.length === 2) return has ? { ...item, value: rootList(item.value) } : item
  if (third !== ROOT_ITEM) throw new OtherItem()
  return { ...item, path: [LINKS_KEY, INSTANCES_KEY, ...rest] }
}

/**
 * A version 2 history with each document's instances as one list, or null
 * when a step cannot be converted (another book item's links cannot be kept).
 */
function fromVersion2(history: History): History | null {
  const entry = (e: HistoryEntry): HistoryEntry => ({
    ...e,
    patches: e.patches.map(toVersion3),
    inverse: e.inverse.map(toVersion3),
    orderBefore: e.orderBefore.map(toVersion3),
    orderAfter: e.orderAfter.map(toVersion3)
  })
  try {
    return { ...history, undo: history.undo.map(entry), redo: history.redo.map(entry) }
  } catch (error) {
    if (error instanceof OtherItem) return null
    throw error
  }
}
