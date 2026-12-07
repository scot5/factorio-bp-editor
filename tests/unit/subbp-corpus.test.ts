import { produce } from 'immer'
import { describe, expect, it } from 'vitest'
import { decode, encode, type BlueprintEnvelope, type JsonObject } from '@core/codec'
import {
  emptyHistory,
  execute,
  placeInstance,
  railGridOrigin,
  syncInstances,
  transformInstances,
  type DocumentLinks,
  type ExecuteResult,
  type InstanceTransform
} from '@core/edit'
import { migrate1to2 } from '@core/migrate'
import { findAll, type Blueprint } from '@core/model'
import { fallbackPrototypeLookup, type PrototypeDb } from '@core/prototypes'
import {
  materialise,
  orient,
  orientPoint,
  place,
  sourceHash,
  type Materialised,
  type Placement,
  type PlaceResult
} from '@core/subbp'
import { keyOf, numberSlotValues, parametersOf, type ParameterValue } from '@core/variants'
import { loadCorpus } from './corpus'

/** Sub-blueprints over the corpus (docs/spec/11-sub-blueprints.md § Testing). */

const lookup = fallbackPrototypeLookup

const blueprints = loadCorpus()
  .filter((f) => f.category !== 'legacy')
  .flatMap((file) =>
    findAll(migrate1to2(decode(file.text)).envelope, 'blueprint').map((node, i) => ({
      name: `${file.name} #${i}`,
      blueprint: node.payload
    }))
  )

const byName = (name: string): JsonObject =>
  blueprints.find((b) => b.name === `${name} #0`)!.blueprint

const VERSION = 562954250027018
const emptyParent = (): BlueprintEnvelope => ({
  blueprint: { item: 'blueprint', version: VERSION }
})

const mod2 = (v: number): number => ((v % 2) + 2) % 2

/** `base` moved by 0 or 1 so the source's rail grid lands on the parent's. */
function offsetFor(
  m: Materialised,
  placement: Omit<Placement, 'offset'>,
  target: Blueprint
): Placement['offset'] {
  const own = railGridOrigin(orient(m.blueprint, placement, lookup), lookup)
  const goal = railGridOrigin(target, lookup)
  return { x: 6 + mod2(goal.x - own.x - 6), y: -8 + mod2(goal.y - own.y + 8) }
}

function placed(
  m: Materialised,
  placement: Placement,
  into = emptyParent()
): { envelope: BlueprintEnvelope; result: PlaceResult; blueprint: Blueprint } {
  let result: PlaceResult | undefined
  const envelope = produce(into, (draft) => {
    result = place(draft, {
      path: [],
      materialised: m,
      placement,
      lookup,
      id: 'i',
      source: 's',
      title: 'T'
    })
  })
  return { envelope, result: result!, blueprint: envelope['blueprint'] as Blueprint }
}

function value(base: JsonObject, index: number, v: ParameterValue['value']): ParameterValue {
  const all = parametersOf(base)
  const parameter = all.find((p) => p.index === index)!
  return { key: keyOf(parameter, all), type: parameter.type, value: v } as ParameterValue
}

const db = {
  items: { 'iron-plate': { stackSize: 100 } },
  recipes: {},
  fluids: [],
  virtualSignals: [],
  qualities: { normal: { level: 0 } }
} as unknown as PrototypeDb

const ALL_ORIENTATIONS: Omit<Placement, 'offset'>[] = [false, true].flatMap((mirror) =>
  ([0, 1, 2, 3] as const).map((turns) => ({ turns, mirror }))
)

/**
 * Every turn and mirror for the first blueprints of a file; one (turned and
 * mirrored) for the rest of a big book and for huge blueprints, to keep the
 * suite fast.
 */
function orientationsFor(name: string, entities: number): Omit<Placement, 'offset'>[] {
  const index = Number(name.slice(name.lastIndexOf('#') + 1))
  return index < 3 && entities <= 1_000 ? ALL_ORIENTATIONS : [{ turns: 1, mirror: true }]
}

