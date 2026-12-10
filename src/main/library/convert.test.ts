import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { decode, encode, type JsonObject } from '@core/codec'
import { exportFolder, slotChildren, type LibraryEntry } from '@core/library'
import { EMPTY_TRANSCRIPT, chatFile } from '@core/agent'
import { parseScenario, type SimConfig } from '@core/sim'
import type { Instance } from '@core/subbp'
import { LibraryStore } from './store'

/** Book entries become folders on first load (docs/spec/08-library.md § Folders and books). */

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fbe-library-convert-'))
})

const blueprint = (label: string): JsonObject => ({ item: 'blueprint', label, version: 1 })

/** A book with slots 0 (A), 2 (a sub-book with slot 1: B) and 3 (C). */
const book: JsonObject = {
  blueprints: [
    { blueprint: blueprint('A'), index: 0 },
    {
      blueprint_book: {
        blueprints: [{ blueprint: blueprint('B'), index: 1 }],
        item: 'blueprint-book',
        label: 'Sub',
        active_index: 1,
        version: 1
      },
      index: 2
    },
    { blueprint: blueprint('C'), index: 3 }
  ],
  item: 'blueprint-book',
  label: 'Main',
  description: 'All of it',
  active_index: 3,
  version: 1
}

/** A version 1 sim file, by book path, as book entries had. */
const sim = (): { version: 1; blueprints: Record<string, SimConfig> } => {
  const parsed = parseScenario({ version: 1, id: 'a', name: 'Run', seed: 0 })
  if (!parsed.ok) throw new Error(parsed.message)
  return {
    version: 1,
    blueprints: {
      '0': { scenarios: [], active: null, breakpoints: [], watches: [] },
      '2/1': { scenarios: [parsed.scenario], active: 'a', breakpoints: [], watches: [] }
    }
  }
}

const instance = (source: string): Instance => ({
  id: 'i1',
  source,
  title: 'Unloader',
  placement: { turns: 0, mirror: false, offset: { x: 2, y: 0 } },
  members: [{ entity: 1, src: 1, name: 'iron-chest', at: { x: 0.5, y: 0.5 } }],
  tiles: [],
  parameters: [],
  hash: '0123456789abcdef'
})

/** A library with a source blueprint, a folder holding the book entry (with its files), and a broken book. */
async function seed(): Promise<{
  bookEntry: LibraryEntry
  source: LibraryEntry
  broken: LibraryEntry
}> {
  const store = new LibraryStore(dir)
  const source = await store.create({
    title: 'Unloader',
    kind: 'blueprint',
    folder: null,
    string: encode({ blueprint: blueprint('Unloader') })
  })
  const folder = await store.createFolder('Trains', null)
  await store.create({
    title: 'Before',
    kind: 'blueprint',
    folder: folder.id,
    string: encode({ blueprint: blueprint('x') })
  })
  const bookEntry = await store.create({
    title: 'My book',
    kind: 'blueprint_book',
    folder: folder.id,
    string: encode({ blueprint_book: book })
  })
  // Version 1 links and sim files, by book path, as book entries had.
  const entryFile = (ext: string): string => join(dir, 'entries', `${bookEntry.id}.${ext}`)
  writeFileSync(
    entryFile('links.json'),
    JSON.stringify({ version: 1, instances: { '2/1': [instance(source.id)] } })
  )
  await store.create({
    title: 'After',
    kind: 'blueprint',
    folder: folder.id,
    string: encode({ blueprint: blueprint('y') })
  })
  writeFileSync(entryFile('sim.json'), JSON.stringify(sim()))
  await store.writeChat(bookEntry.id, chatFile(EMPTY_TRANSCRIPT, [], 'sess-1'))
  const broken = await store.create({
    title: 'Broken',
    kind: 'blueprint_book',
    folder: null,
    string: 'nope'
  })
  return { bookEntry, source, broken }
}

