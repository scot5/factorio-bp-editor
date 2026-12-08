import { describe, expect, it } from 'vitest'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import { bookSlots, getNode, type BookPath } from '../model'
import {
  addItem,
  emptyHistory,
  execute,
  freeIndex,
  iconsOf,
  moveItem,
  newItem,
  parentPath,
  pathAfterMove,
  removeItem,
  setActiveIndex,
  setDescription,
  setIcons,
  setLabel,
  setSnapping,
  snappingOf,
  undo,
  type Command,
  type DocumentLinks,
  type ExecuteResult,
  type StateCommand
} from '.'
import type { Instance } from '../subbp'

const V = 562954250027018

const bp = (label: string): JsonObject => ({
  icons: [{ signal: { name: 'iron-chest' }, index: 1 }],
  entities: [{ entity_number: 1, name: 'iron-chest', position: { x: 0.5, y: 0.5 } }],
  item: 'blueprint',
  label,
  version: V
})

/** Book: 0 = A, 1 = sub-book (0 = C), 3 = B; active 3. */
const book = (): BlueprintEnvelope => ({
  blueprint_book: {
    blueprints: [
      { blueprint: bp('A'), index: 0 },
      {
        blueprint_book: {
          blueprints: [{ blueprint: bp('C'), index: 0 }],
          item: 'blueprint-book',
          active_index: 0,
          version: V
        },
        index: 1
      },
      { blueprint: bp('B'), index: 3 }
    ],
    item: 'blueprint-book',
    label: 'Book',
    active_index: 3,
    version: V
  }
})

function ok(result: ExecuteResult): Extract<ExecuteResult, { ok: true }> {
  if (!result.ok) throw new Error(`unexpected rejection: ${result.message}`)
  return result
}

function run<A>(
  envelope: BlueprintEnvelope,
  command: Command<A> | StateCommand<A>,
  args: A,
  links?: DocumentLinks
): ExecuteResult {
  return execute(envelope, emptyHistory(), command, args, { activePath: [], links })
}

function labels(envelope: BlueprintEnvelope, path: BookPath = []): string[] {
  return bookSlots(getNode(envelope, path)!.payload).map(
    (s) => `${s.index}:${String(s.payload['label'] ?? s.kind)}`
  )
}

function rootBook(envelope: BlueprintEnvelope): JsonObject {
  return envelope['blueprint_book'] as JsonObject
}

describe('label and description key order', () => {
  it('puts a new label where the game writes it, per kind', () => {
    const env: BlueprintEnvelope = { blueprint: { icons: [], item: 'blueprint', version: V } }
    const out = ok(run(env, setLabel, { path: [], text: 'X' })).envelope
    expect(Object.keys(out['blueprint'] as JsonObject)).toEqual([
      'icons',
      'item',
      'label',
      'version'
    ])
    const desc = ok(run(out, setDescription, { path: [], text: 'D' })).envelope
    expect(Object.keys(desc['blueprint'] as JsonObject)).toEqual([
      'description',
      'icons',
      'item',
      'label',
      'version'
    ])
    const b = ok(run(book(), setDescription, { path: [], text: 'D' })).envelope
    expect(Object.keys(rootBook(b))).toEqual([
      'blueprints',
      'item',
      'label',
      'description',
      'active_index',
      'version'
    ])
  })
})

