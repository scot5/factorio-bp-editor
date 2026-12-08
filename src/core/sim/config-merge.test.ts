import { describe, expect, it } from 'vitest'
import type { Breakpoint } from './breakpoints'
import type { SignalAt } from './conditions'
import { mergeBreakpoints, mergeScenario, mergeWatches } from './config-merge'
import { parseScenario, type Scenario } from './scenario'
import type { Watch } from './watches'

/** Config proposals joining a blueprint's debug config (09 § Agent access). */

function scenario(id: string, name: string): Scenario {
  const parsed = parseScenario({ version: 1, id, name, seed: 0 })
  if (!parsed.ok) throw new Error(parsed.message)
  return parsed.scenario
}

const target: SignalAt = {
  signal: { type: 'virtual', name: 'signal-A' },
  at: { entity: { entity: 1 }, side: 'output', wires: 'both' }
}

const bp = (id: string, threshold = 1): Breakpoint => ({
  id,
  enabled: true,
  when: { kind: 'crosses', value: target, direction: 'up', threshold }
})

const watch = (id: string, color: number): Watch => ({ id, target, color })

describe('mergeScenario', () => {
  it('adds a new scenario and replaces one with the same id in place', () => {
    const a = scenario('a', 'A')
    const b = scenario('b', 'B')
    expect(mergeScenario([a], b)).toEqual({ list: [a, b], replaces: false })
    const a2 = scenario('a', 'A again')
    expect(mergeScenario([a, b], a2)).toEqual({ list: [a2, b], replaces: true })
  })
})

describe('mergeBreakpoints', () => {
  it('replaces by id and appends the rest, in order', () => {
    const merged = mergeBreakpoints([bp('x'), bp('y')], [bp('y', 5), bp('z')])
    expect(merged.map((b) => b.id)).toEqual(['x', 'y', 'z'])
    expect(merged[1]!.when).toMatchObject({ threshold: 5 })
  })
})

describe('mergeWatches', () => {
  it('gives new watches free colours and keeps a replaced one’s', () => {
    const result = mergeWatches(
      [watch('a', 0), watch('b', 2)],
      [
        { id: 'b', label: 'B', target },
        { id: 'c', target },
        { id: 'd', target }
      ]
    )
    expect(result).toEqual({
      ok: true,
      watches: [
        watch('a', 0),
        { id: 'b', label: 'B', target, color: 2 },
        watch('c', 1),
        watch('d', 3)
      ]
    })
  })

  it('refuses more than eight watches', () => {
    const full = Array.from({ length: 8 }, (_, i) => watch(`w${i}`, i))
    expect(mergeWatches(full, [{ id: 'w0', target }]).ok).toBe(true)
    expect(mergeWatches(full, [{ id: 'new', target }])).toEqual({
      ok: false,
      message: 'A blueprint has at most 8 watches; this one has 8.'
    })
  })
})