describe('converting book entries', () => {
  it('replaces a book entry by a folder tree in its place, with its files split', async () => {
    const { bookEntry, source, broken } = await seed()
    const store = new LibraryStore(dir)
    const index = await store.list()

    // In the book entry's place, named by its title.
    const trains = index.folders.find((f) => f.name === 'Trains')!
    expect(
      slotChildren(index, trains.id).map((c) =>
        c.type === 'entry' ? c.entry.title : c.folder.name
      )
    ).toEqual(['Before', 'My book', 'After'])
    const folder = index.folders.find((f) => f.name === 'My book')!
    expect(folder.slot).toBe(bookEntry.slot)
    expect(folder.book).toMatchObject({ label: 'Main', description: 'All of it', active_index: 3 })
    expect(index.entries.some((e) => e.id === bookEntry.id)).toBe(false)
    expect(index.entries.find((e) => e.id === broken.id)?.kind).toBe('blueprint_book')

    // Debug configs and links follow their blueprint, by book path.
    const byTitle = (title: string): LibraryEntry => index.entries.find((e) => e.title === title)!
    const a = byTitle('A')
    const b = byTitle('B')
    expect((await store.readSim(a.id)).file?.config).toEqual(sim().blueprints['0'])
    expect((await store.readSim(b.id)).file?.config).toEqual(sim().blueprints['2/1'])
    expect((await store.readSim(byTitle('C').id)).file).toBeNull()
    const links = await store.read(b.id)
    expect(links.links).toEqual([instance(source.id)])
    expect(b.uses).toEqual([source.id])
    expect(a.uses).toBeUndefined()

    // The old files and index are in the backup folder; the chat is not kept.
    const report = await store.takeConversion()
    expect(report).toMatchObject({ converted: ['My book'], failed: ['Broken'] })
    expect(await store.takeConversion()).toBeNull()
    const backup = join(dir, report!.backup)
    expect(readdirSync(backup).toSorted()).toEqual(
      [
        'index.json',
        `${bookEntry.id}.chat.json`,
        `${bookEntry.id}.links.json`,
        `${bookEntry.id}.sim.json`,
        `${bookEntry.id}.txt`
      ].toSorted()
    )
    expect(existsSync(join(dir, 'entries', `${bookEntry.id}.txt`))).toBe(false)
    const old = JSON.parse(readFileSync(join(backup, 'index.json'), 'utf8')) as {
      entries: LibraryEntry[]
    }
    expect(old.entries.some((e) => e.id === bookEntry.id)).toBe(true)

    // The folder exports as the book it was.
    const tree = await store.readFolderTree(folder.id)
    expect(JSON.stringify(exportFolder(tree, 'base', 0).envelope)).toBe(
      JSON.stringify({ blueprint_book: book })
    )
  })

  it('converts once: a fresh store finds nothing more to do', async () => {
    await seed()
    await new LibraryStore(dir).list()
    const again = new LibraryStore(dir)
    const before = readFileSync(join(dir, 'index.json'), 'utf8')
    expect((await again.takeConversion())?.converted).toEqual([])
    expect(readFileSync(join(dir, 'index.json'), 'utf8')).toBe(before)
  })

  it('leaves a library without books alone', async () => {
    const store = new LibraryStore(dir)
    await store.create({
      title: 'A',
      kind: 'blueprint',
      folder: null,
      string: encode({ blueprint: blueprint('A') })
    })
    const fresh = new LibraryStore(dir)
    expect(await fresh.takeConversion()).toBeNull()
    expect(readdirSync(dir).filter((n) => n.startsWith('backup'))).toEqual([])
  })

  it('keeps the index as it was when the converted index cannot be written', async () => {
    const { bookEntry } = await seed()
    const store = new LibraryStore(dir)
    const original = readFileSync(join(dir, 'index.json'), 'utf8')
    // Writing the converted index fails; the other files are written as usual.
    const io = store as unknown as { write: (file: string, text: string) => Promise<void> }
    io.write = (file, text) => {
      if (file === join(dir, 'index.json')) return Promise.reject(new Error('disk full'))
      writeFileSync(file, text)
      return Promise.resolve()
    }
    const index = await store.list()
    expect(index.entries.find((e) => e.id === bookEntry.id)?.kind).toBe('blueprint_book')
    expect(readFileSync(join(dir, 'index.json'), 'utf8')).toBe(original)
    expect(existsSync(join(dir, 'entries', `${bookEntry.id}.txt`))).toBe(true)
    expect(
      decode(readFileSync(join(dir, 'entries', `${bookEntry.id}.txt`), 'utf8'))
    ).toHaveProperty('blueprint_book')
    // Told as a failure, not as done.
    expect(await store.takeConversion()).toMatchObject({
      converted: [],
      failed: ['My book', 'Broken']
    })
  })

  it('converts a book with a slot past the limit, moving it to a free slot', async () => {
    const store = new LibraryStore(dir)
    const far = {
      ...book,
      blueprints: [{ blueprint: blueprint('Far'), index: 1_000_000 }]
    }
    const entry = await store.create({
      title: 'Far book',
      kind: 'blueprint_book',
      folder: null,
      string: encode({ blueprint_book: far })
    })
    const fresh = new LibraryStore(dir)
    const index = await fresh.list()
    expect(index.entries.some((e) => e.id === entry.id)).toBe(false)
    expect(index.entries.map((e) => [e.title, e.kind, e.slot])).toEqual([['Far', 'blueprint', 0]])
    expect(await fresh.takeConversion()).toMatchObject({ converted: ['Far book'], failed: [] })
  })

  it('says so when the old files could not be moved', async () => {
    const { bookEntry } = await seed()
    // A folder in the backup where the book string would go makes its move fail.
    const store = new LibraryStore(dir)
    const io = store as unknown as { write: (file: string, text: string) => Promise<void> }
    const write = io.write.bind(store)
    io.write = async (file, text) => {
      await write(file, text)
      // Once the backup's index copy is written, block the book string's move.
      if (file.includes('backup-books-') && file.endsWith('index.json'))
        mkdirSync(join(file, '..', `${bookEntry.id}.txt`, 'blocked'), { recursive: true })
    }
    const index = await store.list()
    expect(index.entries.some((e) => e.id === bookEntry.id)).toBe(false)
    expect(await store.takeConversion()).toMatchObject({ converted: ['My book'], movedOld: false })
  })
})
