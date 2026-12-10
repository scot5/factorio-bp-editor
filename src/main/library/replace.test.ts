import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { decode, encode, type JsonObject } from '@core/codec'
import {
  explodeBook,
  exportFolder,
  matchFolder,
  replaceInput,
  slotChildren,
  type EntryPair,
  type LibraryEntryUpdate,
  type LibraryFolder
} from '@core/library'
import { LibraryStore } from './store'

/** Replacing a folder from a book in the store (docs/spec/08-library.md § Replacing a folder). */

let dir: string
let store: LibraryStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fbe-library-'))
  store = new LibraryStore(dir)
})

const bp = (label: string, index: number, extra: JsonObject = {}): JsonObject => ({
  blueprint: { item: 'blueprint', label, ...extra, version: 1 },
  index
})
const book = (label: string, slots: JsonObject[], extra: JsonObject = {}): JsonObject => ({
  blueprints: slots,
  item: 'blueprint-book',
  label,
  ...extra,
  active_index: 0,
  version: 1
})

/** Every matched entry gets the book's item, as the renderer's replace does. */
const asReplace = (pair: EntryPair): { update: LibraryEntryUpdate } => ({
  update: {
    kind: 'blueprint',
    string: encode({ blueprint: pair.part.item }),
    ...(pair.part.description === undefined ? {} : { description: pair.part.description })
  }
})

async function folderOf(id: string): Promise<LibraryFolder> {
  return (await store.list()).folders.find((f) => f.id === id)!
}

async function titles(folder: string): Promise<[number, string][]> {
  return slotChildren(await store.list(), folder).map((c) => [
    c.slot,
    c.type === 'folder' ? c.folder.name : c.entry.title
  ])
}