const count = (values: number[], n: number): number => values.filter((v) => v === n).length

describe('materialise and place every corpus blueprint', () => {
  for (const { name, blueprint } of blueprints) {
    const entities = (blueprint['entities'] as unknown[] | undefined)?.length ?? 0
    const tiles = (blueprint['tiles'] as unknown[] | undefined)?.length ?? 0
    if (!entities && !tiles) continue
    it(`${name}: turned and mirrored`, () => {
      const m = materialise({ title: 'T', blueprint })
      for (const { turns, mirror } of orientationsFor(name, entities)) {
        const offset = offsetFor(m, { turns, mirror }, emptyParent()['blueprint'] as Blueprint)
        const placement = { turns, mirror, offset }
        const { envelope, result, blueprint: out } = placed(m, placement)
        expect(out.entities?.length ?? 0).toBe(entities)
        expect(out.wires?.length ?? 0).toBe(m.blueprint.wires?.length ?? 0)
        expect(result.instance.tiles).toHaveLength(tiles)
        const byNumber = new Map((out.entities ?? []).map((e) => [e.entity_number, e]))
        let rigid = 0
        for (const member of result.instance.members) {
          const p = orientPoint(member.at, placement)
          const e = byNumber.get(member.entity)!
          expect(e.name).toBe(member.name)
          if (e.position.x === p.x + offset.x && e.position.y === p.y + offset.y) rigid++
        }
        // Every entity turns around the same point (rail pieces included).
        expect(rigid, `${turns} ${mirror}`).toBe(entities)
        if (turns === 1 && mirror) {
          const again = decode(encode(envelope))
          expect(again).toEqual(envelope)
        }
      }
    })
  }
})

describe('schedules and stock connections', () => {
  it('follow the new entity numbers', () => {
    const source = byName('train_with_schedule.txt')
    const m = materialise({ title: 'Train', blueprint: source })
    const parent: BlueprintEnvelope = {
      blueprint: {
        entities: [
          { entity_number: 1, name: 'iron-chest', position: { x: 50.5, y: 50.5 } },
          { entity_number: 2, name: 'iron-chest', position: { x: 51.5, y: 50.5 } }
        ],
        item: 'blueprint',
        version: VERSION
      }
    }
    const offset = offsetFor(m, { turns: 0, mirror: false }, parent['blueprint'] as Blueprint)
    const { blueprint: out, result } = placed(m, { turns: 0, mirror: false, offset }, parent)
    const numbers = new Map(result.instance.members.map((mb) => [mb.src, mb.entity]))
    const schedules = source['schedules'] as JsonObject[]
    expect((out['schedules'] as JsonObject[]).map((s) => s['locomotives'])).toEqual(
      schedules.map((s) => (s['locomotives'] as number[]).map((n) => numbers.get(n)))
    )
    const stock = out['stock_connections'] as JsonObject[]
    expect(stock.map((c) => c['stock'])).toEqual(
      (source['stock_connections'] as JsonObject[]).map((c) => numbers.get(c['stock'] as number))
    )
    expect(Math.min(...result.instance.members.map((mb) => mb.entity))).toBe(3)
  })
})

