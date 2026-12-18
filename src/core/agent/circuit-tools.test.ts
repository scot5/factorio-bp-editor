import { describe, expect, it } from 'vitest'
import { layoutBlueprint, type Blueprint, type BlueprintLayout } from '../model'
import type { PrototypeLookup } from '../prototypes'
import { CircuitToolRefused, explainNetworkTool, MAX_MEMBERS } from './circuit-tools'

const TYPES: Record<string, string> = {
  'constant-combinator': 'constant-combinator',
  'arithmetic-combinator': 'arithmetic-combinator',
  'small-lamp': 'lamp',
  'small-electric-pole': 'electric-pole',
  'iron-chest': 'container'
}
const lookup: PrototypeLookup = (name) =>
  TYPES[name] ? { type: TYPES[name], width: 1, height: 1 } : undefined

const A = { type: 'virtual', name: 'signal-A' }
const B = { type: 'virtual', name: 'signal-B' }

/** Entities numbered from 1 in a row; wires as `[a, connector, b, connector]`. */
function layoutOf(
  entities: ({ name: string } & Record<string, unknown>)[],
  wires: [number, number, number, number][]
): BlueprintLayout {
  const blueprint = {
    item: 'blueprint',
    version: 562954250027018,
    entities: entities.map((e, i) => ({
      entity_number: i + 1,
      position: { x: i * 2 + 0.5, y: 0.5 },
      ...e
    })),
    wires
  } as unknown as Blueprint
  return layoutBlueprint(blueprint, lookup)
}

// Constant (A = 5) -red-> arithmetic input; arithmetic output (A * 2 -> B) -green-> lamp (B > 4).
const circuit = layoutOf(
  [
    {
      name: 'constant-combinator',
      control_behavior: {
        sections: { sections: [{ index: 1, filters: [{ index: 1, ...A, count: 5 }] }] }
      }
    },
    {
      name: 'arithmetic-combinator',
      control_behavior: {
        arithmetic_conditions: {
          first_signal: A,
          second_constant: 2,
          operation: '*',
          output_signal: B
        }
      }
    },
    {
      name: 'small-lamp',
      control_behavior: {
        circuit_enabled: true,
        circuit_condition: { first_signal: B, comparator: '>', constant: 4 }
      }
    },
    { name: 'iron-chest' }
  ],
  [
    [1, 1, 2, 1],
    [2, 4, 3, 2]
  ]
)

describe('explain_network', () => {
  it('gives a combinator’s networks with the side wired and each member’s part', () => {
    const result = explainNetworkTool(circuit, lookup, 2) as {
      entity: { settings: string[] }
      networks: Record<string, unknown>[]
    }
    expect(result.entity.settings.length).toBeGreaterThan(0)
    expect(result.networks).toEqual([
      {
        color: 'red',
        id: 1,
        side: 'input',
        member_count: 2,
        members: [
          expect.objectContaining({
            entity_number: 1,
            name: 'constant-combinator',
            sides: ['input'],
            sends: ['[virtual-signal=signal-A]'],
            reads: false
          }),
          expect.objectContaining({ entity_number: 2, sides: ['input'], reads: true })
        ],
        signals: [{ signal: '[virtual-signal=signal-A]', count: 5, from: [1] }]
      },
      {
        color: 'green',
        id: 1,
        side: 'output',
        member_count: 2,
        members: [
          expect.objectContaining({
            entity_number: 2,
            sides: ['output'],
            sends: ['[virtual-signal=signal-B]'],
            reads: false
          }),
          expect.objectContaining({ entity_number: 3, name: 'small-lamp', reads: true })
        ],
        signals: [{ signal: '[virtual-signal=signal-B]', from: [2] }]
      }
    ])
  })

  it('gives other entities their settings and no sides', () => {
    const result = explainNetworkTool(circuit, lookup, 3) as {
      networks: { members: Record<string, unknown>[] }[]
    }
    expect(result.networks).toHaveLength(1)
    const lamp = result.networks[0]!.members.find((m) => m['entity_number'] === 3)!
    expect(lamp).not.toHaveProperty('sides')
    expect(lamp['settings']).toEqual([expect.stringContaining('[virtual-signal=signal-B] > 4')])
  })

  it('says when the entity is on no wire, and refuses an unknown one', () => {
    expect(explainNetworkTool(circuit, lookup, 4)).toMatchObject({
      networks: [],
      note: 'Not on a red or green wire.'
    })
    expect(() => explainNetworkTool(circuit, lookup, 99)).toThrow(CircuitToolRefused)
  })

  it('cuts a large network', () => {
    const count = MAX_MEMBERS + 5
    const poles = Array.from({ length: count }, () => ({ name: 'small-electric-pole' }))
    const wires = poles
      .slice(1)
      .map((_, i): [number, number, number, number] => [i + 1, 1, i + 2, 1])
    const result = explainNetworkTool(layoutOf(poles, wires), lookup, 1) as {
      networks: { member_count: number; members: unknown[]; truncated?: boolean }[]
    }
    expect(result.networks[0]).toMatchObject({ member_count: count, truncated: true })
    expect(result.networks[0]!.members).toHaveLength(MAX_MEMBERS)
  })
})
