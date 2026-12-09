import { decode, type BlueprintEnvelope, type JsonObject } from '../codec'
import type { PrototypeDb } from '../prototypes'
import { resolveVariant, variantBook, type VariantDef, type VariantWarning } from '../variants'
import {
  assembleBook,
  type ChildToAssemble,
  type FolderToAssemble,
  type ItemKind,
  type SlotPlace
} from './book'

/**
 * Exporting a folder as a book (docs/spec/08-library.md § Folders and books):
 * main reads the folder's tree with every entry's string and variants
 * (`FolderTree`), and the renderer builds the book, resolving variants with
 * its game data.
 */

/** What to do with variants (asked at export when the folder holds any). */
export type VariantExport = 'base' | 'nested' | 'alongside'

export interface FolderTree {
  name: string
  book?: JsonObject
  children: FolderTreeChild[]
  /** Titles of entries and variants main could not read (root only): left out. */
  unreadable?: string[]
}

export type FolderTreeChild = SlotPlace &
  (
    | { kind: 'folder'; folder: FolderTree }
    | {
        kind: ItemKind
        title: string
        string: string
        /** Its variants, by title (blueprints only). */
        variants: { title: string; variant: VariantDef }[]
      }
  )

export interface FolderExport {
  envelope: BlueprintEnvelope
  /** Variant warnings, with the variant's title. */
  warnings: { title: string; warning: VariantWarning }[]
  /** Titles of entries whose string could not be read: left out. */
  broken: string[]
}

/** Whether a folder tree holds any variant (the export then asks what to do with them). */
export function hasVariants(tree: FolderTree): boolean {
  return tree.children.some((c) =>
    c.kind === 'folder' ? hasVariants(c.folder) : c.variants.length > 0
  )
}

/**
 * The book of a folder tree. `version` stamps a new book whose items have
 * none. `variants`: `base` leaves them out; `nested` puts a base that has
 * some in its slot as a book of the base and its variants (as Export with
 * variants, 10 § Library); `alongside` puts them in the slots after their
 * base, moving the later slots up by as many.
 */
export function exportFolder(
  tree: FolderTree,
  variants: VariantExport,
  version: number,
  db?: PrototypeDb
): FolderExport {
  const out: FolderExport = {
    envelope: { blueprint_book: {} },
    warnings: [],
    broken: [...(tree.unreadable ?? [])]
  }
  out.envelope = { blueprint_book: assembleBook(toAssemble(tree, variants, out, db), version) }
  return out
}

function toAssemble(
  tree: FolderTree,
  mode: VariantExport,
  out: FolderExport,
  db: PrototypeDb | undefined
): FolderToAssemble {
  const children: ChildToAssemble[] = []
  let shift = 0
  for (const child of tree.children.toSorted((a, b) => a.slot - b.slot)) {
    const place = placeOf(child, shift)
    if (child.kind === 'folder') {
      children.push({ ...place, kind: 'folder', folder: toAssemble(child.folder, mode, out, db) })
      continue
    }
    const items = itemSlots(child, place, mode, out, db)
    children.push(...items)
    // Variants alongside their base take the slots after it.
    shift += Math.max(0, items.length - 1)
  }
  return { name: tree.name, ...(tree.book ? { book: tree.book } : {}), children }
}

type TreeItem = Exclude<FolderTreeChild, { kind: 'folder' }>

/** The slots an entry fills: its item, a book of it and its variants, or it and its variants after it. */
function itemSlots(
  child: TreeItem,
  place: SlotPlace,
  mode: VariantExport,
  out: FolderExport,
  db: PrototypeDb | undefined
): ChildToAssemble[] {
  const envelope = read(child.string)
  const item = envelope?.[child.kind as keyof BlueprintEnvelope] as JsonObject | undefined
  if (!envelope || !item) {
    out.broken.push(child.title)
    return []
  }
  if (mode === 'base' || !child.variants.length || child.kind !== 'blueprint')
    return [{ ...place, kind: child.kind, item }]
  if (mode === 'nested') {
    const nested = variantBook(envelope, child.title, child.variants, db)!
    out.warnings.push(...nested.warnings)
    const payload = (nested.envelope as { blueprint_book: JsonObject }).blueprint_book
    return [{ ...place, kind: 'blueprint_book', item: payload }]
  }
  const sorted = child.variants.toSorted((a, b) => a.title.localeCompare(b.title))
  return [
    { ...place, kind: 'blueprint', item },
    ...sorted.map((v, i): ChildToAssemble => {
      const result = resolveVariant(item, v.variant, db)
      for (const warning of result.warnings) out.warnings.push({ title: v.title, warning })
      return { slot: place.slot + i + 1, kind: 'blueprint', item: result.blueprint }
    })
  ]
}

const placeOf = (child: SlotPlace, shift: number): SlotPlace =>
  child.slotShell
    ? { slot: child.slot + shift, slotShell: child.slotShell }
    : { slot: child.slot + shift }

function read(string: string): BlueprintEnvelope | undefined {
  try {
    return decode(string)
  } catch {
    return undefined
  }
}
