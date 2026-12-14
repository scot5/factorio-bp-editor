import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { decode, DecodeError, type BlueprintEnvelope } from '@core/codec'
import type { LibraryEntry, LibraryIndex } from '@core/library'
import type { PrototypeDb } from '@core/prototypes'
import { materialise, staleInstances, type Instance, type SyncSource } from '@core/subbp'
import type { VariantDef } from '@core/variants'
import { useAssets } from './assets'
import type { OpenDocument } from './documents'
import { useLibrary } from './library'

/**
 * Sub-blueprint sources in the renderer (docs/spec/11-sub-blueprints.md
 * § Out of date): reading a library entry as a source, and the check of the
 * shown blueprint's instances against their sources. Each source is read once
 * and kept until its entry (or, for a variant, its base) is saved again or
 * other game data is loaded.
 */

export type Loaded = { ok: true; value: SyncSource } | { ok: false; message: string }

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message })

/** The instances of the blueprint a document shows. */
export function shownInstances(doc: OpenDocument | undefined): readonly Instance[] {
  return doc?.links.instances ?? []
}

const decodeError = (error: unknown): string =>
  error instanceof DecodeError ? error.userMessage : 'The blueprint could not be read.'

/** A library entry's blueprint (or a variant's base and definition), read from main. */
async function readSource(
  id: string,
  kind: 'blueprint' | 'variant'
): Promise<
  { ok: true; blueprint: BlueprintEnvelope; variant?: VariantDef } | { ok: false; message: string }
> {
  const read =
    kind === 'variant'
      ? await window.api.library.readVariant(id)
      : await window.api.library.read(id)
  if (!read.ok) return read
  const string = 'variant' in read.value ? read.value.base.string : read.value.string
  try {
    const blueprint = decode(string)
    return 'variant' in read.value
      ? { ok: true, blueprint, variant: read.value.variant }
      : { ok: true, blueprint }
  } catch (error) {
    return { ok: false, message: decodeError(error) }
  }
}

/**
 * A blueprint or variant entry read and materialised as a sub-blueprint
 * source, or why it cannot be one (not a blueprint, empty).
 */
export async function loadSource(entry: LibraryEntry): Promise<Loaded> {
  if (entry.kind !== 'blueprint' && entry.kind !== 'variant')
    return fail('Only a blueprint or a variant can be a sub-blueprint.')
  const read = await readSource(entry.id, entry.kind)
  if (!read.ok) return read
  return asSource(entry, read.blueprint, read.variant)
}

/**
 * An entry's blueprint (a variant's: its base's, with its definition)
 * materialised as a source, or why it cannot be one. A propagation passes
 * the content an earlier row is about to save (11 § Propagation on save).
 */
export function asSource(
  entry: LibraryEntry,
  envelope: BlueprintEnvelope,
  variant?: VariantDef
): Loaded {
  if (!('blueprint' in envelope))
    return fail(`“${entry.title}” is not a blueprint, so it cannot be placed.`)
  const materialised = materialise(
    { title: entry.title, blueprint: envelope.blueprint, ...(variant ? { variant } : {}) },
    useAssets.getState().db ?? undefined
  )
  const { entities, tiles } = materialised.blueprint
  if (!entities?.length && !tiles?.length)
    return fail(`${entry.title} is empty, so it cannot be placed.`)
  return { ok: true, value: { title: entry.title, materialised } }
}

// ---------------------------------------------------------------------------
// The check (11 § Out of date)

/** A source as read, with what it was read for. */
interface Checked {
  /** `checkKey` when it was read. */
  key: string
  /** The game data it was materialised with. */
  db: PrototypeDb | null
  result: Loaded
}

/** The sources read so far, by entry id. */
export const useSourceChecks = create<{ checked: Readonly<Record<string, Checked>> }>()(() => ({
  checked: {}
}))

/** What a read source depends on: its entry's last save, and its base's for a variant. */
function checkKey(index: LibraryIndex, entry: LibraryEntry): string {
  const base = entry.base ? index.entries.find((e) => e.id === entry.base) : undefined
  return `${entry.updatedAt}|${base?.updatedAt ?? ''}`
}

const isFresh = (
  checked: Checked | undefined,
  index: LibraryIndex,
  entry: LibraryEntry,
  db: PrototypeDb | null
): checked is Checked => checked?.key === checkKey(index, entry) && checked.db === db

