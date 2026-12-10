import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { HISTORY_FILE_VERSION, emptyHistory, type HistoryFile } from '@core/edit'
import { EMPTY_TRANSCRIPT, chatFile } from '@core/agent'
import { SIM_FILE_VERSION, parseScenario, type SimFile } from '@core/sim'
import type { Instance } from '@core/subbp'
import { LibraryStore } from './store'

let dir: string
let store: LibraryStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fbe-library-'))
  store = new LibraryStore(dir)
})

const blueprint = {
  kind: 'blueprint' as const,
  string: '0eNqrVkrKKU0tKsrMS1eyqlYqLU4tsk/OyU9RslIqLi3Kzs9LV6oFAH1KCQo='
}
const files = (): string[] => readdirSync(join(dir, 'entries')).sort((a, b) => a.localeCompare(b))

describe('LibraryStore', () => {
  it('starts empty, creates entries and reads their strings back', async () => {
    expect(await store.list()).toEqual({ version: 2, folders: [], entries: [] })
    const entry = await store.create({
      ...blueprint,
      title: ' Mall ',
      folder: null,
      description: 'Iron'
    })
    expect(entry).toMatchObject({
      title: 'Mall',
      kind: 'blueprint',
      folder: null,
      description: 'Iron'
    })
    expect((await store.read(entry.id)).string).toBe(blueprint.string)
    expect(files()).toEqual([`${entry.id}.txt`])

    // A fresh store reads the same index from disk.
    const again = new LibraryStore(dir)
    expect((await again.list()).entries).toEqual([entry])
  })

  it('overwrites an entry in place, keeping its title and creation time', async () => {
    const entry = await store.create({ ...blueprint, title: 'Mall', folder: null })
    const updated = await store.update(entry.id, { kind: 'blueprint_book', string: 'xyz' })
    expect(updated).toMatchObject({ id: entry.id, title: 'Mall', kind: 'blueprint_book' })
    expect(updated.createdAt).toBe(entry.createdAt)
    expect(updated).not.toHaveProperty('description')
    expect((await store.read(entry.id)).string).toBe('xyz')
  })

  it('renames, moves and deletes entries and folders', async () => {
    const trains = await store.create({ ...blueprint, title: 'Station', folder: null })
    const a = await store.createFolder('Trains', null)
    const b = await store.createFolder('Stations', a.id)
    await store.moveEntry(trains.id, b.id)
    await store.renameEntry(trains.id, 'Iron station')
    await store.renameFolder(b.id, 'Stops')
    let index = await store.list()
    expect(index.entries[0]).toMatchObject({ title: 'Iron station', folder: b.id })
    expect(index.folders[1]).toMatchObject({ name: 'Stops', parent: a.id })

    await expect(store.moveFolder(a.id, b.id)).rejects.toThrow('cannot move into itself')
    await store.removeFolder(a.id)
    index = await store.list()
    expect(index).toEqual({ version: 2, folders: [], entries: [] })
    expect(files()).toEqual([])
  })

  it('gives new and moved entries and folders the slot after the highest in their parent', async () => {
    const a = await store.create({ ...blueprint, title: 'A', folder: null })
    const trains = await store.createFolder('Trains', null)
    const b = await store.create({ ...blueprint, title: 'B', folder: null })
    const inner = await store.createFolder('Inner', trains.id)
    expect([a.slot, trains.slot, b.slot, inner.slot]).toEqual([0, 1, 2, 0])

    await store.moveEntry(a.id, trains.id)
    await store.moveEntry(b.id, null) // already there: keeps its slot
    await store.moveFolder(inner.id, null)
    const index = await store.list()
    const slot = (id: string): number | undefined =>
      [...index.entries, ...index.folders].find((x) => x.id === id)?.slot
    expect([slot(a.id), slot(b.id), slot(inner.id)]).toEqual([1, 2, 3])
  })

  it('refuses bad names, unknown ids and empty strings, leaving the index as it was', async () => {
    const entry = await store.create({ ...blueprint, title: 'Mall', folder: null })
    await expect(store.renameEntry(entry.id, '  ')).rejects.toThrow('1 to 100')
    await expect(store.moveEntry(entry.id, '00000000-0000-4000-8000-000000000009')).rejects.toThrow(
      'folder no longer exists'
    )
    await expect(store.read('../settings')).rejects.toThrow('no longer exists')
    await expect(
      store.create({ ...blueprint, string: ' ', title: 'X', folder: null })
    ).rejects.toThrow('Nothing to save')
    expect((await store.list()).entries).toEqual([entry])
  })

  it('keeps a valid undo history with the entry, and drops a missing or malformed one', async () => {
    const step = {
      id: 1,
      label: 'Set label',
      patches: [{ op: 'add', path: ['blueprint', 'label'], value: 'A' }],
      inverse: [{ op: 'remove', path: ['blueprint', 'label'] }],
      activePath: [],
      time: 0,
      orderBefore: [],
      orderAfter: []
    }
    const history = {
      ...emptyHistory(),
      undo: [step],
      cleanId: 1,
      nextId: 2
    } as HistoryFile['history']
    const file: HistoryFile = { version: HISTORY_FILE_VERSION, history }
    const entry = await store.create({ ...blueprint, title: 'Mall', folder: null, history: file })
    // Old files record the book path of each step; it is read and dropped.
    const kept: Record<string, unknown> = { ...step }
    delete kept['activePath']
    expect((await store.read(entry.id)).history).toEqual({ ...history, undo: [kept] })
    expect(files()).toEqual([`${entry.id}.history.json`, `${entry.id}.txt`])

    const bad = { version: HISTORY_FILE_VERSION, history: { ...history, nextId: 0 } }
    await store.update(entry.id, { ...blueprint, history: bad as HistoryFile })
    expect((await store.read(entry.id)).history).toBeNull()
    expect(files()).toEqual([`${entry.id}.txt`])
  })

  it('keeps an entry’s agent chat, refuses a malformed one, and deletes it with the entry', async () => {
    const entry = await store.create({ ...blueprint, title: 'Mall', folder: null })
    expect(await store.readChat(entry.id)).toBeNull()
    const chat = chatFile(EMPTY_TRANSCRIPT, [], 'sess-1')
    await store.writeChat(entry.id, chat)
    expect(await store.readChat(entry.id)).toEqual(chat)
    await expect(store.writeChat(entry.id, { version: 9 })).rejects.toThrow('could not be saved')
    await store.removeEntry(entry.id)
    expect(files()).toEqual([])
    await expect(store.readChat(entry.id)).rejects.toThrow('no longer exists')
  })

  it('reads a corrupt or hostile index safely', async () => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'index.json'), '{ not json')
    expect((await new LibraryStore(dir).list()).entries).toEqual([])
    writeFileSync(
      join(dir, 'index.json'),
      JSON.stringify({ entries: [{ id: '../../x', title: 'Evil', kind: 'blueprint' }] })
    )
    expect((await new LibraryStore(dir).list()).entries).toEqual([])
    expect(JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')).entries).toHaveLength(1)
  })
})

