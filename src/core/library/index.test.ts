import { describe, expect, it } from 'vitest'
import {
  canMoveFolder,
  conversionNotice,
  entryPath,
  folderEntryCount,
  folderPath,
  folderSubtree,
  isLibraryId,
  libraryName,
  MAX_SLOT,
  nextFreeSlot,
  placeInSlot,
  slotChildren,
  sanitizeLibraryIndex,
  searchLibrary,
  searchDescription,
  variantsOf,
  type BookConversion,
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
  version: 2,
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
    expect(clean).toEqual(
      index(
        [{ ...folder(1, 'Trains'), slot: 0 }],
        [{ ...entry(2, 'Mall', { folder: uuid(1) }), slot: 0 }]
      )
    )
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

  it('counts the entries below a folder', () => {
    const withEntries = {
      ...lib,
      entries: [
        entry(4, 'Old', { folder: uuid(2) }),
        entry(5, 'Root'),
        entry(6, 'New', { folder: uuid(2) })
      ]
    }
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

describe('variants', () => {
  const base = entry(2, 'Unloader', { folder: uuid(1) })
  const variant = (n: number, title: string, extra: Partial<LibraryEntry> = {}): LibraryEntry =>
    entry(n, title, { kind: 'variant', base: uuid(2), folder: uuid(1), ...extra })

  it('keeps variants of blueprint entries, in their base’s folder', () => {
    const clean = sanitizeLibraryIndex({
      folders: [folder(1, 'Trains')],
      entries: [base, variant(3, 'Iron', { folder: null })]
    })
    expect(clean.entries).toEqual([{ ...base, slot: 0 }, variant(3, 'Iron')])
  })

  it('drops variants without a base, of a missing base or of a non-blueprint', () => {
    const book = entry(4, 'Book', { kind: 'blueprint_book' })
    const clean = sanitizeLibraryIndex({
      folders: [folder(1, 'Trains')],
      entries: [
        base,
        book,
        variant(5, 'No base', { base: undefined }),
        variant(6, 'Missing', { base: uuid(99) }),
        variant(7, 'Of a book', { base: uuid(4) }),
        variant(8, 'Of a variant', { base: uuid(3) }),
        entry(9, 'Not a variant', { base: uuid(2) })
      ]
    })
    expect(clean.entries.map((e) => e.title)).toEqual(['Unloader', 'Book', 'Not a variant'])
    expect(clean.entries[2]).not.toHaveProperty('base')
  })

  it('keeps at most 1,000 variants per base', () => {
    const many = Array.from({ length: 1_001 }, (_, i) => variant(100 + i, `V${i}`))
    const clean = sanitizeLibraryIndex({ folders: [folder(1, 'Trains')], entries: [base, ...many] })
    expect(clean.entries).toHaveLength(1_001)
  })

  it('lists variants under their base by title, not in the folder', () => {
    const lib = index(
      [folder(1, 'Trains')],
      [base, variant(3, 'Iron'), variant(4, 'Copper'), entry(5, 'Other', { folder: uuid(1) })]
    )
    expect(variantsOf(lib, uuid(2)).map((e) => e.title)).toEqual(['Copper', 'Iron'])
    const titles = slotChildren(lib, uuid(1)).map((c) => c.type === 'entry' && c.entry.title)
    expect(titles).toEqual(['Unloader', 'Other'])
  })

  it('finds variants by title and by their base, showing the base in the path', () => {
    const lib = index([folder(1, 'Trains')], [base, variant(3, 'Iron')])
    const found = searchLibrary(lib, 'unloader')
    expect(found.map((e) => e.title)).toEqual(['Iron', 'Unloader'])
    expect(entryPath(lib, found[0]!)).toBe('Trains › Unloader')
    expect(entryPath(lib, base)).toBe('Trains')
  })
})

describe('slots', () => {
  const titleOf = (c: ReturnType<typeof slotChildren>[number]): string =>
    c.type === 'folder' ? c.folder.name : c.entry.title

  it('numbers a version 1 index in the order the panel showed it', () => {
    const clean = sanitizeLibraryIndex({
      version: 1,
      folders: [folder(1, 'Trains'), folder(2, 'Malls'), folder(3, 'Inner', 1)],
      entries: [entry(4, 'Old'), entry(6, 'New'), entry(5, 'In trains', { folder: uuid(1) })]
    })
    expect(slotChildren(clean, null).map((c) => [titleOf(c), c.slot])).toEqual([
      ['Malls', 0],
      ['Trains', 1],
      ['New', 2],
      ['Old', 3]
    ])
    expect(slotChildren(clean, uuid(1)).map((c) => [titleOf(c), c.slot])).toEqual([
      ['Inner', 0],
      ['In trains', 1]
    ])
  })

  it('keeps the first of a taken slot and moves the rest after the highest', () => {
    const clean = sanitizeLibraryIndex({
      version: 2,
      folders: [{ ...folder(1, 'A'), slot: 5 }],
      entries: [
        { ...entry(2, 'B'), slot: 5 },
        { ...entry(3, 'C'), slot: 2 },
        entry(4, 'No slot'),
        { ...entry(5, 'Bad slot'), slot: -1 }
      ]
    })
    expect(clean.entries.map((e) => e.title)).toEqual(['B', 'C', 'No slot'])
    expect(slotChildren(clean, null).map((c) => [titleOf(c), c.slot])).toEqual([
      ['C', 2],
      ['A', 5],
      ['B', 6],
      ['No slot', 7]
    ])
  })

  it('keeps repaired slots within the slot limit', () => {
    const clean = sanitizeLibraryIndex({
      version: 2,
      folders: [],
      entries: [
        { ...entry(1, 'A'), slot: MAX_SLOT },
        { ...entry(2, 'B'), slot: MAX_SLOT },
        entry(3, 'C')
      ]
    })
    expect(clean.entries.map((e) => e.slot)).toEqual([MAX_SLOT, 0, 1])
  })

  it('gives variants no slot', () => {
    const clean = sanitizeLibraryIndex({
      version: 2,
      folders: [],
      entries: [
        { ...entry(1, 'Base'), slot: 3 },
        { ...entry(2, 'V', { kind: 'variant', base: uuid(1) }), slot: 3 }
      ]
    })
    expect(clean.entries.map((e) => e.slot)).toEqual([3, undefined])
  })

  it('keeps a folder book and drops a bad one', () => {
    const book = { blueprints: [], item: 'blueprint-book', label: 'Trains', version: 1 }
    const clean = sanitizeLibraryIndex({
      version: 2,
      folders: [
        { ...folder(1, 'Trains'), slot: 0, book },
        { ...folder(2, 'Full'), slot: 1, book: { ...book, blueprints: [{}] } },
        { ...folder(3, 'Other'), slot: 2, book: { item: 'blueprint' } },
        { ...folder(4, 'Huge'), slot: 3, book: { label: 'x'.repeat(1024 * 1024) } },
        // Fewer than 1 MB characters, but more than 1 MB as UTF-8.
        { ...folder(5, 'Wide'), slot: 4, book: { label: '界'.repeat(400_000) } }
      ],
      entries: []
    })
    expect(clean.folders.map((f) => f.book)).toEqual([
      book,
      undefined,
      undefined,
      undefined,
      undefined
    ])
  })

  it('picks the slot after the highest, or the lowest free one past the limit', () => {
    const lib = index(
      [{ ...folder(1, 'A'), slot: 4 }],
      [
        { ...entry(2, 'B'), slot: 1 },
        { ...entry(3, 'In A', { folder: uuid(1) }), slot: 0 }
      ]
    )
    expect(nextFreeSlot(lib, null)).toBe(5)
    expect(nextFreeSlot(lib, uuid(1))).toBe(1)
    expect(nextFreeSlot(index([], []), null)).toBe(0)
    const full = index([{ ...folder(1, 'A'), slot: MAX_SLOT }], [{ ...entry(2, 'B'), slot: 0 }])
    expect(nextFreeSlot(full, null)).toBe(1)
  })
})

describe('placeInSlot', () => {
  const book = (active: number): LibraryFolder['book'] => ({
    blueprints: [],
    item: 'blueprint-book',
    active_index: active
  })
  const lib = (active = 0): LibraryIndex =>
    index(
      [{ ...folder(1, 'Book'), slot: 0, book: book(active) }],
      [0, 1, 2, 5].map((slot, i) => ({ ...entry(10 + i, `E${slot}`, { folder: uuid(1) }), slot }))
    )
  const order = (l: LibraryIndex): [string, number][] =>
    slotChildren(l, uuid(1)).map((c) => [c.type === 'entry' ? c.entry.title : '', c.slot])

  it('takes the slot, moving the later ones up to the first gap', () => {
    const l = lib()
    const moved = l.entries[2]! // E2
    expect(placeInSlot(l, uuid(1), moved, 0)).toBe(true)
    expect(order(l)).toEqual([
      ['E2', 0],
      ['E0', 1],
      ['E1', 2],
      ['E5', 5]
    ])
  })

  it('stops shifting at a gap', () => {
    const l = lib()
    const outsider = { ...entry(20, 'New'), slot: 0 }
    l.entries.push(outsider)
    expect(placeInSlot(l, uuid(1), outsider, 2)).toBe(true)
    outsider.folder = uuid(1)
    expect(order(l)).toEqual([
      ['E0', 0],
      ['E1', 1],
      ['New', 2],
      ['E2', 3],
      ['E5', 5]
    ])
  })

  it('makes the active slot follow its item', () => {
    const shifted = lib(1)
    placeInSlot(shifted, uuid(1), shifted.entries[3]!, 0) // E5 to the front: E0, E1, E2 move up
    expect(shifted.folders[0]!.book!['active_index']).toBe(2)
    const self = lib(5)
    placeInSlot(self, uuid(1), self.entries[3]!, 3) // the active E5 itself moves
    expect(self.folders[0]!.book!['active_index']).toBe(3)
  })

  it('refuses slots past the limit, changing nothing', () => {
    const l = index(
      [],
      [
        { ...entry(1, 'A'), slot: MAX_SLOT },
        { ...entry(2, 'B'), slot: 0 }
      ]
    )
    expect(placeInSlot(l, null, l.entries[1]!, MAX_SLOT)).toBe(false)
    expect(l.entries.map((e) => e.slot)).toEqual([MAX_SLOT, 0])
    expect(placeInSlot(l, null, l.entries[1]!, -1)).toBe(false)
  })
})

describe('conversionNotice', () => {
  const report = (converted: string[], failed: string[] = []): BookConversion => ({
    converted,
    failed,
    backup: 'backup-books-2026-12-09T10-00-00Z'
  })

  it('names one book, counts several, and says where the old files are', () => {
    expect(conversionNotice(report(['Trains']))).toBe(
      'The blueprint book “Trains” is now a folder. Its old files are in the library folder’s “backup-books-2026-12-09T10-00-00Z” folder.'
    )
    expect(conversionNotice(report(['A', 'B']))).toMatch(/^2 blueprint books are now folders\. /)
  })

  it('names the books that stay books', () => {
    expect(conversionNotice(report([], ['Bad']))).toBe(
      '“Bad” could not be converted, so it stays a book.'
    )
    expect(conversionNotice(report([], ['X', 'Y']))).toBe(
      '“X”, “Y” could not be converted, so they stay books.'
    )
  })

  it('says when the old files could not be moved', () => {
    expect(conversionNotice({ ...report(['A', 'B']), movedOld: false })).toContain(
      'Their old files could not be moved to'
    )
  })

  it('says nothing without a report or anything in it', () => {
    expect(conversionNotice(null)).toBeNull()
    expect(conversionNotice(report([]))).toBeNull()
  })
})
