import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { HISTORY_FILE_VERSION, emptyHistory, type HistoryFile } from '@core/edit'
import { EMPTY_TRANSCRIPT, chatFile } from '@core/agent'
import { SIM_FILE_VERSION, parseScenario, type SimFile } from '@core/sim'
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
    expect(await store.list()).toEqual({ version: 1, folders: [], entries: [] })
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
    expect(index).toEqual({ version: 1, folders: [], entries: [] })
    expect(files()).toEqual([])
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
    expect((await store.read(entry.id)).history).toEqual(history)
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
      blueprints: {
        '': { scenarios: [parsed.scenario], active: 'a', breakpoints: [], watches: [] }
      }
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
