import { describe, expect, it } from 'vitest'
import { circuits } from '@core/analysis'
import { decode } from '@core/codec'
import { migrate1to2 } from '@core/migrate'
import { findAll, layoutBlueprint, type Blueprint } from '@core/model'
import { fallbackPrototypeLookup } from '@core/prototypes'
import {
  bindScenario,
  compile,
  initialState,
  networkAt,
  parseScenario,
  run,
  step,
  trainEventText
} from '@core/sim'
import { loadCorpus } from './corpus'

/** The circuit simulator over every corpus blueprint with circuits (docs/spec/09-circuit-debugger.md). */

const lookup = fallbackPrototypeLookup

const blueprints = loadCorpus()
  .filter((f) => f.category !== 'upgraded')
  .flatMap((file) =>
    findAll(migrate1to2(decode(file.text)).envelope, 'blueprint').map((node, i) => ({
      name: `${file.name} #${i}`,
      blueprint: node.payload as Blueprint
    }))
  )
  .filter(({ blueprint }) => (blueprint.wires ?? []).length > 0)

describe('simulator over the corpus', () => {
  it('covers the station blueprints', () => {
    const names = blueprints.map((b) => b.name)
    expect(names).toContain('provider_station.txt #0')
    expect(names).toContain('requester_station.txt #0')
  })

  it.each(blueprints)(
    '$name: numbers networks as the report and runs deterministically',
    ({ blueprint }) => {
      const layout = layoutBlueprint(blueprint, lookup)
      const graph = compile(layout, lookup)
      const report = circuits(layout, lookup)
      expect(graph.networks).toHaveLength(report.networks.length)
      for (const n of graph.networks) {
        const shown = report.networks.find(
          (r) =>
            r.color === n.color &&
            r.wires.some((i) => {
              const w = layout.wires[i]!
              return (
                (w.a.entity === n.anchor.entity && w.a.connector === n.anchor.connector) ||
                (w.b.entity === n.anchor.entity && w.b.connector === n.anchor.connector)
              )
            })
        )
        expect(shown?.id).toBe(n.displayId)
      }
      const a = run(initialState(graph, 1), graph, 300)
      const b = run(initialState(graph, 1), graph, 300)
      expect(a).toEqual(b)
      expect(a.tick).toBe(300)
      // A wired constant combinator with values puts them on a network.
      const sends = graph.models.some(
        (m) =>
          m.logic.kind === 'constant' &&
          m.logic.out.size > 0 &&
          (m.output.red !== undefined || m.output.green !== undefined)
      )
      if (sends) expect(a.nets.some((v) => v.size > 0)).toBe(true)
    }
  )
})

describe('requester station with a scenario', () => {
  const blueprint = blueprints.find((b) => b.name === 'requester_station.txt #0')!.blueprint
  const stop = blueprint.entities!.find((e) => e.name === 'train-stop')!.entity_number
  const chests = blueprint
    .entities!.filter((e) => e.name === 'storage-chest')
    .map((e) => e.entity_number)

  /** The stop's red input after 100 ticks, with every chest holding `count` of the requested item. */
  function stopInput(count: number): Record<string, number> {
    const layout = layoutBlueprint(blueprint, lookup)
    const graph = compile(layout, lookup)
    // A parametrised blueprint: the requested item is the placeholder `parameter-0`.
    const parsed = parseScenario({
      version: 1,
      id: 'requester',
      name: 'Requester',
      seed: 0,
      sources: chests.map((entity) => ({
        target: { entity },
        reading: 'contents',
        track: {
          kind: 'constant',
          signals: [{ signal: { type: 'item', name: 'parameter-0' }, count }]
        }
      }))
    })
    if (!parsed.ok) throw new Error(parsed.message)
    const bound = bindScenario(parsed.scenario, graph)
    expect(bound.unbound).toEqual([])
    const state = run(initialState(graph), graph, 100, bound.inputs)
    const n = networkAt(graph, { entity: stop, connector: 1 })!
    return Object.fromEntries(
      [...state.nets[n]!].map(([id, value]) => [graph.signals.signal(id).name, value])
    )
  }

  it('asks for its maximum of trains at full priority while empty', () => {
    expect(stopInput(0)).toMatchObject({ 'up-arrow': 3, 'signal-P': 100 })
  })

  it('lowers the train limit and priority as the chests fill', () => {
    // The numbers come from the parameter formulas as saved (filled in when the game places the blueprint).
    expect(stopInput(1000)).toMatchObject({ 'up-arrow': -296, 'signal-P': -2900 })
  })
})