describe('debug config (sim.json)', () => {
  const sim = (): SimFile => {
    const parsed = parseScenario({ version: 1, id: 'a', name: 'Run', seed: 0 })
    if (!parsed.ok) throw new Error(parsed.message)
    return {
      version: SIM_FILE_VERSION,
      config: { scenarios: [parsed.scenario], active: 'a', breakpoints: [], watches: [] }
    }
  }

  it('is written, read back, and deleted with its entry', async () => {
    const entry = await store.create({ ...blueprint, title: 'Station', folder: null })
    expect(await store.readSim(entry.id)).toEqual({ file: null })
    await store.writeSim(entry.id, sim())
    expect(await store.readSim(entry.id)).toEqual({ file: sim() })
    expect(files()).toContain(`${entry.id}.sim.json`)
    await store.removeEntry(entry.id)
    expect(files()).toEqual([])
  })

  it('reports a broken file without failing, and refuses to write a malformed one', async () => {
    const entry = await store.create({ ...blueprint, title: 'Station', folder: null })
    writeFileSync(
      join(dir, 'entries', `${entry.id}.sim.json`),
      '{"version":1,"blueprints":{"x":{}}}'
    )
    expect(await store.readSim(entry.id)).toMatchObject({ file: null, broken: expect.any(String) })
    writeFileSync(join(dir, 'entries', `${entry.id}.sim.json`), 'not json')
    expect(await store.readSim(entry.id)).toEqual({ file: null, broken: 'The file is not JSON.' })
    await expect(store.writeSim(entry.id, { version: 9 })).rejects.toThrow('could not be saved')
    await expect(store.writeSim('00000000-0000-4000-8000-000000000001', sim())).rejects.toThrow(
      'no longer exists'
    )
  })
})

