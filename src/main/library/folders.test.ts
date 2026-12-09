import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { decode, encode, type JsonObject } from '@core/codec'
import { exportFolder, slotChildren, type FolderTree } from '@core/library'
import { LibraryStore } from './store'

/** Folders as books in the store (docs/spec/08-library.md § Folders and books). */

let dir: string
let store: LibraryStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fbe-library-'))
  store = new LibraryStore(dir)
})

const corpusBook = (name: string): JsonObject =>
  (
    decode(readFileSync(join(__dirname, '../../../tests/corpus', name), 'utf8')) as {
      blueprint_book: JsonObject
    }
  ).blueprint_book

const book = (labels: string[], extra: JsonObject = {}): JsonObject => ({
  blueprints: labels.map((label, index) => ({
    blueprint: { item: 'blueprint', label, version: 1 },
    index
  })),
  item: 'blueprint-book',
  label: 'Main',
  ...extra,
  active_index: 0,
  version: 1
})

const entryFiles = (): string[] => {
  try {
    return readdirSync(join(dir, 'entries'))
  } catch {
    return []
  }
}

describe('importBook', () => {
  it('imports a corpus book and exports it back unchanged', async () => {
    const original = corpusBook('balancer_book.txt')
    const result = await store.importBook(null, original)
    expect(result).toMatchObject({ skipped: 0, moved: 0, folders: 17 })
    expect(result.entries).toBe(160)
    expect(result.folder.name).toBe(original['label'])
    expect(entryFiles()).toHaveLength(160)

    // Through a fresh store, so the index on disk is what is read.
    const tree = await new LibraryStore(dir).readFolderTree(result.folder.id)
    const exported = exportFolder(tree, 'base', 0)
    expect(exported.broken).toEqual([])
    expect(JSON.stringify(exported.envelope)).toBe(JSON.stringify({ blueprint_book: original }))
  })

  it('puts the folder at the end of its parent, with entries titled by label', async () => {
    const parent = await store.createFolder('Imports', null)
    await store.createFolder('First', parent.id)
    const { folder } = await store.importBook(parent.id, book(['Smelter', '  ']))
    expect(folder).toMatchObject({ name: 'Main', parent: parent.id, slot: 1 })
    const index = await store.list()
    const children = slotChildren(index, folder.id)
    expect(children.map((c) => c.type === 'entry' && [c.entry.title, c.slot])).toEqual([
      ['Smelter', 0],
      ['Blueprint', 1]
    ])
  })

  it('refuses what is no book, and a book that does not fit, writing nothing', async () => {
    await expect(store.importBook(null, { item: 'blueprint' })).rejects.toThrow(
      'not a blueprint book'
    )
    const big = book([], { description: 'x'.repeat(1024 * 1024) })
    await expect(store.importBook(null, big)).rejects.toThrow('too long')
    expect(entryFiles()).toEqual([])
    expect(await store.list()).toEqual({ version: 2, folders: [], entries: [] })
  })
})

describe('folder books', () => {
  it('sets description, icons and active slot, and a rename sets the label', async () => {
    const { folder } = await store.importBook(null, book(['A']))
    const changed = await store.setFolderBook(folder.id, {
      description: 'All of it',
      icons: [{ name: 'iron-plate' }],
      activeSlot: 0
    })
    expect(changed.book).toMatchObject({
      label: 'Main',
      description: 'All of it',
      icons: [{ signal: { name: 'iron-plate' }, index: 1 }]
    })
    await store.renameFolder(folder.id, 'Renamed')
    const tree = await store.readFolderTree(folder.id)
    expect(tree.name).toBe('Renamed')
    expect(tree.book?.['label']).toBe('Renamed')
  })

  it('gives a folder made in the app a book only when something is set', async () => {
    const folder = await store.createFolder('Trains', null)
    await store.renameFolder(folder.id, 'Rails')
    expect((await store.readFolderTree(folder.id)).book).toBeUndefined()
    const changed = await store.setFolderBook(folder.id, { description: 'Hi' })
    expect(changed.book).toEqual({
      blueprints: [],
      item: 'blueprint-book',
      label: 'Rails',
      description: 'Hi',
      active_index: 0
    })
  })

  it('refuses a description that makes the book too large', async () => {
    const folder = await store.createFolder('Trains', null)
    await expect(
      store.setFolderBook(folder.id, { description: 'x'.repeat(1024 * 1024) })
    ).rejects.toThrow('too long')
  })
})

describe('moving to a slot', () => {
  it('reorders within a folder and moves between folders to a slot', async () => {
    const { folder } = await store.importBook(null, book(['A', 'B', 'C']))
    const other = await store.createFolder('Other', null)
    const ids = slotChildren(await store.list(), folder.id).map((c) =>
      c.type === 'entry' ? c.entry.id : ''
    )
    await store.moveEntry(ids[2]!, folder.id, 0) // C to the front
    await store.moveFolder(other.id, folder.id, 1) // into the book, before A
    const titles = slotChildren(await store.list(), folder.id).map((c) =>
      c.type === 'entry' ? c.entry.title : c.folder.name
    )
    expect(titles).toEqual(['C', 'Other', 'A', 'B'])
    await expect(store.moveEntry(ids[0]!, folder.id, 1_000_000)).rejects.toThrow()
  })
})

describe('readFolderTree', () => {
  it('lists variants with their base and reports unreadable entries', async () => {
    const folder = await store.createFolder('Trains', null)
    const base = await store.create({
      title: 'Unloader',
      kind: 'blueprint',
      folder: folder.id,
      string: encode({ blueprint: { item: 'blueprint', label: 'Unloader', version: 1 } })
    })
    const variant = await store.createVariant({ base: base.id, title: 'Iron' })
    const lost = await store.create({
      title: 'Lost',
      kind: 'blueprint',
      folder: folder.id,
      string: 'x'
    })
    const { rmSync } = await import('node:fs')
    rmSync(join(dir, 'entries', `${lost.id}.txt`))
    const tree: FolderTree = await store.readFolderTree(folder.id)
    expect(tree.unreadable).toEqual(['Lost'])
    expect(tree.children).toHaveLength(1)
    expect(tree.children[0]).toMatchObject({
      kind: 'blueprint',
      title: 'Unloader',
      variants: [{ title: 'Iron', variant: { base: base.id } }]
    })
    expect(variant.slot).toBeUndefined()
  })
})