describe('setIcons', () => {
  it('writes icons as the game does and keeps unchanged ones', () => {
    const env = book()
    const out = ok(
      run(env, setIcons, {
        path: [],
        icons: [undefined, { name: 'rail' }, { type: 'virtual', name: 'signal-A' }]
      })
    ).envelope
    expect(rootBook(out)['icons']).toEqual([
      { signal: { name: 'rail' }, index: 2 },
      { signal: { type: 'virtual', name: 'signal-A' }, index: 3 }
    ])
    expect(Object.keys(rootBook(out))).toEqual([
      'blueprints',
      'item',
      'label',
      'icons',
      'active_index',
      'version'
    ])
    const a = getNode(env, [0])!
    const kept = ok(
      run(env, setIcons, { path: [0], icons: [{ name: 'iron-chest' }, { name: 'rail' }] })
    )
    const icons = getNode(kept.envelope, [0])!.payload['icons'] as JsonObject[]
    expect(icons[0]).toBe((a.payload['icons'] as JsonObject[])[0])
    expect(iconsOf(getNode(kept.envelope, [0])!).map((s) => s?.name)).toEqual([
      'iron-chest',
      'rail',
      undefined,
      undefined
    ])
  })

  it('removes the key when no icon is left, and undo restores it in place', () => {
    const env = book()
    const r = ok(run(env, setIcons, { path: [0], icons: [] }))
    expect(getNode(r.envelope, [0])!.payload).not.toHaveProperty('icons')
    const back = undo(r.envelope, r.history)!
    expect(Object.keys(getNode(back.envelope, [0])!.payload)).toEqual(Object.keys(bp('A')))
  })

  it('writes planner icons into settings', () => {
    const env: BlueprintEnvelope = {
      upgrade_planner: { settings: { mappers: [] }, item: 'upgrade-planner', version: V }
    }
    const out = ok(run(env, setIcons, { path: [], icons: [{ name: 'rail' }] })).envelope
    expect(out['upgrade_planner']).toEqual({
      settings: { mappers: [], icons: [{ signal: { name: 'rail' }, index: 1 }] },
      item: 'upgrade-planner',
      version: V
    })
    expect(iconsOf(getNode(out, [])!)[0]).toEqual({ name: 'rail' })
  })
})

describe('setSnapping', () => {
  const plain = (): BlueprintEnvelope => ({ blueprint: bp('S') })
  it('writes grid keys before icons and removes them again', () => {
    const on = ok(
      run(plain(), setSnapping, {
        path: [],
        grid: { x: 4, y: 2 },
        absolute: true,
        offset: { x: 1, y: 0 }
      })
    ).envelope
    const p = on['blueprint'] as JsonObject
    expect(Object.keys(p).slice(0, 4)).toEqual([
      'snap-to-grid',
      'absolute-snapping',
      'position-relative-to-grid',
      'icons'
    ])
    expect(snappingOf(p)).toEqual({ grid: { x: 4, y: 2 }, absolute: true, offset: { x: 1, y: 0 } })

    const relative = ok(
      run(on, setSnapping, {
        path: [],
        grid: { x: 4, y: 2 },
        absolute: false,
        offset: { x: 1, y: 0 }
      })
    ).envelope
    expect(Object.keys(relative['blueprint'] as JsonObject)[1]).toBe('icons')

    const off = ok(
      run(on, setSnapping, { path: [], grid: null, absolute: true, offset: { x: 1, y: 0 } })
    ).envelope
    expect(off).toEqual(plain())
  })

  it('drops a zero offset and changes nothing when the settings match', () => {
    const on = ok(
      run(plain(), setSnapping, {
        path: [],
        grid: { x: 2, y: 2 },
        absolute: true,
        offset: { x: 0, y: 0 }
      })
    ).envelope
    expect(on['blueprint']).not.toHaveProperty('position-relative-to-grid')
    const same = ok(
      run(on, setSnapping, {
        path: [],
        grid: { x: 2, y: 2 },
        absolute: true,
        offset: { x: 0, y: 0 }
      })
    )
    expect(same.changed).toBe(false)
  })

  it('rejects non-blueprints', () => {
    expect(
      run(book(), setSnapping, { path: [], grid: null, absolute: false, offset: { x: 0, y: 0 } }).ok
    ).toBe(false)
  })
})

