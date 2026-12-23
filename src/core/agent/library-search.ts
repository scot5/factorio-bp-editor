import type { JsonObject } from '../codec'
import type { LibraryEntry, LibraryIndex } from '../library'
import { layoutBlueprint } from '../model'
import type { PrototypeLookup } from '../prototypes'
import { cycleMessage, type SyncSource } from '../subbp'
import { variantRows } from '../variants'

/**
 * `search_library` (docs/spec/07-agent-acp.md § Read tools): the library
 * entries the agent may place as sub-blueprints, with metadata and a short
 * summary of each layout, never a string or its entities.
 */

/** What the tool sees of the library. */
export interface LibraryToolHost {
  index: LibraryIndex
  /** The document's own library entry id, marked in the result and for cycles. */
  parent?: string
  /** An entry read and materialised as a source (a variant: resolved), or why not. */
  source(
    entry: LibraryEntry
  ): Promise<{ ok: true; value: SyncSource } | { ok: false; message: string }>
}

export interface LibrarySearch {
  query?: string
  kind?: 'blueprint' | 'variant'
  offset?: number
  limit?: number
}

/** Most entries one `search_library` page returns (each is read for its summary). */
export const MAX_LIBRARY_PAGE = 50
/** Prototype names a summary lists, most frequent first. */
const SUMMARY_NAMES = 20

const placeable = (e: LibraryEntry): boolean => e.kind === 'blueprint' || e.kind === 'variant'

/** Entries matching the query (title, description, folder or base title), by title. */
function matching(index: LibraryIndex, args: LibrarySearch): LibraryEntry[] {
  const byId = new Map(index.entries.map((e) => [e.id, e]))
  const folders = new Map(index.folders.map((f) => [f.id, f.name]))
  const query = args.query?.trim().toLowerCase()
  return index.entries
    .filter((e) => placeable(e) && (args.kind === undefined || e.kind === args.kind))
    .filter((e) => {
      if (!query) return true
      const texts = [
        e.title,
        e.description,
        e.folder === null ? undefined : folders.get(e.folder),
        e.base === undefined ? undefined : byId.get(e.base)?.title
      ]
      return texts.some((t) => t?.toLowerCase().includes(query))
    })
    .toSorted((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
}

export async function searchLibrary(
  host: LibraryToolHost | undefined,
  args: LibrarySearch,
  lookup: PrototypeLookup
): Promise<unknown> {
  if (!host) return { total: 0, entries: [] }
  const found = matching(host.index, args)
  const offset = args.offset ?? 0
  const limit = Math.min(args.limit ?? 20, MAX_LIBRARY_PAGE)
  const page = found.slice(offset, offset + limit)
  const entries = await Promise.all(page.map((e) => entryRow(host, e, lookup)))
  return {
    total: found.length,
    offset,
    entries,
    ...(offset + limit < found.length ? { next_offset: offset + limit } : {})
  }
}

async function entryRow(
  host: LibraryToolHost,
  entry: LibraryEntry,
  lookup: PrototypeLookup
): Promise<Record<string, unknown>> {
  const { index, parent } = host
  const folder =
    entry.folder === null ? undefined : index.folders.find((f) => f.id === entry.folder)?.name
  const base = entry.base === undefined ? undefined : index.entries.find((e) => e.id === entry.base)
  const cycle = parent && parent !== entry.id ? cycleMessage(index, parent, entry.id) : undefined
  const row: Record<string, unknown> = {
    id: entry.id,
    title: entry.title,
    kind: entry.kind,
    ...(folder === undefined ? {} : { folder }),
    ...(base ? { variant_of: base.title } : {}),
    ...(entry.description ? { description: entry.description } : {}),
    ...(parent === entry.id ? { is_document: true, cannot_place: 'It is this document.' } : {}),
    ...(cycle ? { cannot_place: cycle } : {})
  }
  let read: Awaited<ReturnType<LibraryToolHost['source']>>
  try {
    read = await host.source(entry)
  } catch (error) {
    read = { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
  if (!read.ok) return { ...row, problem: read.message }
  return { ...row, ...summary(read.value, lookup) }
}

/**
 * The layout of a source as placed at offset 0, unturned: its box (whole
 * tiles) in the source's own coordinates, counts by name, and its parameters.
 */
function summary(source: SyncSource, lookup: PrototypeLookup): Record<string, unknown> {
  const { blueprint, source: resolved } = source.materialised
  const layout = layoutBlueprint(blueprint, lookup)
  const counts = new Map<string, number>()
  for (const e of layout.entities) counts.set(e.entity.name, (counts.get(e.entity.name) ?? 0) + 1)
  const names = [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count }))
  // Rounded out to whole tiles: offsets are whole tiles.
  const b = layout.bounds
  const box = b && {
    left: Math.floor(b.left),
    top: Math.floor(b.top),
    right: Math.ceil(b.right),
    bottom: Math.ceil(b.bottom)
  }
  return {
    entity_count: layout.entities.length,
    tile_count: layout.tiles.length,
    ...(box ? { box, size: { width: box.right - box.left, height: box.bottom - box.top } } : {}),
    entities: names.slice(0, SUMMARY_NAMES),
    ...(names.length > SUMMARY_NAMES ? { more_names: names.length - SUMMARY_NAMES } : {}),
    parameters: parameterList(resolved)
  }
}

/** The source's parameter entries, by the index `place_instance` and `set_instance_parameters` take. */
function parameterList(source: JsonObject): Record<string, unknown>[] {
  const { rows } = variantRows(source, { values: [] })
  // Settings values are not parameter entries; their indexes follow the raw list.
  return rows
    .filter((r) => !r.parameter.setting)
    .map(({ parameter: p }) => ({
      index: p.index,
      type: p.type,
      ...(p.name ? { name: p.name } : {}),
      ...(p.id === undefined ? {} : { id: p.id }),
      ...(p.number === undefined ? {} : { number: p.number }),
      ...(p.formula === undefined ? {} : { formula: p.formula })
    }))
}
