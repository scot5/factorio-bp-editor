import { describe, expect, it } from 'vitest'
import { layoutBlueprint } from '../model'
import { compile, type CircuitGraph } from './graph'
import { estimateBytes, History } from './history'
import type { Compiled } from './reload'
import { NO_INPUTS } from './scenario'
import { initialState, step, type SimState } from './session'
import { CircuitBuilder, sig, testLookup } from './test-circuits'

const C = sig('C')

function clockGraph(): CircuitGraph {
  const b = new CircuitBuilder()
  const k = b.constant([[C, 1]])
  const d = b.decider({
    conditions: [{ first_signal: C, comparator: '<', constant: 60 }],
    outputs: [{ signal: C }]
  })
  b.wire('red', k, 'in', d, 'in').wire('red', d, 'out', d, 'in')
  return compile(layoutBlueprint(b.blueprint(), testLookup), testLookup)
}

/** Runs `ticks` ticks, recording each state in `history`. */
function runInto(history: History, ticks: number): { at: Compiled; states: SimState[] } {
  const graph = clockGraph()
  const at: Compiled = { graph, inputs: NO_INPUTS, scenario: undefined }
  let s = initialState(graph)
  const states = [s]
  history.record(s, at, true)
  for (let t = 0; t < ticks; t++) {
    s = step(s, graph)
    states.push(s)
    history.record(s, at)
  }
  return { at, states }
}

const keyTicks = (h: History): number[] => h.keyframes.map((k) => k.state.tick)

describe('History', () => {
  it('keeps a keyframe every interval and finds the nearest one', () => {
    const h = new History({ interval: 60 })
    const { states } = runInto(h, 200)
    expect(keyTicks(h)).toEqual([0, 60, 120, 180])
    expect(h.nearest(59)!.state).toBe(states[0])
    expect(h.nearest(60)!.state).toBe(states[60])
    expect(h.nearest(199)!.state).toBe(states[180])
    expect(h.nearest(-1)).toBeUndefined()
  })

  it('keeps forced keyframes in order and replaces one at the same tick', () => {
    const h = new History({ interval: 60 })
    const { at, states } = runInto(h, 130)
    h.record(states[90]!, at, true)
    h.record(states[90]!, at, true)
    expect(keyTicks(h)).toEqual([0, 60, 90, 120])
  })

  it('drops keyframes outside the window', () => {
    const h = new History({ interval: 10, window: 100 })
    runInto(h, 500)
    // Tick 400 is still restorable from keyframe 400.
    expect(h.start).toBe(400)
    expect(keyTicks(h).at(-1)).toBe(500)
  })

  it('drops the oldest keyframes over the size budget, and keeps the last one', () => {
    const all = new History({ interval: 10 })
    runInto(all, 500)
    const budget = Math.floor(all.bytes / 3)
    const h = new History({ interval: 10, maxBytes: budget })
    runInto(h, 500)
    expect(h.bytes).toBeLessThanOrEqual(budget)
    expect(h.start).toBeGreaterThan(0)
    const tiny = new History({ interval: 10, maxBytes: 1 })
    runInto(tiny, 50)
    expect(keyTicks(tiny)).toEqual([50])
  })

  it('truncates a branch, with its edits', () => {
    const h = new History({ interval: 60 })
    runInto(h, 300)
    h.markEdit(100)
    h.markEdit(250)
    h.truncateAfter(200)
    expect(keyTicks(h)).toEqual([0, 60, 120, 180])
    expect(h.editTicks).toEqual([100])
    const total = h.keyframes.reduce((sum, k) => sum + k.bytes, 0)
    expect(h.bytes).toBe(total)
  })

  it('estimates only what a state does not share with the one before', () => {
    const graph = clockGraph()
    const s = step(initialState(graph), graph)
    expect(estimateBytes(s, s)).toBeLessThan(estimateBytes(s))
    const next = step(s, graph)
    expect(estimateBytes(next, s)).toBeGreaterThan(estimateBytes(s, s))
  })
})
