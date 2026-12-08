import { isDraft, original } from 'immer'
import { pathKey, pathOfKey, type BookPath } from '../model'
import type { Instance } from '../subbp/types'
import type { DocumentLinks, EditState } from './state'

/**
 * Keeping sub-blueprint links with their blueprint when book items are
 * added, removed, moved or replaced (docs/spec/11-sub-blueprints.md
 * § Instance): the instance lists are keyed by book path.
 */

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** Whether `path` is `ancestor` or inside it. */
export function isWithin(path: BookPath, ancestor: BookPath): boolean {
  return ancestor.length <= path.length && ancestor.every((p, i) => path[i] === p)
}

/** Where a key's list goes: the same key, another one, or nowhere (null). */
function targetOf(key: string, map: (path: BookPath) => BookPath | undefined): string | null {
  const path = pathOfKey(key)
  if (!path) return key // not a path: left as it is
  const to = map(path)
  return to ? pathKey(to) : null
}

/**
 * Gives each instance list the path `map` returns for its key, or drops it
 * when `map` returns undefined. Returns how many instances were dropped.
 * When a moved list lands on a key that a list kept in place holds (stale
 * links of an empty slot), the moved one wins: it belongs to the blueprint
 * now there.
 */
export function rekeyInstances(
  draft: EditState,
  map: (path: BookPath) => BookPath | undefined
): number {
  const links = draft.links as Mutable<DocumentLinks>
  const all = links.instances
  if (!all) return 0
  const kept: [string, Instance[]][] = []
  const moved: [string, Instance[]][] = []
  let dropped = 0
  for (const [key, list] of Object.entries(all)) {
    const target = targetOf(key, map)
    // The lists themselves are unchanged: keep their originals, not drafts.
    const value = isDraft(list) ? (original(list) as Instance[]) : list
    if (target === null) dropped += list.length
    else (target === key ? kept : moved).push([target, value])
  }
  if (!moved.length && !dropped) return 0
  const next = Object.fromEntries([...kept, ...moved])
  if (Object.keys(next).length) links.instances = next
  else delete links.instances
  return dropped
}

/** Drops the instance lists of the item at `path` and everything inside it. */
export function dropInstancesWithin(draft: EditState, path: BookPath): number {
  return rekeyInstances(draft, (p) => (isWithin(p, path) ? undefined : p))
}
