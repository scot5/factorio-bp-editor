import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { decode, encode, type BlueprintEnvelope } from '@core/codec'
import {
  addItem,
  connectWire,
  copySelection,
  cutEntities,
  deleteEntities,
  disconnectWire,
  emptyHistory,
  execute,
  freeIndex,
  mirrorEntities,
  moveItem,
  newItem,
  moveEntities,
  pasteEntities,
  placeEntity,
  removeItem,
  removeWires,
  railGridOrigin,
  replaceEntity,
  rotateEntities,
  setActiveIndex,
  setDescription,
  setControlBehavior,
  setIcons,
  setEntityProperty,
  setLabel,
  setModules,
  setQuality,
  setRecipe,
  setSnapping,
  undo,
  type Command,
  type StateCommand,
  type History
} from '@core/edit'
import { bookSlots, defaultPath, findAll, getNode, type Blueprint } from '@core/model'
import { fallbackPrototypeLookup as lookup, railGridOffset } from '@core/prototypes'
import { CORPUS_DIR, loadCorpus } from './corpus'

/**
 * Edits and their undo keep every corpus string lossless
 * (docs/spec/05-editing.md § Undo history, 02 § Round-trip guarantee).
 */

describe.each(loadCorpus())('$name', ({ text }) => {
  it('encodes to the original string again after edits are undone', () => {
    const start = decode(text)
    let envelope = start
    let history = emptyHistory()
    const paths = [[], [...defaultPath(start)]]
    for (const path of paths) {
      for (const command of [setLabel, setDescription]) {
        for (const value of ['Edited [item=iron-plate]', '']) {
          const result = execute(envelope, history, command, { path, text: value })
          if (!result.ok) throw new Error(result.message)
          envelope = result.envelope
          history = result.history
        }
      }
    }
    const bp = getNode(envelope, defaultPath(envelope))
    const count = bp?.kind === 'blueprint' ? ((bp.payload as Blueprint).entities?.length ?? 0) : 0
    const start0 = (): Blueprint => getNode(start, defaultPath(start))!.payload as Blueprint
    if (count > 0) {
      const sel = { path: [...defaultPath(start)], indexes: [...Array(count).keys()], lookup }
      const entities = (bp!.payload as Blueprint).entities!
      const first = entities[0]!
      const at = (types: string[]): number[] => {
        const i = entities.findIndex((e) => types.includes(lookup(e.name)?.type ?? ''))
        return i < 0 ? [] : [i]
      }
      // Inspector edits: a key removed from the middle and re-added on undo, quality, recipe, modules, raw JSON.
      const middleKey = Object.keys(first).find(
        (k) => !['entity_number', 'name', 'position'].includes(k)
      )
      const inspector: [Command<never>, object][] = [
        [setEntityProperty as Command<never>, { ...sel, key: 'bar', value: 3 }],
        [setQuality as Command<never>, { ...sel, quality: 'legendary', db: null }],
        [
          setControlBehavior as Command<never>,
          { ...sel, values: { circuit_enabled: true, read_contents: undefined }, label: 'Edit' }
        ],
        [replaceEntity as Command<never>, { path: sel.path, index: 0, entity: { ...first, x: 1 } }]
      ]
      if (middleKey)
        inspector.push([
          setEntityProperty as Command<never>,
          { ...sel, indexes: [0], key: middleKey, value: undefined }
        ])
      const machines = at(['assembling-machine'])
      if (machines.length)
        inspector.push([
          setRecipe as Command<never>,
          { ...sel, indexes: machines, recipe: undefined, db: null }
        ])
      const receivers = at(['assembling-machine', 'beacon', 'lab', 'mining-drill'])
      if (receivers.length)
        inspector.push([
          setModules as Command<never>,
          { ...sel, indexes: receivers, modules: [{ name: 'speed-module' }, null], db: null }
        ])
      // Wire edits: a new red wire (creating `wires` when absent), removing one, removing all of an entity's.
      const wires = (bp!.payload as Blueprint).wires ?? []
      const numbers = entities.map((e) => e.entity_number)
      const wiring: [Command<never>, object][] = []
      if (count > 1)
        wiring.push([
          connectWire as Command<never>,
          {
            path: sel.path,
            a: { entity: numbers[count - 1], connector: 1 },
            b: { entity: numbers[0], connector: 1 },
            db: null,
            lookup
          }
        ])
      const [w] = wires
      if (w)
        wiring.push(
          [
            disconnectWire as Command<never>,
            {
              path: sel.path,
              a: { entity: w[0], connector: w[1] },
              b: { entity: w[2], connector: w[3] }
            }
          ],
          [removeWires as Command<never>, { path: sel.path, entities: [w[2]] }]
        )
      const edits: [Command<never>, object][] = [
        ...inspector,
        ...wiring,
        [rotateEntities as Command<never>, { ...sel, turn: 'cw' }],
        [mirrorEntities as Command<never>, { ...sel, axis: 'horizontal' }],
        [moveEntities as Command<never>, { ...sel, dx: 2, dy: -2 }],
        [mirrorEntities as Command<never>, { ...sel, axis: 'vertical' }],
        [rotateEntities as Command<never>, { ...sel, turn: 'ccw' }],
        [deleteEntities as Command<never>, { ...sel, indexes: [0, count - 1] }],
        [
          pasteEntities as Command<never>,
          { ...sel, clip: copySelection(start0(), sel.indexes, lookup), offset: { x: 40, y: 0 } }
        ],
        [cutEntities as Command<never>, { ...sel, indexes: [0] }],
        [
          placeEntity as Command<never>,
          { ...sel, name: 'steel-chest', point: { x: 0, y: 0 }, direction: 0 }
        ],
        [
          placeEntity as Command<never>,
          { ...sel, name: 'straight-rail', point: { x: 9, y: 9 }, direction: 4 }
        ]
      ]
      for (const [command, args] of edits) {
        const result = execute(envelope, history, command, args as never)
        if (!result.ok) throw new Error(result.message)
        envelope = result.envelope
        history = result.history
      }
    }
    // Item and book edits: icons, snapping, adding, moving and removing slots, the active slot.
    const items: [Command<never> | StateCommand<never>, object][] = []
    for (const path of paths) {
      items.push(
        [setIcons as Command<never>, { path, icons: [undefined, { name: 'rail' }] }],
        [setIcons as Command<never>, { path, icons: [] }]
      )
      if (getNode(envelope, path)?.kind === 'blueprint')
        items.push([
          setSnapping as Command<never>,
          { path, grid: { x: 3, y: 5 }, absolute: true, offset: { x: 1, y: 2 } }
        ])
    }
    const root = getNode(envelope, [])!
    if (root.kind === 'blueprint_book') {
      const slots = bookSlots(root.payload)
      const free = freeIndex(root.payload)
      items.push(
        [
          addItem as StateCommand<never>,
          { path: [], index: free, kind: 'blueprint', item: newItem('blueprint', 1) }
        ],
        [setActiveIndex as Command<never>, { path: [], index: free }]
      )
      if (slots.length > 1) {
        items.push(
          [
            moveItem as StateCommand<never>,
            { from: [slots[0]!.index], to: [], index: slots[1]!.index }
          ],
          [removeItem as StateCommand<never>, { path: [slots.at(-1)!.index] }]
        )
      }
    }
    for (const [command, args] of items) {
      const result = execute(envelope, history, command, args as never)
      if (!result.ok) throw new Error(result.message)
      envelope = result.envelope
      history = result.history
    }
    for (let step = undo(envelope, history); step; step = undo(envelope, history)) {
      envelope = step.envelope
      history = step.history
    }
    expect(encode(envelope)).toBe(encode(start))
  })
})