describe('dependent formulas', () => {
  it("provider station: Priority Step and Train Size follow Provide's stack size", () => {
    const base = byName('provider_station.txt')
    const before = numberSlotValues(base)
    const m = materialise(
      {
        title: 'Provider',
        blueprint: base,
        variant: { values: [value(base, 0, { name: 'iron-plate' })] }
      },
      db
    )
    const after = numberSlotValues(m.blueprint as JsonObject)
    expect(count(after, 800)).toBe(count(before, 8) + count(before, 800))
    expect(count(after, 7900)).toBe(count(before, 79) + count(before, 7900))
    expect(count(after, 8)).toBe(0)
    expect(m.warnings).toEqual([])
    expect(m.parameters).toEqual([])
  })

  it('requester station: named variables chain (Maximum = 4·ts)', () => {
    const base = byName('requester_station.txt')
    const before = numberSlotValues(base)
    const m = materialise(
      {
        title: 'Requester',
        blueprint: base,
        variant: { values: [value(base, 0, { name: 'iron-plate' })] }
      },
      db
    )
    const after = numberSlotValues(m.blueprint as JsonObject)
    expect(count(after, -800)).toBe(count(before, -8))
    expect(count(after, 8000)).toBe(count(before, 80))
    expect(count(after, 32000)).toBe(count(before, 320))
    expect(m.warnings).toEqual([])
  })

  it('provider station without a value: the placeholder is listed and formulas kept', () => {
    const base = byName('provider_station.txt')
    const m = materialise({ title: 'Provider', blueprint: base }, db)
    expect(m.parameters.map((p) => [p['name'], p['id']])).toEqual([
      ['Provider: Provide', 'parameter-0']
    ])
    expect(m.warnings).toEqual([
      'Provider: Priority Step uses the unset parameter Provide, kept at 8.',
      'Provider: Train Size uses the unset parameter Provide, kept at 79.'
    ])
    expect(m.hash).toBe(sourceHash(base))
  })

  it('quality assembler: ingredient placeholders stay parameters of the parent', () => {
    const base = byName('quality_assembler.txt')
    const m = materialise({ title: 'QA', blueprint: base }, db)
    expect(m.parameters).toHaveLength(7)
    expect(m.parameters[1]).toMatchObject({
      name: 'QA',
      id: 'parameter-1',
      'ingredient-of': 'parameter-0'
    })
    const into: BlueprintEnvelope = {
      blueprint: {
        item: 'blueprint',
        parameters: [{ type: 'id', id: 'parameter-0' }],
        version: VERSION
      }
    }
    const { blueprint: out, result } = placed(
      m,
      { turns: 0, mirror: false, offset: { x: 0, y: 0 } },
      into
    )
    expect(result.instance.parameters.at(0)).toEqual({ from: 'parameter-0', to: 'parameter-1' })
    const entries = out['parameters'] as JsonObject[]
    expect(entries).toHaveLength(8)
    expect(entries[2]).toMatchObject({ id: 'parameter-2', 'ingredient-of': 'parameter-1' })
    expect(result.warnings.some((w) => w.includes('no free parameter left'))).toBe(false)
  })
})

/** A corpus blueprint moved by whole even tiles, as a re-export from the game re-centres it. */
function recentred(blueprint: JsonObject, d: number): JsonObject {
  const out = JSON.parse(JSON.stringify(blueprint)) as JsonObject
  for (const key of ['entities', 'tiles']) {
    for (const item of (out[key] ?? []) as { position: { x: number; y: number } }[]) {
      item.position.x += d
      item.position.y += d
    }
  }
  return out
}

describe('sync every corpus blueprint', () => {
  interface Doc {
    envelope: BlueprintEnvelope
    links: DocumentLinks
  }
  const update = (doc: Doc, m: Materialised): ExecuteResult =>
    execute(
      doc.envelope,
      emptyHistory(),
      syncInstances,
      {
        path: [],
        updates: [{ id: 'i', source: 's' }],
        sources: { s: { title: 'T', materialised: m } },
        lookup
      },
      { links: doc.links }
    )
  const step = (doc: Doc, transform: InstanceTransform): Doc => {
    const members = new Set(doc.links.instances!['']![0]!.members.map((mb) => mb.entity))
    const indexes = ((doc.envelope['blueprint'] as Blueprint).entities ?? []).flatMap((e, i) =>
      members.has(e.entity_number) ? [i] : []
    )
    const result = execute(
      doc.envelope,
      emptyHistory(),
      transformInstances,
      { path: [], indexes, lookup, transform },
      { links: doc.links }
    )
    if (!result.ok) throw new Error(result.message)
    return result
  }

  for (const { name, blueprint } of blueprints) {
    const entities = (blueprint['entities'] as unknown[] | undefined)?.length ?? 0
    if (!entities || entities > 1_000 || !name.endsWith('#0')) continue
    it(`${name}: an unchanged or re-centred source keeps the parent as it is`, () => {
      const m = materialise({ title: 'T', blueprint })
      const parent = emptyParent()
      const turned = { turns: 1 as const, mirror: true }
      const offset = offsetFor(m, turned, parent['blueprint'] as Blueprint)
      const first = execute(parent, emptyHistory(), placeInstance, {
        path: [],
        id: 'i',
        source: 's',
        title: 'T',
        materialised: m,
        placement: { ...turned, offset },
        lookup
      })
      if (!first.ok) throw new Error(first.message)
      let doc: Doc = first
      const same = update(doc, m)
      expect(same).toMatchObject({ ok: true, changed: false })

      const moved = update(doc, materialise({ title: 'T', blueprint: recentred(blueprint, 4) }))
      if (!moved.ok) throw new Error(moved.message)
      expect(moved.envelope['blueprint']).toEqual(doc.envelope['blueprint'])

      doc = step(step(doc, { kind: 'rotate', turn: 'cw' }), { kind: 'mirror', axis: 'vertical' })
      const after = update(doc, m)
      expect(after).toMatchObject({ ok: true, changed: false })
    })
  }
})

