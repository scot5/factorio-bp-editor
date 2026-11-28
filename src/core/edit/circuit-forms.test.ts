import { describe, expect, it } from 'vitest'
import { ENTITY_SIZES } from '../generated/entity-sizes'
import { circuitForm } from './circuit-forms'

const TYPES = [
  'inserter',
  'transport-belt',
  'splitter',
  'lamp',
  'train-stop',
  'assembling-machine',
  'logistic-container',
  'container',
  'accumulator',
  'rail-signal',
  'rail-chain-signal',
  'wall',
  'roboport',
  'programmable-speaker',
  'space-platform-hub',
  'agricultural-tower'
]

describe('circuitForm', () => {
  it('covers the wireable types', () => {
    for (const type of TYPES) expect(circuitForm(type), type).toBeDefined()
  })

  it('leaves combinators and unknown types to their own forms', () => {
    expect(circuitForm('decider-combinator')).toBeUndefined()
    expect(circuitForm('constant-combinator')).toBeUndefined()
    expect(circuitForm('constructor')).toBeUndefined()
    expect(circuitForm(undefined)).toBeUndefined()
  })

  it('names only real prototype types', () => {
    const real = new Set(Object.values(ENTITY_SIZES).map(([type]) => type))
    for (const type of TYPES) expect(real.has(type), type).toBe(true)
  })

  it('gives the generic on/off types both conditions', () => {
    const form = circuitForm('inserter')!
    expect(form.conditions.map((c) => c.flag)).toEqual([
      'circuit_enabled',
      'connect_to_logistic_network'
    ])
    expect(form.conditions.map((c) => c.fields.map((f) => f.key))).toEqual([
      ['circuit_condition'],
      ['logistic_condition']
    ])
  })

  it('uses the game defaults for switches and signals', () => {
    const chest = circuitForm('container')!
    expect(chest.toggles.find((t) => t.flag === 'read_contents')?.default).toBe(true)
    const tank = circuitForm('storage-tank')!
    expect(tank.toggles[0]!.signals![0]).toEqual({
      key: 'temperature_signal',
      label: 'Signal',
      default: 'fluid_temperature_signal'
    })
    expect(circuitForm('rail-chain-signal')!.toggles[0]!.signals).toHaveLength(4)
  })
})
