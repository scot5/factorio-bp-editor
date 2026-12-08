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

/**
 * The entries whose instances come from `id` or, for a blueprint, from one of
 * its variants: those that lose their link when it is deleted. By title.
 */
export function directUsers(index: LibraryIndex, id: string): LibraryEntry[] {
  const sources = new Set([id, ...index.entries.filter((e) => e.base === id).map((e) => e.id)])
  return index.entries
    .filter((e) => !sources.has(e.id) && e.uses?.some((u) => sources.has(u)))
    .toSorted((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
}