/**
 * The elevated intersection is symmetric: a quarter turn maps every entity onto
 * one of the same kind, and a mirror maps the rails and supports onto
 * themselves. This is the oracle for the rail rules (05 § Rotate and mirror).
 */
describe('elevated_rail_intersection.txt', () => {
  const start = decode(readFileSync(join(CORPUS_DIR, 'elevated_rail_intersection.txt'), 'utf8'))
  const entities = (envelope: BlueprintEnvelope): Blueprint['entities'] & object =>
    (envelope['blueprint'] as unknown as Blueprint).entities ?? []
  const keys = (envelope: BlueprintEnvelope, filter: (name: string) => boolean): string[] =>
    entities(envelope)
      .filter((e) => filter(e.name))
      .map((e) => `${e.name}@${e.position.x},${e.position.y}:${e.direction ?? 0}`)
      .sort((a, b) => a.localeCompare(b))
  const apply = (command: Command<never>, args: object): BlueprintEnvelope => {
    const sel = { path: [], indexes: [...entities(start).keys()], lookup }
    const result = execute(start, emptyHistory() as History, command, { ...sel, ...args } as never)
    if (!result.ok) throw new Error(result.message)
    return result.envelope
  }

  it('maps onto itself when turned a quarter', () => {
    for (const turn of ['cw', 'ccw']) {
      const turned = apply(rotateEntities as Command<never>, { turn })
      expect(keys(turned, (n) => n !== 'roboport' && n !== 'big-electric-pole')).toEqual(
        keys(start, (n) => n !== 'roboport' && n !== 'big-electric-pole')
      )
    }
  })

  it('maps its rails and supports onto themselves when mirrored', () => {
    const rails = (n: string): boolean => /rail|support/.test(n) && !/signal/.test(n)
    for (const axis of ['horizontal', 'vertical']) {
      const mirrored = apply(mirrorEntities as Command<never>, { axis })
      expect(keys(mirrored, rails)).toEqual(keys(start, rails))
    }
  })
})

