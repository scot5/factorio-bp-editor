import { describe, expect, it } from 'vitest'
import { circuits } from '@core/analysis'
import { decode } from '@core/codec'
import { migrate1to2 } from '@core/migrate'
import { findAll, layoutBlueprint, type Blueprint } from '@core/model'
import { fallbackPrototypeLookup } from '@core/prototypes'
import { compile, initialState, run } from '@core/sim'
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
