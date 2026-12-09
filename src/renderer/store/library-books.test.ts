import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encode, type JsonObject } from '@core/codec'
import { emptyLibrary, type BookImport, type FolderTree } from '@core/library'

/** Folders as books in the renderer (docs/spec/08-library.md § Folders and books). */

const folder = { id: '00000000-0000-4000-8000-000000000001', name: 'Main', parent: null, slot: 0 }
const importBook = vi.fn<(parent: string | null, book: JsonObject) => Promise<unknown>>()
vi.stubGlobal('window', {
  api: {
    library: {
      list: () => Promise.resolve({ ok: true, value: emptyLibrary() }),
      takeConversion: () => Promise.resolve({ ok: true, value: null }),
      importBook
    }
  }
})

const { importBookString, exportFolderAs } = await import('./library-books')
const { useLibrary } = await import('./library')

const result = (extra: Partial<BookImport> = {}): unknown => ({
  ok: true,
  value: { folder, folders: 1, entries: 1, skipped: 0, moved: 0, ...extra }
})
const book = encode({
  blueprint_book: {
    blueprints: [{ blueprint: { item: 'blueprint', label: 'A', version: 1 }, index: 0 }],
    item: 'blueprint-book',
    version: 1
  }
})

beforeEach(() => {
  importBook.mockReset()
  useLibrary.setState({ folder: null, expanded: {} })
})

describe('importBookString', () => {
  it('imports the decoded book into the folder and selects the new folder', async () => {
    importBook.mockResolvedValue(result())
    const parent = '00000000-0000-4000-8000-000000000009'
    expect(await importBookString(book, parent)).toEqual({ ok: true })
    expect(importBook).toHaveBeenCalledWith(
      parent,
      expect.objectContaining({ item: 'blueprint-book' })
    )
    expect(useLibrary.getState().folder).toBe(folder.id)
    expect(useLibrary.getState().expanded[parent]).toBe(true)
  })

  it('says what was left out or moved', async () => {
    importBook.mockResolvedValue(result({ skipped: 2, moved: 1 }))
    expect(await importBookString(book, null)).toEqual({
      ok: true,
      warning:
        '2 slots held nothing readable and were left out. 1 slot shared its index with another and moved to a free one.'
    })
  })

  it('refuses what is no book or no string, without calling main', async () => {
    const blueprint = encode({ blueprint: { item: 'blueprint', version: 1 } })
    expect(await importBookString(blueprint, null)).toMatchObject({
      ok: false,
      message: expect.stringContaining('no blueprint book')
    })
    expect(await importBookString('nonsense', null)).toMatchObject({ ok: false })
    expect(importBook).not.toHaveBeenCalled()
  })

  it('passes on a library error', async () => {
    importBook.mockResolvedValue({ ok: false, message: 'The library is full.' })
    expect(await importBookString(book, null)).toEqual({
      ok: false,
      message: 'The library is full.'
    })
  })
})

describe('exportFolderAs', () => {
  it('names what could not be read', () => {
    const tree: FolderTree = {
      name: 'Main',
      children: [{ slot: 0, kind: 'blueprint', title: 'Broken', string: 'x', variants: [] }],
      unreadable: ['Lost']
    }
    const out = exportFolderAs(tree, 'base', undefined)
    expect(out.warnings).toEqual([
      'Lost: it could not be read, so it was left out.',
      'Broken: it could not be read, so it was left out.'
    ])
    expect(out.envelope).toMatchObject({ blueprint_book: { label: 'Main', blueprints: [] } })
  })
})
