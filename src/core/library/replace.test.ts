import { describe, expect, it } from 'vitest'
import type { JsonObject } from '../codec'
import { explodeBook } from './book'
import { emptyLibrary, type LibraryEntry, type LibraryFolder, type LibraryIndex } from './index'
import {
  addedCounts,
  keptSlots,
  matchedEntries,
  matchFolder,
  matchLeftovers,
  replacedFolderName,
  replaceInput
} from './replace'

/** Replacing a folder from a book (docs/spec/08-library.md § Replacing a folder). */

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const NOW = '2026-12-10T00:00:00.000Z'

const folder = (n: number, name: string, parent: string | null, slot: number): LibraryFolder => ({
  id: id(n),
  name,
  parent,
  slot
})
const entry = (
  n: number,
  title: string,
  folderId: string,
  slot: number,
  kind: LibraryEntry['kind'] = 'blueprint'
): LibraryEntry => ({
  id: id(n),
  title,
  kind,
  folder: folderId,
  slot,
  createdAt: NOW,
  updatedAt: NOW
})

const bp = (label: string | undefined, index: number): JsonObject => ({
  blueprint: { item: 'blueprint', ...(label === undefined ? {} : { label }), version: 1 },
  index
})
const book = (label: string, slots: JsonObject[]): JsonObject => ({
  blueprints: slots,
  item: 'blueprint-book',
  label,
  active_index: 0,
  version: 1
})

function library(folders: LibraryFolder[], entries: LibraryEntry[]): LibraryIndex {
  return { ...emptyLibrary(), folders, entries }
}

const root = folder(1, 'Trains', null, 0)

describe('matchFolder', () => {
  it('matches by label first, wherever the item moved, then by slot', () => {
    const index = library(
      [root],
      [
        entry(2, 'Unloader', root.id, 0),
        entry(3, 'Loader', root.id, 1),
        entry(4, 'Old', root.id, 2)
      ]
    )
    const pasted = explodeBook(
      book('Trains', [bp('Loader', 0), bp('Unloader', 1), bp('Renamed', 2), bp('New', 3)])
    ).root
    const match = matchFolder(index, root, pasted)
    expect(match.entries.map((p) => [p.entry.title, p.part.title, p.by, p.path])).toEqual([
      ['Loader', 'Loader', 'label', [0]],
      ['Unloader', 'Unloader', 'label', [1]],
      ['Old', 'Renamed', 'slot', [2]]
    ])
    expect(match.added.map((c) => c.slot)).toEqual([3])
    expect(match.left).toEqual([])
  })

  it('pairs items of one label in slot order, and never a blueprint with a planner', () => {
    const index = library(
      [root],
      [
        entry(2, 'Same', root.id, 0),
        entry(3, 'Same', root.id, 1),
        entry(4, 'Planner', root.id, 2, 'deconstruction_planner')
      ]
    )
    const pasted = explodeBook(
      book('Trains', [bp('Same', 0), bp('Same', 1), bp(undefined, 2)])
    ).root
    const match = matchFolder(index, root, pasted)
    expect(match.entries.map((p) => [p.entry.id, p.path])).toEqual([
      [id(2), [0]],
      [id(3), [1]]
    ])
    expect(match.added).toHaveLength(1)
    expect(match.left.map((c) => c.slot)).toEqual([2])
  })

  it('matches nested books with subfolders and finds leftovers at every depth', () => {
    const sub = folder(5, 'Stations', root.id, 1)
    const index = library(
      [root, sub],
      [entry(2, 'A', root.id, 0), entry(6, 'S1', sub.id, 0), entry(7, 'Gone', sub.id, 1)]
    )
    const pasted = explodeBook(
      book('Trains', [
        bp('A', 0),
        { blueprint_book: book('Stations', [bp('S1', 0), bp('S2', 4)]), index: 1 },
        { blueprint_book: book('Extra', [bp('X', 0)]), index: 2 }
      ])
    ).root
    const match = matchFolder(index, root, pasted)
    expect(match.folders.map((f) => [f.match.folder.id, f.match.path, f.by])).toEqual([
      [sub.id, [1], 'label']
    ])
    expect(matchedEntries(match).map((p) => [p.entry.title, p.path])).toEqual([
      ['A', [0]],
      ['S1', [1, 0]]
    ])
    expect(matchLeftovers(match).map((l) => [l.folder.name, l.child.slot])).toEqual([
      ['Stations', 1]
    ])
    expect(addedCounts(match)).toEqual({ entries: 2, folders: 1 })
  })

  it('leaves an old book entry that was never converted over', () => {
    const index = library([root], [entry(2, 'Book', root.id, 0, 'blueprint_book')])
    const match = matchFolder(index, root, explodeBook(book('Trains', [bp('Book', 0)])).root)
    expect(match.entries).toEqual([])
    expect(match.left).toHaveLength(1)
  })
})

describe('replacedFolderName', () => {
  const part = explodeBook(book('New label', [])).root
  it('follows the label when the name was the old one', () => {
    expect(replacedFolderName({ ...root, book: book('Trains', []) }, part)).toBe('New label')
  })
  it('keeps a name the user gave, and the name of a folder made in the app', () => {
    expect(replacedFolderName({ ...root, name: 'Mine', book: book('Trains', []) }, part)).toBe(
      'Mine'
    )
    expect(replacedFolderName(root, part)).toBe('Trains')
  })
})

describe('keptSlots', () => {
  it('keeps free slots and moves the rest past the highest', () => {
    expect(keptSlots([0, 1, 5], [1, 3, 5])).toEqual([6, 3, 7])
    expect(keptSlots([], [2, 2])).toEqual([2, 3])
  })
})

describe('replaceInput', () => {
  it('lists the matches by book path, with names that follow the label', () => {
    const sub: LibraryFolder = {
      ...folder(5, 'Stations', root.id, 1),
      book: book('Stations', [])
    }
    const index = library([root, sub], [entry(2, 'A', root.id, 0), entry(6, 'S1', sub.id, 3)])
    const raw = book('Trains', [
      bp('A', 0),
      { blueprint_book: book('Stations', [bp('Renamed', 3)]), index: 1 }
    ])
    const match = matchFolder(index, root, explodeBook(raw).root)
    const input = replaceInput(
      raw,
      match,
      (p) => (p.part.title === p.entry.title ? {} : { title: p.part.title }),
      [id(9)]
    )
    expect(input).toEqual({
      book: raw,
      matches: {
        '0': { type: 'entry', id: id(2) },
        '1': { type: 'folder', id: sub.id },
        '1/3': { type: 'entry', id: id(6), title: 'Renamed' }
      },
      remove: [id(9)]
    })
  })
})
