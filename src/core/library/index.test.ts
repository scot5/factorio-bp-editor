import { describe, expect, it } from 'vitest'
import {
  canMoveFolder,
  folderChildren,
  folderEntryCount,
  folderPath,
  folderSubtree,
  isLibraryId,
  libraryName,
  sanitizeLibraryIndex,
  searchLibrary,
  searchDescription,
  type LibraryEntry,
  type LibraryFolder,
  type LibraryIndex
} from '.'

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const folder = (n: number, name: string, parent: number | null = null): LibraryFolder => ({
  id: uuid(n),
  name,
  parent: parent === null ? null : uuid(parent)
})

const entry = (n: number, title: string, extra: Partial<LibraryEntry> = {}): LibraryEntry => ({
  id: uuid(n),
  title,
  kind: 'blueprint',
  folder: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: `2026-11-${String(n).padStart(2, '0')}T00:00:00.000Z`,
  ...extra
})

const index = (folders: LibraryFolder[], entries: LibraryEntry[]): LibraryIndex => ({
  version: 1,
  folders,
  entries
})

describe('ids and names', () => {
  it('accepts UUIDs only as ids', () => {
    expect(isLibraryId(uuid(1))).toBe(true)
    expect(isLibraryId('../../settings')).toBe(false)
    expect(isLibraryId(5)).toBe(false)
  })

  it('trims names and refuses empty or too long ones', () => {
    expect(libraryName('  Mall  ')).toBe('Mall')
    expect(libraryName('   ')).toBeNull()
    expect(libraryName('x'.repeat(101))).toBeNull()
  })

  it('keeps a trimmed description for search, or none', () => {
    expect(searchDescription('  a\nb ')).toBe('a\nb')
    expect(searchDescription('  ')).toBeUndefined()
    expect(searchDescription('x'.repeat(600))).toHaveLength(500)
  })
})

describe('sanitizeLibraryIndex', () => {
  it('keeps valid folders and entries, dropping bad ones and duplicates', () => {
    const clean = sanitizeLibraryIndex({
      version: 1,
      folders: [folder(1, 'Trains'), { id: 'bad', name: 'x', parent: null }, folder(1, 'Dup')],
      entries: [entry(2, 'Mall', { folder: uuid(1) }), { ...entry(3, ''), title: '' }]
    })
    expect(clean).toEqual(index([folder(1, 'Trains')], [entry(2, 'Mall', { folder: uuid(1) })]))
  })

  it('moves orphans to the root and breaks folder cycles', () => {
    const clean = sanitizeLibraryIndex({
      folders: [folder(1, 'A', 2), folder(2, 'B', 1), folder(3, 'C', 9)],
      entries: [entry(4, 'Lost', { folder: uuid(9) })]
    })
    expect(clean.folders.map((f) => f.parent)).toEqual([null, uuid(1), null])
    expect(clean.entries[0]!.folder).toBeNull()
  })

  it('reads anything else as an empty library', () => {
    expect(sanitizeLibraryIndex('nope')).toEqual(index([], []))
    expect(sanitizeLibraryIndex(null)).toEqual(index([], []))
  })
})

describe('folders', () => {
  const lib = index([folder(1, 'Trains'), folder(2, 'Stations', 1), folder(3, 'Malls')], [])

  it('lists a folder subtree and its path', () => {
    expect([...folderSubtree(lib, uuid(1))]).toEqual([uuid(1), uuid(2)])
    expect(folderPath(lib, uuid(2))).toBe('Trains › Stations')
    expect(folderPath(lib, null)).toBe('')
  })

  it('lists the subfolders of a folder by name and entries newest first, and counts entries below', () => {
    const withEntries = {
      ...lib,
      entries: [
        entry(4, 'Old', { folder: uuid(2) }),
        entry(5, 'Root'),
        entry(6, 'New', { folder: uuid(2) })
      ]
    }
    const root = folderChildren(withEntries, null)
    expect(root.folders.map((f) => f.name)).toEqual(['Malls', 'Trains'])
    expect(root.entries.map((e) => e.title)).toEqual(['Root'])
    expect(folderChildren(withEntries, uuid(2)).entries.map((e) => e.title)).toEqual(['New', 'Old'])
    expect(folderEntryCount(withEntries, uuid(1))).toBe(2)
  })

  it('never moves a folder into itself or below it', () => {
    expect(canMoveFolder(lib, uuid(1), uuid(2))).toBe(false)
    expect(canMoveFolder(lib, uuid(1), uuid(1))).toBe(false)
    expect(canMoveFolder(lib, uuid(2), uuid(3))).toBe(true)
    expect(canMoveFolder(lib, uuid(2), null)).toBe(true)
  })
})

describe('searchLibrary', () => {
  const lib = index(
    [folder(1, 'Trains')],
    [
      entry(2, 'Iron station', { folder: uuid(1) }),
      entry(3, 'Copper mine', { description: 'Smelts iron too' }),
      entry(4, 'Green circuits')
    ]
  )

  it('matches every word in title, description or folder path, newest first', () => {
    expect(searchLibrary(lib, 'IRON').map((e) => e.title)).toEqual(['Copper mine', 'Iron station'])
    expect(searchLibrary(lib, 'trains iron').map((e) => e.title)).toEqual(['Iron station'])
    expect(searchLibrary(lib, '  ')).toEqual([])
  })
})