describe('book slots', () => {
  it('finds free indexes and parents', () => {
    const b = rootBook(book())
    expect(freeIndex(b)).toBe(2)
    expect(freeIndex(b, 3)).toBe(4)
    expect(parentPath([1, 0])).toEqual([1])
    expect(parentPath([])).toBeUndefined()
  })

  it('adds items in index order as the game writes slots', () => {
    const env = book()
    const out = ok(
      run(env, addItem, { path: [], index: 2, kind: 'blueprint', item: newItem('blueprint', V) })
    ).envelope
    expect(labels(out)).toEqual(['0:A', '1:blueprint_book', '2:blueprint', '3:B'])
    const slots = rootBook(out)['blueprints'] as JsonObject[]
    expect(slots[2]).toEqual({ blueprint: { item: 'blueprint', version: V }, index: 2 })
    expect(run(env, addItem, { path: [], index: 3, kind: 'blueprint', item: bp('X') }).ok).toBe(
      false
    )
    expect(run(env, addItem, { path: [0], index: 0, kind: 'blueprint', item: bp('X') }).ok).toBe(
      false
    )
  })

  it('makes new items of every kind', () => {
    expect(newItem('blueprint_book', V)).toEqual({
      blueprints: [],
      item: 'blueprint-book',
      active_index: 0,
      version: V
    })
    expect(newItem('deconstruction_planner', V)).toEqual({
      settings: {},
      item: 'deconstruction-planner',
      version: V
    })
  })

  it('removes an item, and undo puts it back in place', () => {
    const env = book()
    const r = ok(run(env, removeItem, { path: [1] }))
    expect(labels(r.envelope)).toEqual(['0:A', '3:B'])
    expect(undo(r.envelope, r.history)!.envelope).toEqual(env)
    expect(run(env, removeItem, { path: [] }).ok).toBe(false)
    expect(run(env, removeItem, { path: [7] }).ok).toBe(false)
  })

  it('moves to an empty slot and lets active_index follow', () => {
    const out = ok(run(book(), moveItem, { from: [3], to: [], index: 2 })).envelope
    expect(labels(out)).toEqual(['0:A', '1:blueprint_book', '2:B'])
    expect(rootBook(out)['active_index']).toBe(2)
  })

  it('swaps with an occupied slot in the same book', () => {
    const env = book()
    const out = ok(run(env, moveItem, { from: [0], to: [], index: 3 })).envelope
    expect(labels(out)).toEqual(['0:B', '1:blueprint_book', '3:A'])
    expect(rootBook(out)['active_index']).toBe(0)
    const slots = rootBook(out)['blueprints'] as JsonObject[]
    expect(slots.map((s) => s['index'])).toEqual([0, 1, 3])
    expect(Object.keys(slots[0]!)).toEqual(['blueprint', 'index'])
  })

  it('moves into another book and out of it', () => {
    const env = book()
    const into = ok(run(env, moveItem, { from: [0], to: [1], index: 1 })).envelope
    expect(labels(into)).toEqual(['1:blueprint_book', '3:B'])
    expect(labels(into, [1])).toEqual(['0:C', '1:A'])
    const out = ok(run(into, moveItem, { from: [1, 0], to: [], index: 5 })).envelope
    expect(labels(out)).toEqual(['1:blueprint_book', '3:B', '5:C'])
    expect(run(env, moveItem, { from: [0], to: [1], index: 0 }).ok).toBe(false)
  })

  it('refuses to move a book into itself or the root', () => {
    const env = book()
    expect(run(env, moveItem, { from: [1], to: [1], index: 4 }).ok).toBe(false)
    expect(run(env, moveItem, { from: [], to: [1], index: 4 }).ok).toBe(false)
    expect(run(env, moveItem, { from: [0], to: [], index: -1 }).ok).toBe(false)
  })

  it('follows paths through a move', () => {
    const env = book()
    expect(pathAfterMove(env, { from: [0], to: [], index: 3 }, [0])).toEqual([3])
    expect(pathAfterMove(env, { from: [0], to: [], index: 3 }, [3])).toEqual([0])
    expect(pathAfterMove(env, { from: [1], to: [], index: 2 }, [1, 0])).toEqual([2, 0])
    expect(pathAfterMove(env, { from: [0], to: [1], index: 1 }, [3])).toEqual([3])
    expect(pathAfterMove(env, { from: [0], to: [], index: 2 }, [2])).toEqual([2])
  })

  it('sets the active index', () => {
    const out = ok(run(book(), setActiveIndex, { path: [], index: 0 })).envelope
    expect(rootBook(out)['active_index']).toBe(0)
    expect(run(book(), setActiveIndex, { path: [0], index: 0 }).ok).toBe(false)
    const noKey: BlueprintEnvelope = {
      blueprint_book: { blueprints: [], item: 'blueprint-book', label: 'L', version: V }
    }
    const added = ok(run(noKey, setActiveIndex, { path: [], index: 0 })).envelope
    expect(Object.keys(rootBook(added))).toEqual([
      'blueprints',
      'item',
      'label',
      'active_index',
      'version'
    ])
  })
})

