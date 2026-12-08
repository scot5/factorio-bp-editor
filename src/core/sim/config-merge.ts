import type { Breakpoint } from './breakpoints'
import type { Scenario } from './scenario'
import { freeColor, MAX_WATCHES, type Watch } from './watches'

/**
 * How the agent's config proposals join a blueprint's debug config
 * (docs/spec/09-circuit-debugger.md § Agent access): by id, a proposed item
 * replaces the one it names and is otherwise added at the end.
 */

/** Replaces the item with the same id in place, or appends it. */
function upsert<T extends { id: string }>(list: readonly T[], item: T): T[] {
  const at = list.findIndex((x) => x.id === item.id)
  if (at < 0) return [...list, item]
  const next = list.slice()
  next[at] = item
  return next
}

/** The scenarios with `scenario` added, or replacing the one with its id. */
export function mergeScenario(
  list: readonly Scenario[],
  scenario: Scenario
): { list: Scenario[]; replaces: boolean } {
  return { list: upsert(list, scenario), replaces: list.some((s) => s.id === scenario.id) }
}

/** The breakpoints with `added` merged in by id. */
export function mergeBreakpoints(
  existing: readonly Breakpoint[],
  added: readonly Breakpoint[]
): Breakpoint[] {
  return added.reduce<Breakpoint[]>((list, bp) => upsert(list, bp), [...existing])
}

/** A proposed watch: no colour yet. */
export type WatchProposal = Omit<Watch, 'color'>

/**
 * The watches with `added` merged in by id. A replaced watch keeps its
 * colour; a new one takes a free slot. More than `MAX_WATCHES` is refused.
 */
export function mergeWatches(
  existing: readonly Watch[],
  added: readonly WatchProposal[]
): { ok: true; watches: Watch[] } | { ok: false; message: string } {
  let list: Watch[] = [...existing]
  for (const w of added) {
    const old = list.find((x) => x.id === w.id)
    const color = old?.color ?? freeColor(list)
    if (color === undefined)
      return {
        ok: false,
        message: `A blueprint has at most ${MAX_WATCHES} watches; this one has ${existing.length}.`
      }
    list = upsert(list, { ...w, color })
  }
  return { ok: true, watches: list }
}
