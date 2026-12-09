import { describe, expect, it } from 'vitest'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import { getNode } from '../model'
import {
  emptyHistory,
  execute,
  iconsOf,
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
