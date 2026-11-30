import { describe, expect, it } from 'vitest'
import { circuits } from '../analysis/circuits'
import { layoutBlueprint, type Blueprint } from '../model'
import { WireConnectorId } from '../model/wires'
import { compile, networkAt, type CircuitGraph } from './graph'
import { CircuitBuilder, sig, testLookup } from './test-circuits'

const A = sig('A')

const compiled = (bp: Blueprint): CircuitGraph =>
  compile(layoutBlueprint(bp, testLookup), testLookup)

describe('compile', () => {
  it('gives combinators separate input and output networks', () => {
    const b = new CircuitBuilder()
    const k = b.constant([[A, 1]])
    const d = b.arithmetic({ first_signal: A, output_signal: A })
    const e = b.arithmetic({ first_signal: A, output_signal: A })
    b.wire('red', k, 'in', d, 'in').wire('red', d, 'out', e, 'in').wire('green', d, 'out', e, 'in')
    const g = compiled(b.blueprint())
    const md = g.models[g.modelOf.get(d)!]!
    const mk = g.models[g.modelOf.get(k)!]!
    expect(mk.input).toEqual({})
    expect(mk.output.red).toBe(md.input.red)
    expect(md.output.red).not.toBe(md.input.red)
    expect(md.output.green).toBeDefined()
    expect(md.input.green).toBeUndefined()
    expect(g.networks[md.input.red!]).toMatchObject({
      color: 'red',
      anchor: { entity: k, connector: WireConnectorId.CircuitRed },
      writers: [g.modelOf.get(k)],
      readers: [g.modelOf.get(d)]
    })
    expect(networkAt(g, { entity: e, connector: WireConnectorId.CircuitGreen })).toBe(
      md.output.green
    )
  })

  it('anchors a network on its lowest end', () => {
    const b = new CircuitBuilder()
    b.add('small-electric-pole')
    const k = b.constant([[A, 1]])
    const d = b.arithmetic({ first_signal: A, output_signal: A })
    b.wire('red', d, 'in', 1, 'in').wire('red', 1, 'in', k, 'in')
    const g = compiled(b.blueprint())
    expect(g.networks.map((n) => n.anchor)).toEqual([{ entity: 1, connector: 1 }])
  })

  it('numbers networks as the circuit report does', () => {
    const b = new CircuitBuilder()
    const ks = [b.constant([[A, 1]]), b.constant([[A, 1]]), b.constant([[A, 1]])]
    const d = b.decider({ conditions: [], outputs: [] })
    b.wire('green', ks[0]!, 'in', d, 'in')
    b.wire('red', ks[1]!, 'in', d, 'out').wire('red', ks[2]!, 'in', d, 'out')
    b.wire('red', ks[0]!, 'in', d, 'in')
    const bp = b.blueprint()
    const layout = layoutBlueprint(bp, testLookup)
    const g = compile(layout, testLookup)
    const report = circuits(layout, testLookup)
    for (const n of g.networks) {
      const wire =
        layout.wires.find(
          (w) =>
            w.color === n.color &&
            w.a.entity === n.anchor.entity &&
            w.a.connector === n.anchor.connector
        ) ??
        layout.wires.find(
          (w) =>
            w.color === n.color &&
            w.b.entity === n.anchor.entity &&
            w.b.connector === n.anchor.connector
        )!
      const shown = report.networks.find((r) => r.color === n.color && r.wires.includes(wire.index))
      expect(shown?.id).toBe(n.displayId)
    }
    expect(g.networks.map((n) => `${n.color}${n.displayId}`)).toEqual(['red1', 'red2', 'green1'])
  })

  it('lists wired entities it does not simulate', () => {
    const b = new CircuitBuilder()
    const k = b.constant([[A, 1]])
    // "Set research" is not modelled.
    const chest = b.add('lab', { control_behavior: { set_research: true } })
    const pole = b.add('small-electric-pole')
    const modded = b.add('modded-thing')
    const unwired = b.add('small-lamp', { control_behavior: { circuit_enabled: true } })
    b.wire('red', k, 'in', chest, 'in')
      .wire('red', k, 'in', pole, 'in')
      .wire('red', k, 'in', modded, 'in')
    const bp = b.blueprint()
    bp.wires!.push([k, 9, pole, 9])
    const g = compiled(bp)
    expect(g.notSimulated).toEqual([
      { entity: chest, name: 'lab', reason: 'unsupported-type' },
      { entity: modded, name: 'modded-thing', reason: 'unknown-prototype' }
    ])
    expect(g.modelOf.has(unwired)).toBe(false)
    expect(g.ignoredWires).toEqual([3])
    // The three red wires share one network; the unknown connector has none.
    expect(g.wireNets).toEqual([0, 0, 0, -1])
  })

  it('compiles unwired combinators and orders models by entity_number', () => {
    const b = new CircuitBuilder()
    b.constant([[A, 1]])
    b.arithmetic({})
    const bp = b.blueprint()
    bp.entities!.reverse()
    const g = compiled(bp)
    expect(g.models.map((m) => m.entity)).toEqual([1, 2])
    expect(g.networks).toEqual([])
  })

  it('shares a signal table across compiles', () => {
    const b = new CircuitBuilder()
    b.constant([[A, 1]])
    const first = compiled(b.blueprint())
    const again = compile(layoutBlueprint(b.blueprint(), testLookup), testLookup, {
      signals: first.signals
    })
    expect(again.signals).toBe(first.signals)
    expect(again.models[0]!.logic).toEqual(first.models[0]!.logic)
  })
})
