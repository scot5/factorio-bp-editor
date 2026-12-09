import { describe, expect, it } from 'vitest'
import type { JsonObject } from '../codec'
import { assembleBook, bookName, editBookShell, explodeBook, type BookChildPart } from './book'
import { MAX_SLOT } from './index'

const blueprint = (label?: string, version = 1): JsonObject => ({
  item: 'blueprint',
  ...(label === undefined ? {} : { label }),
  version
})

const book = (blueprints: JsonObject[], extra: JsonObject = {}): JsonObject => ({
  blueprints,
  item: 'blueprint-book',
  ...extra,
  active_index: 0,
  version: 5
})

const slotsOf = (children: BookChildPart[]): number[] => children.map((c) => c.slot)

describe('bookName', () => {
  it('is the trimmed label, cut to 100 characters', () => {
    expect(bookName({ label: '  Trains  ' })).toBe('Trains')
    expect(bookName({ label: 'x'.repeat(150) })).toBe('x'.repeat(100))
  })

  it('is plain text, as document titles', () => {
    expect(bookName({ label: '[item=iron-plate] Smelting [color=red]hot[/color]' })).toBe(
      'iron-plate Smelting hot'
    )
  })

  it('is "Blueprint book" without a label', () => {
    expect(bookName({})).toBe('Blueprint book')
    expect(bookName({ label: '   ' })).toBe('Blueprint book')
    expect(bookName({ label: 3 })).toBe('Blueprint book')
  })
})

describe('explodeBook', () => {
  it('makes a folder per book and an entry per item, with their slots', () => {
    const nested = book([{ blueprint: blueprint('Inner'), index: 0 }], { label: 'Sub' })
    const { root, skipped, moved } = explodeBook(
      book(
        [
          { blueprint: blueprint('Smelting'), index: 0 },
          { blueprint_book: nested, index: 4 },
          { upgrade_planner: { settings: {}, item: 'upgrade-planner', version: 1 }, index: 7 }
        ],
        { label: 'Main', description: 'All of it' }
      )
    )
    expect([skipped, moved]).toEqual([0, 0])
    expect(root.name).toBe('Main')
    expect(root.book).toEqual({
      blueprints: [],
      item: 'blueprint-book',
      label: 'Main',
      description: 'All of it',
      active_index: 0,
      version: 5
    })
    expect(slotsOf(root.children)).toEqual([0, 4, 7])
    const [first, sub, planner] = root.children
    expect(first).toMatchObject({ type: 'entry', kind: 'blueprint', title: 'Smelting' })
    expect(sub).toMatchObject({ type: 'folder', name: 'Sub' })
    expect(sub?.type === 'folder' && sub.children[0]).toMatchObject({ title: 'Inner' })
    expect(planner).toMatchObject({ kind: 'upgrade_planner', title: 'Upgrade planner' })
  })

  it('keeps the description for search', () => {
    const { root } = explodeBook(
      book([{ blueprint: { ...blueprint('A'), description: `  ${'d'.repeat(600)}` }, index: 0 }])
    )
    expect(root.children[0]).toMatchObject({ description: 'd'.repeat(500) })
  })

  it('does not change the book', () => {
    const input = book([{ blueprint: blueprint('A'), index: 0 }])
    const before = JSON.stringify(input)
    const { root } = explodeBook(input)
    ;(root.children[0] as { item: JsonObject }).item['label'] = 'changed'
    root.book['label'] = 'changed'
    expect(JSON.stringify(input)).toBe(before)
  })

  it('leaves out slots without an item or a whole-number index, and counts them', () => {
    const { root, skipped } = explodeBook(
      book([
        { index: 0 },
        { blueprint: blueprint('A'), index: 1.5 },
        { blueprint: blueprint('B'), index: -1 },
        { blueprint: blueprint('C') },
        'nonsense' as unknown as JsonObject,
        { blueprint: blueprint('D'), index: 2 }
      ])
    )
    expect(skipped).toBe(5)
    expect(root.children.map((c) => c.type === 'entry' && c.title)).toEqual(['D'])
  })

  it('moves a slot whose index is taken to the next free one', () => {
    const { root, moved } = explodeBook(
      book([
        { blueprint: blueprint('A'), index: 3 },
        { blueprint: blueprint('B'), index: 3 },
        { blueprint: blueprint('C'), index: 1 }
      ])
    )
    expect(moved).toBe(1)
    expect(root.children.map((c) => [c.type === 'entry' && c.title, c.slot])).toEqual([
      ['A', 3],
      ['C', 1],
      ['B', 4]
    ])
  })

  it('moves a slot past the slot limit to the lowest free one', () => {
    const { root, skipped, moved } = explodeBook(
      book([
        { blueprint: blueprint('Far'), index: MAX_SLOT + 1 },
        { blueprint: blueprint('A'), index: 0 }
      ])
    )
    expect([skipped, moved]).toEqual([0, 1])
    expect(root.children.map((c) => [c.type === 'entry' && c.title, c.slot])).toEqual([
      ['A', 0],
      ['Far', 1]
    ])
  })

  it('keeps a moved slot within the slot limit', () => {
    const { root, moved } = explodeBook(
      book([
        { blueprint: blueprint('A'), index: MAX_SLOT },
        { blueprint: blueprint('B'), index: MAX_SLOT }
      ])
    )
    expect(moved).toBe(1)
    expect(slotsOf(root.children)).toEqual([MAX_SLOT, 0])
  })

  it('keeps a __proto__ key as a key through a round trip', () => {
    const input = JSON.parse(
      '{"blueprints":[{"blueprint":{"item":"blueprint","__proto__":{"a":1},"version":1},"index":0,"__proto__":2}],"item":"blueprint-book","__proto__":3,"version":1}'
    ) as JsonObject
    const { root } = explodeBook(input)
    const assembled = assembleBook(
      {
        name: root.name,
        book: root.book,
        children: root.children.map((c) =>
          c.type === 'entry'
            ? { slot: c.slot, slotShell: c.slotShell, kind: c.kind, item: c.item }
            : { slot: c.slot, kind: 'folder', folder: { name: c.name, children: [] } }
        )
      },
      1
    )
    expect(JSON.stringify(assembled)).toBe(JSON.stringify(input))
  })

  it('keeps an unusual slot object as a shell', () => {
    const { root } = explodeBook(
      book([
        { index: 0, blueprint: blueprint('A') },
        { blueprint: blueprint('B'), index: 1, extra: true }
      ])
    )
    expect(root.children[0]?.slotShell).toEqual({ index: 0, blueprint: null })
    expect(root.children[1]?.slotShell).toEqual({ blueprint: null, index: 1, extra: true })
  })
})

