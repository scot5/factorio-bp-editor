import { describe, expect, it } from 'vitest'
import type { LibraryEntry, LibraryIndex } from '../library'
import { cycleMessage, directUsers, reaches, sourcesOf } from './graph'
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

const index = (...entries: LibraryEntry[]): LibraryIndex => ({ version: 1, folders: [], entries })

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