describe('instances of a base and its variants', () => {
  it('updating the base updates each instance with its own values', () => {
    const base = byName('provider_station.txt')
    const variants = [
      undefined,
      { values: [value(base, 0, { name: 'iron-plate' })] },
      { values: [value(base, 0, { name: 'copper-plate' })] }
    ]
    const sources = (blueprint: JsonObject): Materialised[] =>
      variants.map((variant) =>
        materialise({ title: 'P', blueprint, ...(variant ? { variant } : {}) })
      )
    let envelope: BlueprintEnvelope = emptyParent()
    let links: DocumentLinks = {}
    sources(base).forEach((m, k) => {
      const offset = offsetFor(m, { turns: 0, mirror: false }, envelope['blueprint'] as Blueprint)
      const r = execute(
        envelope,
        emptyHistory(),
        placeInstance,
        {
          path: [],
          id: `i${k}`,
          source: `s${k}`,
          title: 'P',
          materialised: m,
          placement: { turns: 0, mirror: false, offset: { x: offset.x + k * 40, y: offset.y } },
          lookup
        },
        { links }
      )
      if (!r.ok) throw new Error(r.message)
      ;({ envelope, links } = r)
    })
    const changed = JSON.parse(JSON.stringify(base)) as JsonObject
    ;(changed['entities'] as JsonObject[]).push({
      entity_number: 9999,
      name: 'iron-chest',
      position: { x: 0.5, y: -30.5 }
    })
    const next = sources(changed)
    const r = execute(
      envelope,
      emptyHistory(),
      syncInstances,
      {
        path: [],
        updates: [0, 1, 2].map((k) => ({ id: `i${k}`, source: `s${k}` })),
        sources: Object.fromEntries(next.map((m, k) => [`s${k}`, { title: 'P', materialised: m }])),
        lookup
      },
      { links }
    )
    if (!r.ok) throw new Error(r.message)
    const out = (r.envelope['blueprint'] as Blueprint).entities ?? []
    const byNumber = new Map(out.map((e) => [e.entity_number, e]))
    const instances = r.links.instances!['']!
    const text = (k: number): string =>
      JSON.stringify(instances[k]!.members.map((mb) => byNumber.get(mb.entity)))
    expect(out.filter((e) => e.name === 'iron-chest')).toHaveLength(3)
    expect(text(1)).toContain('iron-plate')
    expect(text(1)).not.toContain('copper-plate')
    expect(text(2)).toContain('copper-plate')
    expect(text(0)).toContain('parameter-0')
    // Unchanged members kept their numbers.
    const before = links.instances!['']!.map((i) => i.members.map((mb) => mb.entity))
    instances.forEach((i, k) =>
      expect(i.members.map((mb) => mb.entity).slice(0, -1)).toEqual(before[k])
    )
  })
})
