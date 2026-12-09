import { beforeEach, describe, expect, it, vi } from 'vitest'
import { decode, encode, rootPayload, type BlueprintEnvelope } from '@core/codec'
import { emptyHistory, execute, placeInstance, readHistoryFile, type HistoryFile } from '@core/edit'
import type { LibraryEntry } from '@core/library'
import { materialise, sourcesOf, type Instance } from '@core/subbp'
import { useAssets } from './assets'
import { useDocuments } from './documents'
import { useLibrary } from './library'
import { useSourceChecks } from './subbp-sources'
import {
  checkPropagation,
  propagationRows,
  runPropagation,
  type RowCheck,
  type RowOutcome
} from './subbp-propagate'

/**
 * Propagation on save (docs/spec/11-sub-blueprints.md § Propagation on save):
 * Unloader → Station → Grid, against an in-memory library.
 */

const UNLOADER = '00000000-0000-4000-8000-000000000001'
const STATION = '00000000-0000-4000-8000-000000000002'
const GRID = '00000000-0000-4000-8000-000000000003'

interface Stored {
  entry: LibraryEntry
  string: string
  history: HistoryFile | null
  links: Record<string, Instance[]> | null
}

const library = new Map<string, Stored>()
let clock = 0

const index = (): { version: 1; folders: []; entries: LibraryEntry[] } => ({
  version: 1,
  folders: [],
  entries: [...library.values()].map((s) => s.entry)
})

const list = vi.fn(() => Promise.resolve({ ok: true, value: index() }))
const read = vi.fn((id: string) => {
  const s = library.get(id)
  return Promise.resolve(
    s
      ? {
          ok: true,
          value: { string: s.string, history: readHistoryFile(s.history), links: s.links }
        }
      : { ok: false, message: 'That library entry no longer exists.' }
  )
})
const update = vi.fn(
  (id: string, data: { string: string; history?: HistoryFile; links?: Stored['links'] }) => {
    const s = library.get(id)!
    s.string = data.string
    s.history = data.history ?? null
    s.links = data.links ?? null
    s.entry = { ...s.entry, updatedAt: String(++clock), uses: sourcesOf(data.links ?? {}) }
    return Promise.resolve({ ok: true, value: s.entry })
  }
)
const readVariant = vi.fn()
const ok = (): Promise<{ ok: true; value: null }> => Promise.resolve({ ok: true, value: null })
vi.stubGlobal('window', {
  api: {
    library: {
      list,
      read,
      readVariant,
      update,
      writeChat: ok,
      writeSim: ok,
      readChat: ok,
      takeConversion: ok
    }
  }
})

const chests = (n: number): BlueprintEnvelope => ({
  blueprint: {
    item: 'blueprint',
    entities: Array.from({ length: n }, (_, i) => ({
      entity_number: i + 1,
      name: 'iron-chest',
      position: { x: i + 0.5, y: 0.5 }
    })),
    version: 1
  }
})

/** A blueprint holding one instance of `source`. */
function holding(source: string, title: string, content: BlueprintEnvelope): Partial<Stored> {
  if (!('blueprint' in content)) throw new Error('not a blueprint')
  const result = execute(
    { blueprint: { item: 'blueprint', version: 1 } },
    emptyHistory(),
    placeInstance,
    {
      path: [],
      id: `in-${title}`,
      source,
      title,
      materialised: materialise({ title, blueprint: content.blueprint }),
      placement: { turns: 0, mirror: false, offset: { x: 0, y: 0 } },
      lookup: useAssets.getState().lookup
    }
  )
  if (!result.ok) throw new Error(result.message)
  return { string: encode(result.envelope), links: result.links.instances ?? null }
}

function store(id: string, title: string, more: Partial<Stored>): void {
  library.set(id, {
    entry: {
      id,
      title,
      kind: 'blueprint',
      folder: null,
      createdAt: '',
      updatedAt: String(++clock),
      uses: sourcesOf(more.links ?? {})
    },
    string: '',
    history: null,
    links: null,
    ...more
  })
}

const entitiesIn = (envelope: BlueprintEnvelope): number => {
  const entities = rootPayload(envelope)['entities']
  return Array.isArray(entities) ? entities.length : 0
}

/** Entities in an entry's saved string. */
const entityCount = (id: string): number => entitiesIn(decode(library.get(id)!.string))

/** Entities in an entry's open tab. */
const tabCount = (id: string): number =>
  entitiesIn(docs().documents.find((d) => d.libraryId === id)!.envelope)

/** The unloader is saved with a third chest. */
async function saveUnloader(): Promise<void> {
  await update(UNLOADER, { string: encode(chests(3)) })
  await useLibrary.getState().refresh()
}

async function check(): Promise<Record<string, RowCheck>> {
  const out: Record<string, RowCheck> = {}
  await checkPropagation(UNLOADER, propagationRows(UNLOADER), (id, c) => (out[id] = c))
  return out
}

async function run(ticked = [STATION, GRID]): Promise<Record<string, RowOutcome>> {
  const out: Record<string, RowOutcome> = {}
  await runPropagation(UNLOADER, propagationRows(UNLOADER), new Set(ticked), (id, o) => {
    out[id] = o
  })
  return out
}

const docs = (): ReturnType<typeof useDocuments.getState> => useDocuments.getState()

/** Opens an entry in a tab as its library string, with or without unsaved changes. */
function open(id: string, dirty = false): void {
  const s = library.get(id)!
  expect(docs().openLibraryEntry(id, s.string, null, s.links)).toEqual({ ok: true })
  if (dirty)
    useDocuments.setState((state) => {
      state.documents.find((d) => d.libraryId === id)!.history.cleanId = -1
    })
}

