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

/**
 * Gives each instance list the path `map` returns for its key, or drops it
 * when `map` returns undefined. Returns how many instances were dropped.
 */
export function rekeyInstances(
  draft: EditState,
  map: (path: BookPath) => BookPath | undefined
): number {
  const links = draft.links as Mutable<DocumentLinks>
  const all = links.instances
  if (!all) return 0
  const next: Record<string, Instance[]> = {}
  let changed = false
  let dropped = 0
  for (const [key, list] of Object.entries(all)) {
    const path = pathOfKey(key)
    const to = path ? map(path) : path
    if (path && !to) {
      changed = true
      dropped += list.length
      continue
    }
    const target = to ? pathKey(to) : key
    if (target !== key) changed = true
    // The lists themselves are unchanged: keep their originals, not drafts.
    next[target] = isDraft(list) ? (original(list) as Instance[]) : list
  }
  if (!changed) return 0
  if (Object.keys(next).length) links.instances = next
  else delete links.instances
  return dropped
}

/** Drops the instance lists of the item at `path` and everything inside it. */
export function dropInstancesWithin(draft: EditState, path: BookPath): number {
  return rekeyInstances(draft, (p) => (isWithin(p, path) ? undefined : p))
}