/** Reads still running, by entry id, with the key they were started for. */
const pending = new Map<string, { key: string; db: PrototypeDb | null }>()

/**
 * An entry as a source: the one read before when it is still fresh, or read
 * now and kept. Update, swap and Show changes use it, so they see the same
 * source the check did. A failed read is tried again (the file may be
 * readable now). A read that a newer save or other game data made obsolete
 * while it ran is returned but not kept, so it cannot replace a newer one.
 */
export async function freshSource(entry: LibraryEntry): Promise<Loaded> {
  const index = useLibrary.getState().index
  const { db } = useAssets.getState()
  const cached = useSourceChecks.getState().checked[entry.id]
  if (isFresh(cached, index, entry, db) && cached.result.ok) return cached.result
  const key = checkKey(index, entry)
  let result: Loaded
  try {
    result = await loadSource(entry)
  } catch (error) {
    result = fail(error instanceof Error ? error.message : String(error))
  }
  const now = useLibrary.getState().index.entries.find((e) => e.id === entry.id)
  const current = now && checkKey(useLibrary.getState().index, now) === key
  if (current && useAssets.getState().db === db)
    useSourceChecks.setState((s) => ({
      checked: { ...s.checked, [entry.id]: { key, db, result } }
    }))
  return result
}

/** Reads every source of the shown blueprint's instances that is not fresh, once each. */
export function checkSources(doc: OpenDocument | undefined): void {
  const index = useLibrary.getState().index
  const { db } = useAssets.getState()
  const { checked } = useSourceChecks.getState()
  for (const id of new Set(shownInstances(doc).map((i) => i.source))) {
    const entry = index.entries.find((e) => e.id === id)
    if (!entry || isFresh(checked[id], index, entry, db)) continue
    const key = checkKey(index, entry)
    const running = pending.get(id)
    if (running?.key === key && running.db === db) continue
    pending.set(id, { key, db })
    void freshSource(entry).finally(() => {
      if (pending.get(id)?.key === key) pending.delete(id)
    })
  }
}

/**
 * The ids of the shown blueprint's instances that are out of date. A source
 * that is missing, could not be read, or is still being read marks none.
 */
export function staleIds(
  doc: OpenDocument | undefined,
  checked: Readonly<Record<string, Checked>>,
  index: LibraryIndex,
  db: PrototypeDb | null
): Set<string> {
  const list = shownInstances(doc)
  const current = new Map<string, string>()
  for (const id of new Set(list.map((i) => i.source))) {
    const source = currentSource(id, checked, index, db)
    if (source) current.set(id, source.materialised.hash)
  }
  return staleInstances(list, current)
}

/** A source as it is now, or undefined while it is read or when it could not be. */
export function currentSource(
  id: string,
  checked: Readonly<Record<string, Checked>>,
  index: LibraryIndex,
  db: PrototypeDb | null
): SyncSource | undefined {
  const entry = index.entries.find((e) => e.id === id)
  const c = checked[id]
  return entry && isFresh(c, index, entry, db) && c.result.ok ? c.result.value : undefined
}

/** `currentSource`, kept up to date; `useSourceCheck` reads it. */
export function useSource(id: string): SyncSource | undefined {
  const checked = useSourceChecks((s) => s.checked)
  const index = useLibrary((s) => s.index)
  const db = useAssets((s) => s.db)
  return currentSource(id, checked, index, db)
}

const NONE: ReadonlySet<string> = new Set()

/** The out-of-date instances of the shown blueprint, kept up to date. */
export function useStaleIds(doc: OpenDocument | undefined): ReadonlySet<string> {
  const checked = useSourceChecks((s) => s.checked)
  const index = useLibrary((s) => s.index)
  const db = useAssets((s) => s.db)
  return useMemo(() => {
    const stale = staleIds(doc, checked, index, db)
    return stale.size ? stale : NONE
  }, [doc, checked, index, db])
}

/** Runs the check whenever the shown blueprint, the library or the game data changes. */
export function useSourceCheck(doc: OpenDocument | undefined): void {
  const index = useLibrary((s) => s.index)
  const db = useAssets((s) => s.db)
  useEffect(() => checkSources(doc), [doc, index, db])
}
