import { create } from 'zustand'
import { ToolError } from '@core/agent'
import type { BookPath } from '@core/model'
import {
  mergeBreakpoints,
  mergeScenario,
  mergeWatches,
  type Breakpoint,
  type Scenario,
  type WatchProposal
} from '@core/sim'
import { breakpointsOf, scenariosOf, useDebug, watchesOf } from './debug'
import { noteOutcome } from './proposals'

/**
 * The agent's circuit debugger config proposals
 * (docs/spec/09-circuit-debugger.md § Agent access): a scenario, or
 * breakpoints and watches, for one blueprint of a document. Accept changes
 * the debug config, never the blueprint, and adds no undo step. One per
 * document; a new one replaces it.
 */

export type ConfigProposal = { path: BookPath; summary: string } & (
  | { kind: 'scenario'; scenario: Scenario; replaces: boolean }
  | { kind: 'breakpoints'; breakpoints: Breakpoint[]; watches: WatchProposal[] }
)

interface ConfigProposalState {
  proposals: Record<string, ConfigProposal>
  accept(docId: string): { ok: true } | { ok: false; message: string }
  reject(docId: string): void
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const copy = { ...record }
  delete copy[key]
  return copy
}

function close(docId: string, outcome: string): void {
  useConfigProposals.setState((s) => ({ proposals: without(s.proposals, docId) }))
  noteOutcome(docId, outcome)
}

/** What a proposal adds, for the outcome note. */
function what(p: ConfigProposal): string {
  if (p.kind === 'scenario') return `scenario “${p.scenario.name}”`
  return `${p.breakpoints.length} breakpoints and ${p.watches.length} watches`
}

export const useConfigProposals = create<ConfigProposalState>()((_, get) => ({
  proposals: {},

  accept(docId) {
    const p = get().proposals[docId]
    if (!p) return { ok: false, message: 'There is no proposal to accept.' }
    const debug = useDebug.getState()
    if (p.kind === 'scenario') {
      const config = scenariosOf(debug, docId, p.path)
      const { list } = mergeScenario(config.list, p.scenario)
      debug.setScenarios(docId, p.path, { list, active: config.active })
    } else {
      const watches = mergeWatches(watchesOf(debug, docId, p.path), p.watches)
      if (!watches.ok) return watches
      debug.setBreakpoints(
        docId,
        p.path,
        mergeBreakpoints(breakpointsOf(debug, docId, p.path), p.breakpoints)
      )
      debug.setWatches(docId, p.path, watches.watches)
    }
    close(docId, `The user accepted the proposed ${what(p)}. The proposal is closed.`)
    return { ok: true }
  },

  reject(docId) {
    const p = get().proposals[docId]
    if (p) close(docId, `The user rejected the proposed ${what(p)}. Nothing was added.`)
  }
}))

/** Stores a proposal; the tool result says what it holds and whether it replaced one. */
function store(docId: string, p: ConfigProposal, note: string): unknown {
  const replaced = docId in useConfigProposals.getState().proposals
  useConfigProposals.setState((s) => ({ proposals: { ...s.proposals, [docId]: p } }))
  return {
    proposal: { kind: p.kind, path: p.path },
    ...(replaced ? { replaced: 'The earlier config proposal was replaced.' } : {}),
    note
  }
}

/** `propose_scenario` for one document. */
export function proposeScenario(
  docId: string,
  path: BookPath,
  scenario: Scenario,
  summary: string
): unknown {
  const config = scenariosOf(useDebug.getState(), docId, path)
  const { replaces } = mergeScenario(config.list, scenario)
  return store(
    docId,
    { kind: 'scenario', path, summary, scenario, replaces },
    `${replaces ? 'Replaces' : 'Adds'} scenario “${scenario.name}” once the user accepts. Nothing changes until then.`
  )
}

/** `propose_breakpoints` for one document; refuses more watches than a blueprint may have. */
export function proposeBreakpoints(
  docId: string,
  path: BookPath,
  breakpoints: readonly Breakpoint[],
  watches: readonly WatchProposal[],
  summary: string
): unknown {
  const merged = mergeWatches(watchesOf(useDebug.getState(), docId, path), watches)
  if (!merged.ok) throw new ToolError('invalid-input', merged.message)
  return store(
    docId,
    { kind: 'breakpoints', path, summary, breakpoints: [...breakpoints], watches: [...watches] },
    `Adds ${breakpoints.length} breakpoints and ${watches.length} watches once the user accepts. Nothing changes until then.`
  )
}