describe('book commands keep sub-blueprint links with their blueprint (11 § Instance)', () => {
  const instance = (id: string): Instance => ({
    id,
    source: '00000000-0000-0000-0000-000000000001',
    title: id,
    placement: { turns: 0, mirror: false, offset: { x: 0, y: 0 } },
    members: [{ entity: 1, src: 1, name: 'iron-chest', at: { x: 0.5, y: 0.5 } }],
    tiles: [],
    parameters: [],
    hash: 'h'
  })
  // A at 0, C at 1/0, B at 3.
  const links = (): DocumentLinks => ({
    instances: { '0': [instance('a')], '1/0': [instance('c')], '3': [instance('b')] }
  })
  const keys = (result: ExecuteResult): Record<string, string> =>
    Object.fromEntries(
      Object.entries(ok(result).links.instances ?? {}).map(([k, list]) => [k, list[0]!.id])
    )

  it('moves the links of a reordered item, and of the item it swapped with', () => {
    expect(keys(run(book(), moveItem, { from: [0], to: [], index: 3 }, links()))).toEqual({
      '3': 'a',
      '1/0': 'c',
      '0': 'b'
    })
  })

  it('moves the links inside a book that moves into another slot', () => {
    expect(keys(run(book(), moveItem, { from: [1], to: [], index: 5 }, links()))).toEqual({
      '0': 'a',
      '5/0': 'c',
      '3': 'b'
    })
    expect(keys(run(book(), moveItem, { from: [3], to: [1], index: 2 }, links()))).toEqual({
      '0': 'a',
      '1/0': 'c',
      '1/2': 'b'
    })
  })

  it('lets moved links win over stale links of the slot they land on', () => {
    const stale = { instances: { '0': [instance('a')], '2': [instance('stale')] } }
    expect(keys(run(book(), moveItem, { from: [0], to: [], index: 2 }, stale))).toEqual({
      '2': 'a'
    })
  })

  it('drops the links of a removed item and of everything inside it', () => {
    expect(keys(run(book(), removeItem, { path: [1] }, links()))).toEqual({ '0': 'a', '3': 'b' })
    const all = ok(run(book(), removeItem, { path: [0] }, { instances: { '0': [instance('a')] } }))
    expect(all.links).toEqual({})
  })

  it('adds an item without links, and undo brings moved links back', () => {
    const added = run(
      book(),
      addItem,
      { path: [], index: 2, kind: 'blueprint', item: bp('X') },
      links()
    )
    expect(keys(added)).toEqual({ '0': 'a', '1/0': 'c', '3': 'b' })
    const moved = ok(run(book(), moveItem, { from: [0], to: [], index: 3 }, links()))
    const back = undo(moved.envelope, moved.history, moved.links)!
    expect(back.links).toEqual(links())
  })
})
