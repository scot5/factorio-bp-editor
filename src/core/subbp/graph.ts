import type { LibraryEntry, LibraryIndex } from '../library'
import type { Instance } from './types'

/**
 * Which library entries use which (docs/spec/11-sub-blueprints.md § Library):
 * an entry uses the sources of its instances (`uses`, written at Save), and a
 * variant uses its base. Main checks cycles with it before a save; the
 * renderer checks before placing, for the message, and lists users.
 */

/** The source entry ids of a document's instances, once each, in first-use order. */
export function sourcesOf(
  instances: Readonly<Record<string, readonly Instance[]>> | undefined
): string[] {
  const out = new Set<string>()
  for (const list of Object.values(instances ?? {})) for (const i of list) out.add(i.source)
  return [...out]
}

/** What an entry depends on: the sources of its instances, and a variant's base. */
function dependencies(entry: LibraryEntry | undefined): string[] {
  if (!entry) return []
  const uses = entry.uses ?? []
  return entry.base === undefined ? uses : [...uses, entry.base]
}

/** Whether `target` is `from`, or something `from` uses at any depth. */
export function reaches(index: LibraryIndex, from: string, target: string): boolean {
  const byId = new Map(index.entries.map((e) => [e.id, e]))
  const seen = new Set<string>([from])
  const queue = [from]
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    if (at === target) return true
    for (const next of dependencies(byId.get(at)))
      if (!seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
  }
  return false
}

/** Why `source` cannot go inside `parent` (a cycle), or undefined when it can. */
export function cycleMessage(
  index: LibraryIndex,
  parent: string,
  source: string
): string | undefined {
  if (!reaches(index, source, parent)) return undefined
  const title = (id: string): string => index.entries.find((e) => e.id === id)?.title ?? 'it'
  const p = title(parent)
  if (source === parent) return `${p} cannot go inside itself.`
  const s = title(source)
  const entry = index.entries.find((e) => e.id === source)
  if (entry?.base === parent) return `${s} is a variant of ${p}, so it cannot go inside ${p}.`
  return `${s} already uses ${p}, so it cannot go inside ${p}.`
}

/** `id` and, for a blueprint, its variants: what changes when `id` is saved. */
function withVariants(index: LibraryIndex, id: string): Set<string> {
  return new Set([id, ...index.entries.filter((e) => e.base === id).map((e) => e.id)])
}

const byTitle = (a: LibraryEntry, b: LibraryEntry): number =>
  a.title.localeCompare(b.title) || a.id.localeCompare(b.id)

/**
 * The entries whose instances come from `id` or, for a blueprint, from one of
 * its variants: those that lose their link when it is deleted. By title.
 */
export function directUsers(index: LibraryIndex, id: string): LibraryEntry[] {
  const sources = withVariants(index, id)
  return index.entries
    .filter((e) => !sources.has(e.id) && e.uses?.some((u) => sources.has(u)))
    .toSorted(byTitle)
}

/** One entry to update after a save (11 § Propagation on save). */
export interface UserRow {
  entry: LibraryEntry
  /** The rows before it in the list that it uses directly (or through a variant). */
  after: string[]
}

/**
 * Every entry that uses `id`, directly or through other entries, in update
 * order: an entry comes after every entry in the list it uses, so it sees
 * their new content. A base counts as used by everything that uses one of its
 * variants. Ties go by title. `id` itself is never in the list.
 */
export function usersInOrder(index: LibraryIndex, id: string): UserRow[] {
  const users = new Map<string, LibraryEntry>()
  const queue = [id]
  for (let at = queue.shift(); at !== undefined; at = queue.shift())
    for (const user of directUsers(index, at))
      if (user.id !== id && !users.has(user.id)) {
        users.set(user.id, user)
        queue.push(user.id)
      }
  // What each user uses among the users, through variants too.
  const sourcesIn = new Map<string, Set<string>>()
  for (const user of users.values()) sourcesIn.set(user.id, withVariants(index, user.id))
  const after = new Map<string, string[]>()
  for (const user of users.values())
    after.set(
      user.id,
      [...users.keys()].filter(
        (other) => other !== user.id && user.uses?.some((u) => sourcesIn.get(other)?.has(u))
      )
    )
  return topological([...users.values()].toSorted(byTitle), after)
}

/** Kahn's sort, taking the first ready entry in the given order each time. */
function topological(entries: LibraryEntry[], after: Map<string, string[]>): UserRow[] {
  const out: UserRow[] = []
  const done = new Set<string>()
  const left = [...entries]
  while (left.length) {
    // A cycle cannot be saved (main refuses it); should one be read anyway, take the next.
    const ready = left.findIndex((e) => after.get(e.id)?.every((d) => done.has(d)) ?? true)
    const [entry] = left.splice(Math.max(ready, 0), 1)
    if (!entry) break
    done.add(entry.id)
    out.push({ entry, after: after.get(entry.id) ?? [] })
  }
  return out
}