describe('replaceFolder', () => {
  it('replaces matched entries in place, adds the rest, and keeps or deletes leftovers', async () => {
    const old = book('Trains', [bp('Unloader', 0), bp('Loader', 1), bp('Stop', 2), bp('Gone', 3)])
    const { folder } = await store.importBook(null, old)
    const before = await store.list()
    const idOf = (title: string): string => before.entries.find((e) => e.title === title)!.id

    const pasted = book(
      'Trains v2',
      [bp('Loader', 0, { description: 'new' }), bp('Unloader', 1), bp('Depot', 2)],
      { description: 'Book' }
    )
    const match = matchFolder(before, folder, explodeBook(pasted).root)
    const input = replaceInput(pasted, match, asReplace, [idOf('Gone')])
    const result = await store.replaceFolder(folder.id, input)

    expect(result).toEqual({
      replaced: 3,
      added: 0,
      folders: 0,
      removed: 1,
      kept: 0,
      skipped: 0,
      moved: 0
    })
    // Loader and Unloader by label, Stop by slot; titles change only when the renderer says so.
    expect(await titles(folder.id)).toEqual([
      [0, 'Loader'],
      [1, 'Unloader'],
      [2, 'Stop']
    ])
    const after = await store.list()
    expect(after.entries.find((e) => e.title === 'Loader')!.id).toBe(idOf('Loader'))
    expect(after.entries.find((e) => e.title === 'Loader')!.description).toBe('new')
    expect(existsSync(join(dir, 'entries', `${idOf('Gone')}.txt`))).toBe(false)
    const read = await store.read(idOf('Stop'))
    expect(decode(read.string)).toEqual({
      blueprint: { item: 'blueprint', label: 'Depot', version: 1 }
    })
    // The folder's book is the pasted one; its name followed the label.
    const replaced = await folderOf(folder.id)
    expect(replaced.name).toBe('Trains v2')
    expect(replaced.book).toMatchObject({ label: 'Trains v2', description: 'Book' })

    // Exported, the folder is the pasted book again.
    const tree = await new LibraryStore(dir).readFolderTree(folder.id)
    expect(JSON.stringify(exportFolder(tree, 'base', 0).envelope)).toBe(
      JSON.stringify({ blueprint_book: pasted })
    )
  })

  it('adds new items and nested books on their slots and moves kept leftovers off them', async () => {
    const { folder } = await store.importBook(null, book('Trains', [bp('A', 0), bp('Keep', 1)]))
    const index = await store.list()
    const pasted = book('Trains', [
      bp('A', 0),
      bp('New', 1),
      { blueprint_book: book('Sub', [bp('S', 0)]), index: 5 }
    ])
    const match = matchFolder(index, folder, explodeBook(pasted).root)
    // The slot pass pairs `New` with `Keep`; without that match, `New` is added and `Keep` is a
    // leftover on a slot the book takes.
    const input = replaceInput(pasted, match, () => ({}), [])
    delete input.matches['1']
    const result = await store.replaceFolder(folder.id, input)
    expect(result).toMatchObject({ replaced: 1, added: 2, folders: 1, kept: 1 })
    expect(await titles(folder.id)).toEqual([
      [0, 'A'],
      [1, 'New'],
      [5, 'Sub'],
      [6, 'Keep']
    ])
  })

  it('replaces a matched subfolder and keeps its own leftovers', async () => {
    const old = book('Trains', [
      { blueprint_book: book('Sub', [bp('S1', 0), bp('S2', 1)]), index: 0 }
    ])
    const { folder } = await store.importBook(null, old)
    const index = await store.list()
    const sub = index.folders.find((f) => f.name === 'Sub')!
    const pasted = book('Trains', [{ blueprint_book: book('Sub', [bp('S2', 0)]), index: 0 }])
    const match = matchFolder(index, folder, explodeBook(pasted).root)
    const result = await store.replaceFolder(folder.id, replaceInput(pasted, match, asReplace, []))
    expect(result).toMatchObject({ replaced: 1, kept: 1, added: 0 })
    expect(await titles(sub.id)).toEqual([
      [0, 'S2'],
      [1, 'S1']
    ])
  })

  it('refuses matches that no longer fit the library, changing nothing', async () => {
    const { folder } = await store.importBook(null, book('Trains', [bp('A', 0)]))
    const other = await store.importBook(null, book('Other', [bp('B', 0)]))
    const index = await store.list()
    const b = index.entries.find((e) => e.folder === other.folder.id)!
    const pasted = book('Trains', [bp('A', 0)])
    const wrongFolder = {
      book: pasted,
      matches: { '0': { type: 'entry' as const, id: b.id } },
      remove: []
    }
    await expect(store.replaceFolder(folder.id, wrongFolder)).rejects.toThrow(/changed/)
    const notLeft = { book: pasted, matches: {}, remove: [b.id] }
    await expect(store.replaceFolder(folder.id, notLeft)).rejects.toThrow(/changed/)
    const unused = {
      book: pasted,
      matches: { '7': { type: 'entry' as const, id: b.id } },
      remove: []
    }
    await expect(store.replaceFolder(folder.id, unused)).rejects.toThrow(/changed/)
    expect(await store.list()).toEqual(index)
    await expect(
      store.replaceFolder(folder.id, { book: { item: 'blueprint' }, matches: {}, remove: [] })
    ).rejects.toThrow('That is not a blueprint book.')
  })

  it('puts every file back when a write fails, and deletes nothing', async () => {
    const old = book('Trains', [bp('A', 0), bp('B', 1), bp('Gone', 2)])
    const { folder } = await store.importBook(null, old)
    const index = await store.list()
    const idOf = (title: string): string => index.entries.find((e) => e.title === title)!.id
    const file = (id: string): string => join(dir, 'entries', `${id}.txt`)
    const before = readFileSync(file(idOf('A')), 'utf8')
    const files = readdirSync(join(dir, 'entries')).length
    // B's links file cannot be written: a folder stands in its place.
    mkdirSync(join(dir, 'entries', `${idOf('B')}.links.json`))
    const links = {
      '': [
        {
          id: 'i',
          source: idOf('A'),
          title: 'A',
          placement: { turns: 0, mirror: false, offset: { x: 0, y: 0 } },
          members: [],
          tiles: [],
          parameters: [],
          hash: 'h'
        }
      ]
    }
    const pasted = book('Trains', [bp('A', 0, { description: 'x' }), bp('B', 1), bp('New', 3)])
    const match = matchFolder(index, folder, explodeBook(pasted).root)
    const input = replaceInput(
      pasted,
      match,
      (pair) =>
        pair.entry.title === 'B'
          ? { update: { ...asReplace(pair).update, links: links as LibraryEntryUpdate['links'] } }
          : asReplace(pair),
      [idOf('Gone')]
    )
    await expect(store.replaceFolder(folder.id, input)).rejects.toThrow()
    expect(readFileSync(file(idOf('A')), 'utf8')).toBe(before)
    expect(existsSync(file(idOf('Gone')))).toBe(true)
    // Only the folder that blocked B's links was added.
    expect(readdirSync(join(dir, 'entries'))).toHaveLength(files + 1)
    expect(await new LibraryStore(dir).list()).toEqual(index)
  })
})
