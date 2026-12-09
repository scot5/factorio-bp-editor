import { describe, expect, it } from 'vitest'
import { encode, type JsonObject } from '../codec'
import { emptyVariant } from '../variants'
import { exportFolder, hasVariants, type FolderTree, type FolderTreeChild } from './export'

const string = (label: string): string =>
  encode({ blueprint: { item: 'blueprint', label, version: 4 } })

const entry = (slot: number, label: string, variants: string[] = []): FolderTreeChild => ({
  slot,
  kind: 'blueprint',
  title: label,
  string: string(label),
  variants: variants.map((title) => ({ title, variant: { ...emptyVariant('x'), label: title } }))
})

const tree = (children: FolderTreeChild[], extra: Partial<FolderTree> = {}): FolderTree => ({
  name: 'Main',
  children,
  ...extra
})

const slots = (book: JsonObject): [number, string][] =>
  (book['blueprints'] as JsonObject[]).map((slot) => {
    const item = (slot['blueprint'] ?? slot['blueprint_book']) as JsonObject
    return [slot['index'] as number, item['label'] as string]
  })

const bookOf = (result: ReturnType<typeof exportFolder>): JsonObject =>
  (result.envelope as { blueprint_book: JsonObject }).blueprint_book

describe('exportFolder', () => {
  const folder = tree([entry(0, 'Smelter', ['Copper', 'Steel']), entry(1, 'Mall'), entry(5, 'Far')])

  it('knows when a folder holds variants, at any depth', () => {
    expect(hasVariants(folder)).toBe(true)
    expect(hasVariants(tree([entry(0, 'A')]))).toBe(false)
    const deep = tree([{ slot: 0, kind: 'folder', folder: tree([entry(0, 'A', ['V'])]) }])
    expect(hasVariants(deep)).toBe(true)
  })

  it('leaves variants out with "base"', () => {
    const result = exportFolder(folder, 'base', 1)
    expect(slots(bookOf(result))).toEqual([
      [0, 'Smelter'],
      [1, 'Mall'],
      [5, 'Far']
    ])
    expect(bookOf(result)).toMatchObject({ item: 'blueprint-book', label: 'Main', version: 4 })
  })

  it('puts a base with variants in a nested book with "nested"', () => {
    const book = bookOf(exportFolder(folder, 'nested', 1))
    expect(slots(book)).toEqual([
      [0, 'Smelter'],
      [1, 'Mall'],
      [5, 'Far']
    ])
    const nested = (book['blueprints'] as JsonObject[])[0]!['blueprint_book'] as JsonObject
    expect(slots(nested)).toEqual([
      [0, 'Smelter'],
      [1, 'Copper'],
      [2, 'Steel']
    ])
  })

  it('puts variants after their base with "alongside", moving later slots up', () => {
    expect(slots(bookOf(exportFolder(folder, 'alongside', 1)))).toEqual([
      [0, 'Smelter'],
      [1, 'Copper'],
      [2, 'Steel'],
      [3, 'Mall'],
      [7, 'Far']
    ])
  })

  it('exports subfolders as nested books, and leaves out what cannot be read', () => {
    const result = exportFolder(
      tree(
        [
          { slot: 0, kind: 'folder', folder: tree([entry(2, 'Inner')], { name: 'Sub' }) },
          { ...entry(1, 'Broken'), string: 'not a blueprint' } as FolderTreeChild
        ],
        { unreadable: ['Lost'] }
      ),
      'base',
      9
    )
    expect(result.broken).toEqual(['Lost', 'Broken'])
    const sub = (bookOf(result)['blueprints'] as JsonObject[])[0]!['blueprint_book'] as JsonObject
    expect(sub).toMatchObject({ label: 'Sub', version: 4 })
    expect(slots(sub)).toEqual([[2, 'Inner']])
  })

  it('uses the folder book when it has one', () => {
    const book = { blueprints: [], item: 'blueprint-book', label: 'Kept', active_index: 1 }
    const out = bookOf(exportFolder(tree([entry(0, 'A')], { book }), 'base', 1))
    expect(Object.keys(out)).toEqual(['blueprints', 'item', 'label', 'active_index', 'version'])
    expect(out).toMatchObject({ label: 'Kept', active_index: 1, version: 4 })
  })
})