describe('provider station with two trains', () => {
  const blueprint = blueprints.find((b) => b.name === 'provider_station.txt #0')!.blueprint
  const stop = blueprint.entities!.find((e) => e.name === 'train-stop')!.entity_number
  const station = '[item=parameter-0]'
  const item = { type: 'item', name: 'parameter-0' }
  const virtual = (name: string): { type: string; name: string } => ({ type: 'virtual', name })

  it('holds the trains while the stop is off, then serves them one at a time', () => {
    const layout = layoutBlueprint(blueprint, lookup)
    const graph = compile(layout, lookup)
    // As saved, the station's circuit sends X = 1 (stop off) and no limit. From tick 50 an
    // injection cancels X and sets the limit (`up-arrow`) to 2.
    const parsed = parseScenario({
      version: 1,
      id: 'provider',
      name: 'Provider',
      seed: 0,
      injections: [
        {
          network: { entity: { entity: stop }, connector: 1 },
          track: {
            kind: 'keyframes',
            interpolate: 'hold',
            frames: [
              {
                tick: 50,
                signals: [
                  { signal: virtual('signal-X'), count: -1 },
                  { signal: virtual('up-arrow'), count: 2 }
                ]
              }
            ]
          }
        }
      ],
      trains: [
        { id: 11, cargo: [] },
        { id: 12, cargo: [] }
      ],
      arrivals: [
        {
          train: 11,
          station,
          tick: 20,
          travel: 30,
          leave: [
            { kind: 'item', condition: { first_signal: item, comparator: '≥', constant: 400 } }
          ],
          load: { perTick: [{ signal: item, count: 10 }] }
        },
        { train: 12, station, tick: 25, travel: 40, leave: [{ kind: 'time', ticks: 60 }] }
      ]
    })
    if (!parsed.ok) throw new Error(parsed.message)
    const bound = bindScenario(parsed.scenario, graph)
    expect(bound.unbound).toEqual([])
    const m = graph.modelOf.get(stop)!
    const T = graph.signals.find(virtual('signal-T'))!
    const C = graph.signals.find(virtual('signal-C'))!
    let state = initialState(graph)
    const trace: string[] = []
    let last = 'T=0 C=0 cargo=0'
    for (let t = 0; t < 300; t++) {
      state = step(state, graph, bound.inputs)
      for (const e of state.events) trace.push(`${e.tick} ${trainEventText(e)}`)
      const out = state.out[m]!
      const reads = `T=${out.get(T) ?? 0} C=${out.get(C) ?? 0} cargo=${out.get(graph.signals.find(item)!) ?? 0}`
      if (reads !== last) trace.push(`${state.tick} ${reads}`)
      last = reads
    }
    // The injection is on the network after tick 50, the stop decides in 51, the trains see it in 52.
    expect(trace).toEqual([
      `20 Train #11 held at ${station}: every stop is disabled`,
      `25 Train #12 held at ${station}: every stop is disabled`,
      `52 Train #11 set off to ${station}`,
      `52 Train #12 set off to ${station}`,
      '52 T=0 C=2 cargo=0',
      `82 Train #11 arrived at ${station}`,
      '82 T=11 C=2 cargo=0',
      '83 T=11 C=2 cargo=10',
      ...Array.from({ length: 39 }, (_, i) => `${84 + i} T=11 C=2 cargo=${(i + 2) * 10}`),
      // 400 at tick 122: the condition holds, the train leaves in 123.
      `123 Train #11 left at ${station}`,
      '123 T=0 C=1 cargo=0',
      // Train 12 waited: it moves in 10 ticks after the stop frees (`approach`) and stops 10 later (`entering`).
      `143 Train #12 arrived at ${station}`,
      '143 T=12 C=1 cargo=0',
      `204 Train #12 left at ${station}`,
      '204 T=0 C=0 cargo=0'
    ])
  })
})
