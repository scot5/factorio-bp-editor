import { describe, expect, it } from 'vitest'
import { ENTITY_SIZES } from '../generated/entity-sizes'
import { circuitForm, modeKeyValue, modeValue, type ModeSpec } from './circuit-forms'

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
  'agricultural-tower',
  'storage-tank',
  'mining-drill',
  'rocket-silo',
  'radar'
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

  const modeOf = (type: string, key: string): ModeSpec => {
    const form = circuitForm(type)!
    const mode = [...(form.modes ?? []), ...form.toggles.flatMap((t) => t.mode ?? [])].find(
      (m) => m.key === key
    )
    expect(mode, `${type} ${key}`).toBeDefined()
    return mode!
  }

  it('lists read modes with the defines values and API defaults', () => {
    const hand = modeOf('inserter', 'circuit_hand_read_mode')
    expect(hand.options.map((o) => [o.value, o.label])).toEqual([
      [1, 'Pulse'],
      [0, 'Hold']
    ])
    expect(hand.default).toBe(1)
    expect(
      modeOf('transport-belt', 'circuit_contents_read_mode').options.map((o) => o.value)
    ).toEqual([0, 1, 2])
    expect(modeOf('storage-tank', 'circuit_mode_of_operation').default).toBe(1)
    expect(modeOf('roboport', 'read_items_mode').default).toBe(1)
    expect(modeOf('rocket-silo', 'read_items_mode').default).toBe(1)
    expect(modeOf('mining-drill', 'circuit_resource_read_mode').always).toBe(true)
    const radar = modeOf('radar', 'mode')
    expect(radar.options[1]!.signals!.map((s) => s.key)).toEqual(['universe_channel'])
    const lamp = modeOf('lamp', 'color_mode')
    expect(lamp.options.map((o) => o.signals?.map((s) => s.key) ?? [])).toEqual([
      [],
      ['red_signal', 'green_signal', 'blue_signal'],
      ['rgb_signal']
    ])
  })

  it('reads and writes a mode value', () => {
    const tank = modeOf('storage-tank', 'circuit_mode_of_operation')
    expect(modeValue(tank, undefined)).toBe(1)
    expect(modeValue(tank, 2)).toBe(2)
    expect(modeValue(tank, 7)).toBe(1)
    expect(modeValue(tank, '0')).toBe(1)
    expect(modeKeyValue(tank, 1)).toBeUndefined()
    expect(modeKeyValue(tank, 0)).toBe(0)
    const belt = modeOf('transport-belt', 'circuit_contents_read_mode')
    expect(modeKeyValue(belt, 0)).toBe(0)
  })
})
