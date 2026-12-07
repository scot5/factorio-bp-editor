import { expect, it } from 'vitest'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import type { BlueprintEntity } from '../model'
import { fallbackPrototypeLookup } from '../prototypes'
import { materialise, type Instance } from '../subbp'
import { emptyHistory, execute } from './history'
import { syncInstances } from './subbp'

/**
 * The update's speed target (docs/spec/11-sub-blueprints.md § Updating an
 * instance): 100 instances of a 200-entity source in under a second. The
 * bound here is loose, for slow CI machines; it catches a quadratic pass.
 */

const lookup = fallbackPrototypeLookup
const SIZE = 200
const COUNT = 100

const source = (name: string): JsonObject => ({
  entities: Array.from({ length: SIZE }, (_, i) => ({
    entity_number: i + 1,
    name: i % 7 === 0 ? name : 'iron-chest',
    position: { x: (i % 20) + 0.5, y: Math.floor(i / 20) + 0.5 }
  })),
  wires: Array.from({ length: SIZE / 2 }, (_, i) => [i + 1, 1, i + 2, 1]),
  item: 'blueprint'
})

/** A parent holding COUNT placed copies of `blueprint`, built directly. */
function grid(blueprint: JsonObject): { envelope: BlueprintEnvelope; instances: Instance[] } {
  const entities: JsonObject[] = []
  const wires: number[][] = []
  const instances: Instance[] = []
  const hash = materialise({ title: 'S', blueprint }).hash
  for (let k = 0; k < COUNT; k++) {
    const offset = { x: (k % 10) * 30, y: Math.floor(k / 10) * 30 }
    const first = k * SIZE
    for (const e of blueprint['entities'] as unknown as BlueprintEntity[])
      entities.push({
        ...e,
        entity_number: first + e.entity_number,
        position: { x: e.position.x + offset.x, y: e.position.y + offset.y }
      } as unknown as JsonObject)
    for (const [a, ca, b, cb] of blueprint['wires'] as number[][])
      wires.push([first + a!, ca!, first + b!, cb!])
    instances.push({
      id: `i${k}`,
      source: 's',
      title: 'S',
      placement: { turns: 0, mirror: false, offset },
      members: (blueprint['entities'] as unknown as BlueprintEntity[]).map((e) => ({
        entity: first + e.entity_number,
        src: e.entity_number,
        name: e.name,
        at: e.position
      })),
      tiles: [],
      parameters: [],
      hash
    })
  }
  return {
    envelope: { blueprint: { entities, wires, item: 'blueprint' } as unknown as JsonObject },
    instances
  }
}

it(`updates ${COUNT} instances of a ${SIZE}-entity source quickly`, () => {
  const { envelope, instances } = grid(source('inserter'))
  const changed = materialise({ title: 'S', blueprint: source('fast-inserter') })
  const start = performance.now()
  const result = execute(
    envelope,
    emptyHistory(),
    syncInstances,
    {
      path: [],
      updates: instances.map((i) => ({ id: i.id, source: 's' })),
      sources: { s: { title: 'S', materialised: changed } },
      lookup
    },
    { links: { instances: { '': instances } } }
  )
  const ms = performance.now() - start
  if (!result.ok) throw new Error(result.message)
  const names = (result.envelope['blueprint'] as JsonObject)[
    'entities'
  ] as unknown as BlueprintEntity[]
  expect(names.filter((e) => e.name === 'fast-inserter')).toHaveLength(COUNT * Math.ceil(SIZE / 7))
  expect(result.envelope['blueprint']!['wires']).toEqual(envelope['blueprint']!['wires'])
  expect(ms).toBeLessThan(5_000)
})
