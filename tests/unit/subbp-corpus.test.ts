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

describe('parameters in the parent', () => {
  it('provider station filled in: the formulas go to the parent as they are, with a warning', () => {
    const base = byName('provider_station.txt')
    const m = materialise(
      {
        title: 'Provider',
        blueprint: base,
        variant: { values: [value(base, 0, { name: 'iron-plate' })] }
      },
      db
    )
    // The game computes the dependents: the slots keep their literals.
    expect(numberSlotValues(m.blueprint as JsonObject)).toEqual(numberSlotValues(base))
    const entries = (base['parameters'] as JsonObject[]).filter((e) => e['type'] === 'number')
    expect(m.parameters).toEqual(entries)
    expect(m.warnings).toEqual([
      "Provider: Priority Step reads parameter-0, which it fills in; in the parent the game reads the parent's parameter-0.",
      "Provider: Train Size reads parameter-0, which it fills in; in the parent the game reads the parent's parameter-0."
    ])
  })

  it('provider station without a value: every entry but the real signal, with its own names', () => {
    const base = byName('provider_station.txt')
    const m = materialise({ title: 'Provider', blueprint: base }, db)
    expect(m.parameters.map((p) => p['name'])).toEqual([
      'Provide',
      'Priority Step',
      'Train Limit',
      'Priority Decrease For Incoming Trains',
      'Train Size',
      'Enable Alarm (any positive)'
    ])
    expect(m.warnings).toEqual([])
    expect(m.hash).toBe(sourceHash(base))
  })

  it('quality assembler: shares parameter-0 with the parent, the ingredients follow it', () => {
    const base = byName('quality_assembler.txt')
    const m = materialise({ title: 'QA', blueprint: base }, db)
    // 7 id entries and 7 number entries (Max and 6 formulas).
    expect(m.parameters).toEqual(base['parameters'])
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
    expect(result.instance.parameters).toEqual([])
    const entries = out['parameters'] as JsonObject[]
    expect(entries).toHaveLength(14)
    expect(entries[0]).toEqual({ type: 'id', id: 'parameter-0' })
    expect(entries[1]).toMatchObject({ id: 'parameter-1', 'ingredient-of': 'parameter-0' })
    expect(result.warnings).toEqual([])
  })

  it('updated stations: a variant on parameter-1 with its own variables sits next to the other', () => {
    const provider = byName('updated_provider_station.txt')
    const requester = byName('updated_requester_station.txt')
    const all = parametersOf(requester)
    const variable = (
      name: string,
      to: string
    ): { key: ReturnType<typeof keyOf>; type: 'number'; variable: string } => ({
      key: keyOf(
        all.find((p) => p.variable === name)!,
        all
      ),
      type: 'number',
      variable: to
    })
    const sources = [
      materialise({ title: 'Provider', blueprint: provider }),
      materialise({
        title: 'Requester',
        blueprint: requester,
        variant: {
          values: [value(requester, 0, { name: 'parameter-1' })],
          variables: [variable('stack', 'r_stack'), variable('train', 'r_train')]
        }
      })
    ]
    let envelope: BlueprintEnvelope = emptyParent()
    let links: DocumentLinks = {}
    const warnings: string[] = []
    sources.forEach((m, k) => {
      const offset = offsetFor(m, { turns: 0, mirror: false }, envelope['blueprint'] as Blueprint)
      const r = execute(
        envelope,
        emptyHistory(),
        placeInstance,
        {
          id: `i${k}`,
          source: `s${k}`,
          title: k ? 'Requester' : 'Provider',
          materialised: m,
          placement: { turns: 0, mirror: false, offset: { x: offset.x + k * 60, y: offset.y } },
          lookup
        },
        { links }
      )
      if (!r.ok) throw new Error(r.message)
      ;({ envelope, links } = r)
      warnings.push(...r.warnings.filter((w) => w.includes('parameter') || w.includes('parent')))
    })
    expect(warnings).toEqual([])
    const entries = (envelope['blueprint'] as JsonObject)['parameters'] as JsonObject[]
    expect(entries.slice(0, 8)).toEqual(provider['parameters'])
    expect(
      entries.slice(8).map((e) => [e['name'], e['id'] ?? e['variable'], e['formula']])
    ).toEqual([
      ['Request', 'parameter-1', undefined],
      ['Base (Maximum) Priority', undefined, undefined],
      ['Stack Size', 'r_stack', 'p1_s'],
      ['Full Train', 'r_train', 'r_stack*160'],
      ['Request Maximum Items', undefined, 'r_train*3'],
      ['Priority Decrease', undefined, '-r_train/10']
    ])
    expect(() => encode(envelope)).not.toThrow()

    // Two of the same source share their entries: nothing is added twice.
    const again = execute(
      envelope,
      emptyHistory(),
      placeInstance,
      {
        id: 'i2',
        source: 's0',
        title: 'Provider',
        materialised: sources[0]!,
        placement: { turns: 0, mirror: false, offset: { x: 140, y: 0 } },
        lookup
      },
      { links }
    )
    if (!again.ok) throw new Error(again.message)
    expect((again.envelope['blueprint'] as JsonObject)['parameters']).toEqual(entries)
    expect(again.links.instances![2]!.entries).toEqual(links.instances![0]!.entries)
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
        updates: [{ id: 'i', source: 's' }],
        sources: { s: { title: 'T', materialised: m } },
        lookup
      },
      { links: doc.links }
    )
  const step = (doc: Doc, transform: InstanceTransform): Doc => {
    const members = new Set(doc.links.instances![0]!.members.map((mb) => mb.entity))
    const indexes = ((doc.envelope['blueprint'] as Blueprint).entities ?? []).flatMap((e, i) =>
      members.has(e.entity_number) ? [i] : []
    )
    const result = execute(
      doc.envelope,
      emptyHistory(),
      transformInstances,
      { indexes, lookup, transform },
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
        updates: [0, 1, 2].map((k) => ({ id: `i${k}`, source: `s${k}` })),
        sources: Object.fromEntries(next.map((m, k) => [`s${k}`, { title: 'P', materialised: m }])),
        lookup
      },
      { links }
    )
    if (!r.ok) throw new Error(r.message)
    const out = (r.envelope['blueprint'] as Blueprint).entities ?? []
    const byNumber = new Map(out.map((e) => [e.entity_number, e]))
    const instances = r.links.instances!
    const text = (k: number): string =>
      JSON.stringify(instances[k]!.members.map((mb) => byNumber.get(mb.entity)))
    expect(out.filter((e) => e.name === 'iron-chest')).toHaveLength(3)
    expect(text(1)).toContain('iron-plate')
    expect(text(1)).not.toContain('copper-plate')
    expect(text(2)).toContain('copper-plate')
    expect(text(0)).toContain('parameter-0')
    // Unchanged members kept their numbers.
    const before = links.instances!.map((i) => i.members.map((mb) => mb.entity))
    instances.forEach((i, k) =>
      expect(i.members.map((mb) => mb.entity).slice(0, -1)).toEqual(before[k])
    )
  })
})