beforeEach(async () => {
  for (const d of docs().documents) docs().closeDocument(d.id)
  useSourceChecks.setState({ checked: {} })
  library.clear()
  update.mockClear()
  store(UNLOADER, 'Unloader', { string: encode(chests(2)) })
  store(STATION, 'Station', holding(UNLOADER, 'Unloader', chests(2)))
  store(GRID, 'Grid', holding(STATION, 'Station', chests(2)))
  await useLibrary.getState().refresh()
})

describe('propagation on save', () => {
  it('lists the users in update order', () => {
    expect(propagationRows(UNLOADER)).toEqual([
      { id: STATION, title: 'Station', after: [] },
      { id: GRID, title: 'Grid', after: [STATION] }
    ])
    expect(propagationRows(GRID)).toEqual([])
  })

  it('works out the whole chain in memory without saving', async () => {
    await saveUnloader()
    const checks = await check()
    expect(checks[STATION]).toEqual({
      kind: 'ready',
      count: 1,
      changes: { added: 1, changed: 0, removed: 0, wires: 0, tiles: 0 },
      warnings: [],
      unsaved: false
    })
    // The grid sees the station as it will be after its update.
    expect(checks[GRID]).toMatchObject({ kind: 'ready', count: 1, changes: { added: 1 } })
    expect(update).toHaveBeenCalledTimes(1) // only the unloader's own save
  })

  it('updates and saves entries that are not open, each with its undo step', async () => {
    await saveUnloader()
    expect(await run()).toEqual({
      [STATION]: { kind: 'saved', count: 1, warnings: [] },
      [GRID]: { kind: 'saved', count: 1, warnings: [] }
    })
    expect(entityCount(STATION)).toBe(3)
    expect(entityCount(GRID)).toBe(3)
    const history = readHistoryFile(library.get(GRID)!.history)
    expect(history?.undo.map((s) => s.label)).toEqual(['Update sub-blueprint'])
    expect(history?.cleanId).toBe(history?.undo[0]?.id)
    // Nothing is left to do.
    expect(await check()).toEqual({ [STATION]: { kind: 'current' }, [GRID]: { kind: 'current' } })
  })

  it('updates and saves a clean open tab', async () => {
    open(STATION)
    await saveUnloader()
    expect(await run()).toMatchObject({ [STATION]: { kind: 'saved' }, [GRID]: { kind: 'saved' } })
    const tab = docs().documents.find((d) => d.libraryId === STATION)!
    expect(tabCount(STATION)).toBe(3)
    expect(tab.history.undo.at(-1)?.id).toBe(tab.history.cleanId)
    expect(entityCount(GRID)).toBe(3)
  })

  it('updates a tab with unsaved changes without saving it, and skips its users', async () => {
    open(STATION, true)
    await saveUnloader()
    const message = 'Station has unsaved changes. Save it to update Grid.'
    expect(await check()).toMatchObject({
      [STATION]: { kind: 'ready', unsaved: true },
      [GRID]: { kind: 'blocked', message }
    })
    expect(await run()).toEqual({
      [STATION]: { kind: 'unsaved', count: 1, warnings: [] },
      [GRID]: { kind: 'skipped', message }
    })
    expect(tabCount(STATION)).toBe(3)
    expect(entityCount(STATION)).toBe(2)
    expect(entityCount(GRID)).toBe(2)
  })

  it('reports a failing entry and skips the entries that use it', async () => {
    await saveUnloader()
    read.mockImplementationOnce(() =>
      Promise.resolve({ ok: false, message: 'The file could not be read.' })
    )
    expect(await run()).toEqual({
      [STATION]: { kind: 'failed', message: 'The file could not be read.' },
      [GRID]: { kind: 'skipped', message: 'Station could not be updated, so Grid is skipped.' }
    })
    expect(entityCount(GRID)).toBe(2)
  })

  it('updates users of a variant of an updated entry', async () => {
    // Grid holds Iron station, a variant of Station, instead of Station itself.
    const IRON = '00000000-0000-4000-8000-000000000004'
    store(IRON, 'Iron station', {})
    library.get(IRON)!.entry = { ...library.get(IRON)!.entry, kind: 'variant', base: STATION }
    store(GRID, 'Grid', holding(IRON, 'Iron station', chests(2)))
    const variant = { version: 1, base: STATION, values: [] }
    readVariant.mockImplementation(() =>
      Promise.resolve({
        ok: true,
        value: {
          variant,
          history: null,
          base: { id: STATION, title: 'Station', string: library.get(STATION)!.string }
        }
      })
    )
    await useLibrary.getState().refresh()
    await saveUnloader()
    expect(propagationRows(UNLOADER).map((r) => r.after)).toEqual([[], [STATION]])
    expect(await check()).toMatchObject({ [GRID]: { kind: 'ready', count: 1 } })
    expect(await run()).toMatchObject({ [STATION]: { kind: 'saved' }, [GRID]: { kind: 'saved' } })
    expect(entityCount(GRID)).toBe(3)
  })

  it('leaves an unticked entry as it is; its users have nothing new from it', async () => {
    await saveUnloader()
    expect(await run([GRID])).toEqual({
      [STATION]: { kind: 'unticked' },
      [GRID]: { kind: 'current' }
    })
    expect(update).toHaveBeenCalledTimes(1)
  })
})