describe('variants (10 § Library)', () => {
  const variantOf = (base: string, extra: object = {}): object => ({
    version: 1,
    base,
    values: [],
    ...extra
  })

  it('creates an empty variant in its base’s folder, and reads it with the base’s string', async () => {
    const folder = await store.createFolder('Trains', null)
    const base = await store.create({ ...blueprint, title: 'Unloader', folder: folder.id })
    const variant = await store.createVariant({ base: base.id, title: ' Iron ' })
    expect(variant).toMatchObject({
      title: 'Iron',
      kind: 'variant',
      base: base.id,
      folder: folder.id
    })
    expect(files()).toEqual([`${base.id}.txt`, `${variant.id}.variant.json`].sort())
    expect(await store.readVariant(variant.id)).toEqual({
      variant: variantOf(base.id),
      history: null,
      base: { id: base.id, title: 'Unloader', string: blueprint.string }
    })
    await expect(store.read(variant.id)).rejects.toThrow('no blueprint string')
  })

  it('saves a definition with its history and description', async () => {
    const base = await store.create({ ...blueprint, title: 'Unloader', folder: null })
    const variant = await store.createVariant({ base: base.id, title: 'Iron' })
    const history: HistoryFile = { version: HISTORY_FILE_VERSION, history: emptyHistory() }
    const def = variantOf(base.id, { label: 'Iron unloader' })
    const saved = await store.updateVariant(variant.id, {
      variant: def as never,
      description: 'Iron plates',
      history
    })
    expect(saved).toMatchObject({ id: variant.id, description: 'Iron plates' })
    const read = await store.readVariant(variant.id)
    expect(read.variant).toEqual(def)
    expect(read.history).toEqual(emptyHistory())
  })

  it('refuses a malformed or rebased definition, and variants of what is no blueprint', async () => {
    const base = await store.create({ ...blueprint, title: 'Unloader', folder: null })
    const other = await store.create({ ...blueprint, title: 'Other', folder: null })
    const book = await store.create({
      kind: 'blueprint_book',
      string: 'x',
      title: 'B',
      folder: null
    })
    const variant = await store.createVariant({ base: base.id, title: 'Iron' })
    await expect(
      store.updateVariant(variant.id, { variant: { version: 9 } as never })
    ).rejects.toThrow('could not be saved')
    await expect(
      store.updateVariant(variant.id, { variant: variantOf(other.id) as never })
    ).rejects.toThrow('cannot change its base')
    await expect(
      store.updateVariant(variant.id, {
        variant: variantOf(base.id, {
          description: 'x'.repeat(50_000),
          values: Array.from({ length: 100 }, (_, i) => ({
            key: { name: 'n'.repeat(500), index: i },
            type: 'number',
            value: i
          }))
        }) as never
      })
    ).rejects.toThrow('too large')
    await expect(
      store.updateVariant(base.id, { variant: variantOf(base.id) as never })
    ).rejects.toThrow('not a variant')
    await expect(store.update(variant.id, blueprint)).rejects.toThrow('no blueprint string')
    await expect(store.createVariant({ base: book.id, title: 'V' })).rejects.toThrow(
      'Only a blueprint'
    )
    await expect(store.createVariant({ base: variant.id, title: 'V' })).rejects.toThrow(
      'Only a blueprint'
    )
    await expect(store.update(base.id, { kind: 'blueprint_book', string: 'x' })).rejects.toThrow(
      'must stay a blueprint'
    )
  })

  it('reports a broken variant file', async () => {
    const base = await store.create({ ...blueprint, title: 'Unloader', folder: null })
    const variant = await store.createVariant({ base: base.id, title: 'Iron' })
    writeFileSync(join(dir, 'entries', `${variant.id}.variant.json`), 'not json')
    await expect(store.readVariant(variant.id)).rejects.toThrow(
      'The variant file of "Iron" could not be read.'
    )
  })

  it('moves variants with their base, never alone', async () => {
    const base = await store.create({ ...blueprint, title: 'Unloader', folder: null })
    const variant = await store.createVariant({ base: base.id, title: 'Iron' })
    const folder = await store.createFolder('Trains', null)
    await expect(store.moveEntry(variant.id, folder.id)).rejects.toThrow('moves with its base')
    await store.moveEntry(base.id, folder.id)
    expect((await store.list()).entries.map((e) => e.folder)).toEqual([folder.id, folder.id])
  })

  it('deletes variants with their base or folder, and alone', async () => {
    const base = await store.create({ ...blueprint, title: 'Unloader', folder: null })
    const a = await store.createVariant({ base: base.id, title: 'Iron' })
    await store.createVariant({ base: base.id, title: 'Copper' })
    await store.writeChat(a.id, chatFile(EMPTY_TRANSCRIPT, [], 'sess-1'))
    await store.removeEntry(a.id)
    expect((await store.list()).entries.map((e) => e.title)).toEqual(['Unloader', 'Copper'])
    await store.removeEntry(base.id)
    expect((await store.list()).entries).toEqual([])
    expect(files()).toEqual([])

    const folder = await store.createFolder('Trains', null)
    const inFolder = await store.create({ ...blueprint, title: 'Unloader', folder: folder.id })
    await store.createVariant({ base: inFolder.id, title: 'Iron' })
    await store.removeFolder(folder.id)
    expect((await store.list()).entries).toEqual([])
    expect(files()).toEqual([])
  })
})