describe('assembleBook', () => {
  it('writes the slots in slot order into the folder book', () => {
    const shell = { blueprints: [], item: 'blueprint-book', label: 'Main', version: 9 }
    const assembled = assembleBook(
      {
        name: 'Main',
        book: shell,
        children: [
          { slot: 5, kind: 'blueprint', item: blueprint('B') },
          { slot: 2, kind: 'blueprint', item: blueprint('A') }
        ]
      },
      1
    )
    expect(assembled).toEqual({
      blueprints: [
        { blueprint: blueprint('A'), index: 2 },
        { blueprint: blueprint('B'), index: 5 }
      ],
      item: 'blueprint-book',
      label: 'Main',
      version: 9
    })
    expect(shell.blueprints).toEqual([])
  })

  it('puts a missing blueprints key where the game writes it', () => {
    const assembled = assembleBook(
      { name: 'x', book: { item: 'blueprint-book', label: 'x', version: 1 }, children: [] },
      1
    )
    expect(Object.keys(assembled)).toEqual(['blueprints', 'item', 'label', 'version'])
  })

  it('makes a new book for a folder without one, with the highest item version', () => {
    const assembled = assembleBook(
      {
        name: 'Made here',
        children: [
          { slot: 0, kind: 'blueprint', item: blueprint('A', 7) },
          { slot: 1, kind: 'folder', folder: { name: 'Empty', children: [] } }
        ]
      },
      3
    )
    expect(assembled).toEqual({
      blueprints: [
        { blueprint: blueprint('A', 7), index: 0 },
        {
          blueprint_book: {
            blueprints: [],
            item: 'blueprint-book',
            label: 'Empty',
            active_index: 0,
            version: 3
          },
          index: 1
        }
      ],
      item: 'blueprint-book',
      label: 'Made here',
      active_index: 0,
      version: 7
    })
  })

  it('writes a slot into its shell, and ignores a shell without the item key', () => {
    const assembled = assembleBook(
      {
        name: 'x',
        children: [
          {
            slot: 4,
            slotShell: { index: 0, blueprint: null, extra: 1 },
            kind: 'blueprint',
            item: blueprint('A')
          },
          { slot: 6, slotShell: { index: 0 }, kind: 'blueprint', item: blueprint('B') }
        ]
      },
      1
    )
    expect(assembled['blueprints']).toEqual([
      { index: 4, blueprint: blueprint('A'), extra: 1 },
      { blueprint: blueprint('B'), index: 6 }
    ])
    expect(Object.keys((assembled['blueprints'] as JsonObject[])[0]!)).toEqual([
      'index',
      'blueprint',
      'extra'
    ])
  })
})

describe('editBookShell', () => {
  const shell = {
    blueprints: [],
    item: 'blueprint-book',
    label: 'Main',
    description: 'Old',
    active_index: 0,
    version: 3
  }

  it('sets the description, icons and active slot where the game writes them', () => {
    const book = editBookShell(
      { blueprints: [], item: 'blueprint-book', label: 'A', version: 1 },
      'A',
      {
        description: 'Hi',
        icons: [{ name: 'iron-plate' }, undefined, { type: 'virtual', name: 'signal-A' }],
        activeSlot: 4
      }
    )
    expect(book).toEqual({
      blueprints: [],
      item: 'blueprint-book',
      label: 'A',
      description: 'Hi',
      icons: [
        { signal: { name: 'iron-plate' }, index: 1 },
        { signal: { type: 'virtual', name: 'signal-A' }, index: 3 }
      ],
      active_index: 4,
      version: 1
    })
  })

  it('removes an empty description and keeps the shell it was given', () => {
    const book = editBookShell(shell, 'Main', { description: '', label: 'Renamed' })
    expect(book).toEqual({ ...shell, label: 'Renamed', description: undefined })
    expect(Object.keys(book)).not.toContain('description')
    expect(shell.description).toBe('Old')
  })

  it('makes a book for a folder without one, labelled with its name', () => {
    expect(editBookShell(undefined, 'Trains', { activeSlot: 2 })).toEqual({
      blueprints: [],
      item: 'blueprint-book',
      label: 'Trains',
      active_index: 2
    })
  })
})
