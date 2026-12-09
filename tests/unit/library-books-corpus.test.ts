import { describe, expect, it } from 'vitest'
import { decode, encode, type JsonObject } from '@core/codec'
import {
  assembleBook,
  explodeBook,
  type BookFolderPart,
  type FolderToAssemble
} from '@core/library'
import { loadCorpus } from './corpus'

/** Books as folders over the corpus (docs/spec/08-library.md § Folders and books). */

/** The folder tree an import would make, as an export reads it back (items through their strings). */
function toAssemble(part: BookFolderPart): FolderToAssemble {
  return {
    name: part.name,
    book: part.book,
    children: part.children.map((child) => {
      const place = child.slotShell
        ? { slot: child.slot, slotShell: child.slotShell }
        : { slot: child.slot }
      if (child.type === 'folder') return { ...place, kind: 'folder', folder: toAssemble(child) }
      const string = encode({ [child.kind]: child.item } as never)
      const item = (decode(string) as Record<string, JsonObject>)[child.kind]!
      return { ...place, kind: child.kind, item }
    })
  }
}

const books = loadCorpus()
  .map((file) => ({ name: file.name, envelope: decode(file.text) as Record<string, JsonObject> }))
  .filter((f) => f.envelope['blueprint_book'] !== undefined)

describe('books as folders over the corpus', () => {
  it('has books, including nested ones', () => {
    expect(books.length).toBeGreaterThanOrEqual(5)
  })

  it.each(books.map((b) => [b.name, b.envelope['blueprint_book']!] as const))(
    '%s: exploding and assembling gives the same book, key order included',
    (_name, book) => {
      const exploded = explodeBook(book)
      expect(exploded.skipped).toBe(0)
      expect(exploded.moved).toBe(0)
      expect(JSON.stringify(assembleBook(toAssemble(exploded.root), 0))).toBe(JSON.stringify(book))
    }
  )
})