describe('sub-blueprint links (11 § Library)', () => {
  const instance = (id: string, source: string): Instance => ({
    id,
    source,
    title: 'Unloader',
    placement: { turns: 0, mirror: false, offset: { x: 2, y: 0 } },
    members: [{ entity: 1, src: 1, name: 'iron-chest', at: { x: 0.5, y: 0.5 } }],
    tiles: [],
    parameters: [],
    hash: '0123456789abcdef'
  })

  it('writes the links file and uses with the string, and reads them back', async () => {
    const source = await store.create({ ...blueprint, title: 'Unloader', folder: null })
    const variant = await store.createVariant({ base: source.id, title: 'Iron' })
    const links = [instance('a', source.id), instance('b', variant.id), instance('c', source.id)]
    const parent = await store.create({ ...blueprint, title: 'Grid', folder: null, links })
    expect(parent.uses).toEqual([source.id, variant.id])
    const read = await store.read(parent.id)
    expect(read.links).toEqual(links)
    expect(read.linksBroken).toBeUndefined()
    expect(files()).toContain(`${parent.id}.links.json`)

    // Saving without instances removes the file and the uses.
    const plain = await store.update(parent.id, { ...blueprint, links: [] })
    expect(plain).not.toHaveProperty('uses')
    expect(files()).not.toContain(`${parent.id}.links.json`)
    expect((await store.read(parent.id)).links).toBeNull()
  })

  it('keeps only existing blueprints and variants in uses', async () => {
    const book = await store.create({
      ...blueprint,
      kind: 'blueprint_book',
      title: 'B',
      folder: null
    })
    const parent = await store.create({ ...blueprint, title: 'Grid', folder: null })
    const missing = '00000000-0000-0000-0000-000000000009'
    const saved = await store.update(parent.id, {
      ...blueprint,
      links: [instance('a', book.id), instance('b', missing)]
    })
    expect(saved).not.toHaveProperty('uses')
    // The links themselves are kept: such instances show as missing.
    expect((await store.read(parent.id)).links).toHaveLength(2)
  })

  it('refuses a save that would close a cycle, through a variant too', async () => {
    const unloader = await store.create({ ...blueprint, title: 'Unloader', folder: null })
    const iron = await store.createVariant({ base: unloader.id, title: 'Iron unloader' })
    const station = await store.create({
      ...blueprint,
      title: 'Station',
      folder: null,
      links: [instance('a', iron.id)]
    })
    await expect(
      store.update(unloader.id, { ...blueprint, links: [instance('x', station.id)] })
    ).rejects.toThrow('Station already uses Unloader, so it cannot go inside Unloader.')
    await expect(
      store.update(unloader.id, { ...blueprint, links: [instance('x', iron.id)] })
    ).rejects.toThrow('Iron unloader is a variant of Unloader, so it cannot go inside Unloader.')
    expect((await store.read(unloader.id)).links).toBeNull()
    // A blueprint inside itself, e.g. placed from another tab.
    await expect(
      store.update(unloader.id, { ...blueprint, links: [instance('x', unloader.id)] })
    ).rejects.toThrow('Unloader cannot go inside itself.')
  })

  it('refuses malformed links, and reports a broken file without failing the read', async () => {
    const entry = await store.create({ ...blueprint, title: 'Grid', folder: null })
    await expect(
      store.update(entry.id, {
        ...blueprint,
        links: [{ id: 'a' }] as unknown as Instance[]
      })
    ).rejects.toThrow('The sub-blueprint links could not be saved.')
    writeFileSync(join(dir, 'entries', `${entry.id}.links.json`), '{"version":1,"instances":5}')
    const read = await store.read(entry.id)
    expect(read.string).toBe(blueprint.string)
    expect(read.links).toBeNull()
    expect(read.linksBroken).toMatch(/could not be read/)
    // A version 1 file, from when documents were books, reads as its root blueprint's list.
    const old = { version: 1, instances: { '': [instance('a', entry.id)], '0/1': [] } }
    writeFileSync(join(dir, 'entries', `${entry.id}.links.json`), JSON.stringify(old))
    expect((await store.read(entry.id)).links).toEqual([instance('a', entry.id)])
    // A file that exists but cannot be read is reported too (a folder in its place).
    rmSync(join(dir, 'entries', `${entry.id}.links.json`))
    mkdirSync(join(dir, 'entries', `${entry.id}.links.json`))
    expect((await store.read(entry.id)).linksBroken).toMatch(/could not be read/)
  })

  it('deletes the links file with its entry', async () => {
    const source = await store.create({ ...blueprint, title: 'Unloader', folder: null })
    const parent = await store.create({
      ...blueprint,
      title: 'Grid',
      folder: null,
      links: [instance('a', source.id)]
    })
    await store.removeEntry(parent.id)
    expect(files()).toEqual([`${source.id}.txt`])
  })
})