/**
 * Every rail piece of a blueprint sits on one rail grid: subtracting its
 * offset (`railGridOffset`) gives the same origin, which is also the one
 * `position-relative-to-grid` predicts for absolute snapping (05 § Place).
 */
describe.each(loadCorpus().filter((f) => f.category !== 'legacy'))(
  'rail grid: $name',
  ({ text }) => {
    it('puts all rail pieces on one grid', () => {
      for (const node of findAll(decode(text), 'blueprint')) {
        const bp = node.payload as Blueprint
        const origins = new Set<string>()
        for (const e of bp.entities ?? []) {
          const info = lookup(e.name)
          const offset = info ? railGridOffset(info.type, e.direction ?? 0) : undefined
          if (!offset) continue
          const mod2 = (v: number): number => ((v % 2) + 2) % 2
          origins.add(`${mod2(e.position.x - offset[0])},${mod2(e.position.y - offset[1])}`)
        }
        expect(origins.size).toBeLessThanOrEqual(1)
        if (origins.size === 1 && bp['absolute-snapping']) {
          const origin = railGridOrigin({ ...bp, entities: [] }, lookup)
          expect([...origins][0]).toBe(`${origin.x},${origin.y}`)
        }
      }
    })
  }
)

/**
 * Copying every entity and pasting the copy back where it came from gives the
 * same entities, wires, schedules and stock connections, renumbered 1..n
 * (05 § Copy and paste).
 */
describe.each(loadCorpus())('copy and paste: $name', ({ text }) => {
  it('pastes a copy of everything back as it was', () => {
    for (const node of findAll(decode(text), 'blueprint')) {
      const bp = node.payload as Blueprint
      const entities = bp.entities ?? []
      if (!entities.length) continue
      const clip = copySelection(bp, [...entities.keys()], lookup)
      const back = {
        x: entities[0]!.position.x - clip.entities![0]!.position.x,
        y: entities[0]!.position.y - clip.entities![0]!.position.y
      }
      const empty = { blueprint: { item: 'blueprint', version: 562954250027018 } }
      const result = execute(empty, emptyHistory(), pasteEntities, {
        path: [],
        clip,
        offset: back,
        lookup
      })
      if (!result.ok) throw new Error(result.message)
      const pasted = result.envelope['blueprint'] as unknown as Blueprint
      const number = new Map(entities.map((e, i) => [e.entity_number, i + 1]))
      const renumber = (n: unknown): unknown => number.get(n as number) ?? n
      expect(pasted.entities).toEqual(
        entities.map((e) => ({ ...e, entity_number: number.get(e.entity_number) }))
      )
      const wires = (bp.wires ?? []).map((w) => [renumber(w[0]), w[1], renumber(w[2]), w[3]])
      const key = (w: readonly unknown[]): string => {
        const [a, b] = [`${String(w[0])}/${String(w[1])}`, `${String(w[2])}/${String(w[3])}`]
        return [a, b].sort((x, y) => x.localeCompare(y)).join(' ')
      }
      const keys = (list: readonly (readonly unknown[])[]): string[] =>
        list.map(key).sort((x, y) => x.localeCompare(y))
      expect(keys(pasted.wires ?? [])).toEqual(keys(wires))
      expect((pasted['schedules'] as unknown[] | undefined)?.length ?? 0).toBe(
        (bp['schedules'] as unknown[] | undefined)?.length ?? 0
      )
      expect((pasted['stock_connections'] as unknown[] | undefined)?.length ?? 0).toBe(
        (bp['stock_connections'] as unknown[] | undefined)?.length ?? 0
      )
    }
  })
})