describe('own parameters on the corpus stations (11 § Own parameters)', () => {
  const db = {
    items: { 'iron-plate': { stackSize: 100 }, coal: { stackSize: 50 } },
    recipes: {}
  } as unknown as PrototypeDb

  it('loads two items with one station, each with its own amounts, and updates to no change', () => {
    const base = byName('updated_provider_station.txt')
    const all = parametersOf(base)
    const item = (name: string): ParameterValue => ({
      key: keyOf(all[0]!, all),
      type: 'id',
      value: { name }
    })
    const materialised = materialise({ title: 'Provider', blueprint: base })
    const sources = { src: { title: 'Provider', materialised } }
    let envelope = emptyParent()
    let links: DocumentLinks = {}
    const step = (result: ExecuteResult): ExecuteResult & { ok: true } => {
      if (!result.ok) throw new Error(result.message)
      ;({ envelope, links } = result)
      return result
    }
    for (const [i, id] of ['iron', 'coal', 'asked'].entries())
      step(
        execute(
          envelope,
          emptyHistory(),
          placeInstance,
          {
            id,
            source: 'src',
            title: 'Provider',
            materialised,
            placement: { turns: 0, mirror: false, offset: { x: 0, y: i * 200 } },
            lookup
          },
          { links }
        )
      )
    const before = (envelope as { blueprint: JsonObject }).blueprint['parameters']
    const updates = [
      { id: 'iron', source: 'src', overrides: { values: [item('iron-plate')] } },
      { id: 'coal', source: 'src', overrides: { values: [item('coal')] } }
    ]
    const args = { sources, lookup, db }
    step(execute(envelope, emptyHistory(), syncInstances, { ...args, updates }, { links }))

    const blueprint = (envelope as { blueprint: JsonObject }).blueprint
    expect(blueprint['parameters']).toEqual(before)
    const entitiesOf = (id: string): JsonObject => {
      const numbers = new Set(
        links.instances!.find((i) => i.id === id)!.members.map((m) => m.entity)
      )
      const list = blueprint['entities'] as JsonObject[]
      return { entities: list.filter((e) => numbers.has(e['entity_number'] as number)) }
    }
    // Stack 10011, Wagon 100140 and Priority Increase 100116 in the source.
    const amounts = (id: string): Set<number> => new Set(numberSlotValues(entitiesOf(id)))
    const literals = [10011, 100140, 1001160, 100116]
    const used = literals.filter((n) => amounts('asked').has(n))
    expect(used.length).toBeGreaterThan(0)
    const worked = new Map([
      [10011, 1],
      [100140, 40],
      [1001160, 160],
      [100116, 16]
    ])
    for (const [id, stack] of [
      ['iron', 100],
      ['coal', 50]
    ] as const)
      for (const n of used) {
        expect(amounts(id).has(n)).toBe(false)
        expect(amounts(id).has(worked.get(n)! * stack)).toBe(true)
      }
    expect(JSON.stringify(entitiesOf('iron'))).not.toContain('parameter-0')
    expect(JSON.stringify(entitiesOf('asked'))).toContain('parameter-0')

    const again = step(
      execute(
        envelope,
        emptyHistory(),
        syncInstances,
        { ...args, updates: ['iron', 'coal', 'asked'].map((id) => ({ id, source: 'src' })) },
        { links }
      )
    )
    expect(again.changed).toBe(false)
  })
})
