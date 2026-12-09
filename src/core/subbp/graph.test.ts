import { describe, expect, it } from 'vitest'
import type { LibraryEntry, LibraryIndex } from '../library'
import { cycleMessage, directUsers, reaches, sourcesOf, usersInOrder } from './graph'
import type { Instance } from './types'

const id = (n: number): string => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`

function entry(n: number, title: string, more: Partial<LibraryEntry> = {}): LibraryEntry {
  return {
    id: id(n),
    title,
    kind: 'blueprint',
    folder: null,
    createdAt: '',
    updatedAt: '',
    ...more
  }
}

const index = (...entries: LibraryEntry[]): LibraryIndex => ({ version: 2, folders: [], entries })

// Unloader (1) with variant Iron unloader (2); Station (3) uses Iron unloader;
// Train grid (4) uses Station and Unloader; Loose (5) uses nothing.
const library = index(
  entry(1, 'Unloader'),
  entry(2, 'Iron unloader', { kind: 'variant', base: id(1) }),
  entry(3, 'Station', { uses: [id(2)] }),
  entry(4, 'Train grid', { uses: [id(3), id(1)] }),
  entry(5, 'Loose')
)

describe('sub-blueprint graph (11 § Library)', () => {
  it('lists the sources of instances once each', () => {
    const at = (source: string): Instance => ({ source }) as Instance
    expect(sourcesOf({ '': [at('a'), at('b'), at('a')], '0/1': [at('c')] })).toEqual([
      'a',
      'b',
      'c'
    ])
    expect(sourcesOf(undefined)).toEqual([])
  })

  it('follows uses and a variant’s base, at any depth', () => {
    expect(reaches(library, id(4), id(1))).toBe(true) // grid → station → iron → unloader
    expect(reaches(library, id(2), id(1))).toBe(true)
    expect(reaches(library, id(1), id(4))).toBe(false)
    expect(reaches(library, id(5), id(5))).toBe(true)
  })

  it('names the cycle a placement would close', () => {
    expect(cycleMessage(library, id(3), id(4))).toBe(
      'Train grid already uses Station, so it cannot go inside Station.'
    )
    expect(cycleMessage(library, id(1), id(2))).toBe(
      'Iron unloader is a variant of Unloader, so it cannot go inside Unloader.'
    )
    expect(cycleMessage(library, id(5), id(5))).toBe('Loose cannot go inside itself.')
    // A diamond is no cycle.
    expect(cycleMessage(library, id(4), id(2))).toBeUndefined()
    expect(cycleMessage(library, id(5), id(4))).toBeUndefined()
  })

  it('lists direct users, counting users of a blueprint’s variants', () => {
    expect(directUsers(library, id(1)).map((e) => e.title)).toEqual(['Station', 'Train grid'])
    expect(directUsers(library, id(2)).map((e) => e.title)).toEqual(['Station'])
    expect(directUsers(library, id(4))).toEqual([])
  })
})

describe('update order (11 § Propagation on save)', () => {
  const rows = (lib: LibraryIndex, n: number): [string, string[]][] =>
    usersInOrder(lib, id(n)).map((r) => [r.entry.title, r.after.map((a) => a.slice(-1))])

  it('lists every user of a chain of three, sources first', () => {
    // Unloader → Iron unloader → Station → Train grid, and the grid uses Unloader directly too.
    expect(rows(library, 1)).toEqual([
      ['Station', []],
      ['Train grid', ['3']]
    ])
    // Saving the variant reaches the same users.
    expect(rows(library, 2)).toEqual([
      ['Station', []],
      ['Train grid', ['3']]
    ])
    expect(rows(library, 3)).toEqual([['Train grid', []]])
    expect(rows(library, 4)).toEqual([])
  })

  it('orders a diamond by use, not by title', () => {
    // Cell (1) is in A wing (2) and B wing (3); Hub (4) holds both wings; Annex (5) holds Hub.
    const diamond = index(
      entry(1, 'Cell'),
      entry(5, 'Annex', { uses: [id(4)] }),
      entry(4, 'Hub', { uses: [id(2), id(3)] }),
      entry(3, 'B wing', { uses: [id(1)] }),
      entry(2, 'A wing', { uses: [id(1)] })
    )
    expect(rows(diamond, 1)).toEqual([
      ['A wing', []],
      ['B wing', []],
      ['Hub', ['2', '3']],
      ['Annex', ['4']]
    ])
  })

  it('counts a user of a variant of a user as coming after it', () => {
    // Station (3) has a variant (6); Depot (7) uses that variant.
    const lib = index(
      ...library.entries,
      entry(6, 'Iron station', { kind: 'variant', base: id(3) }),
      entry(7, 'Depot', { uses: [id(6)] })
    )
    expect(rows(lib, 1)).toEqual([
      ['Station', []],
      ['Depot', ['3']],
      ['Train grid', ['3']]
    ])
  })
})
