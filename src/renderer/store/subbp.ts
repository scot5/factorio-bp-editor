import { create } from 'zustand'
import { decode, DecodeError, type BlueprintEnvelope } from '@core/codec'
import {
  clipInfo,
  composed,
  pasteOffset,
  detachInstances,
  placeInstance,
  syncInstances,
  type MirrorAxis,
  type Turn
} from '@core/edit'
import type { Position } from '@core/geometry'
import { getNode, pathKey, type Blueprint, type BookPath } from '@core/model'
import { variantsOf, type LibraryEntry, type LibraryIndex } from '@core/library'
import type { PrototypeLookup } from '@core/prototypes'
import {
  cycleMessage,
  instanceBoxes,
  lockedCells,
  lockedMembers,
  materialise,
  orient,
  type Instance,
  type SyncSource
} from '@core/subbp'
import type { VariantDef } from '@core/variants'
import type { InstanceOutline } from '../canvas/outlines'
import { useAssets } from './assets'
import {
  useDocuments,
  type CommandResult,
  type OpenDocument,
  type SelectionMode
} from './documents'
import { useLibrary } from './library'
import { useTool, type InstanceInHand } from './tool'

/**
 * Sub-blueprints in the renderer (docs/spec/11-sub-blueprints.md § Canvas and
 * UI): taking a library entry in hand, turning it, and placing instances.
 * The source is read once when it is taken; each click places a copy.
 */

/** Whether the canvas shows sub-blueprint outlines (View › Sub-blueprint outlines). */
export const useSubbpView = create<{ outlines: boolean; toggleOutlines(): void }>()((set) => ({
  outlines: true,
  toggleOutlines: () => set((s) => ({ outlines: !s.outlines }))
}))

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message })

function activeDocument(): OpenDocument | undefined {
  const { documents, activeId } = useDocuments.getState()
  return documents.find((d) => d.id === activeId)
}

/** The instances of the blueprint a document shows. */
export function shownInstances(doc: OpenDocument | undefined): readonly Instance[] {
  return doc?.links.instances?.[pathKey(doc.activePath)] ?? []
}

const decodeError = (error: unknown): string =>
  error instanceof DecodeError ? error.userMessage : 'The blueprint could not be read.'

/** The latest Place request: an older one that finishes later is dropped. */
let takeRequest = 0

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
async function loadSource(
  entry: LibraryEntry
): Promise<{ ok: true; value: SyncSource } | { ok: false; message: string }> {
  if (entry.kind !== 'blueprint' && entry.kind !== 'variant')
    return fail('Only a blueprint or a variant can be a sub-blueprint.')
  const read = await readSource(entry.id, entry.kind)
  if (!read.ok) return read
  if (!('blueprint' in read.blueprint))
    return fail(`“${entry.title}” is not a blueprint, so it cannot be placed.`)
  const materialised = materialise(
    {
      title: entry.title,
      blueprint: read.blueprint.blueprint,
      ...(read.variant ? { variant: read.variant } : {})
    },
    useAssets.getState().db ?? undefined
  )
  const { entities, tiles } = materialised.blueprint
  if (!entities?.length && !tiles?.length)
    return fail(`${entry.title} is empty, so it cannot be placed.`)
  return { ok: true, value: { title: entry.title, materialised } }
}

/**
 * Place as sub-blueprint: reads and materialises a library entry and takes it
 * in hand on the shown blueprint. Books, planners and sources that would put
 * the shown entry inside itself are refused.
 */
export async function takeSubBlueprint(entryId: string): Promise<CommandResult> {
  const doc = activeDocument()
  if (!doc || getNode(doc.envelope, doc.activePath)?.kind !== 'blueprint')
    return fail('Open a blueprint to place a sub-blueprint in.')
  if (doc.base) return fail('A variant cannot hold sub-blueprints: edit its base.')
  const index = useLibrary.getState().index
  const entry = index.entries.find((e) => e.id === entryId)
  if (!entry) return fail('That library entry no longer exists.')
  const cycle = cycleFor(doc, entry.id)
  if (cycle) return fail(cycle)
  const request = ++takeRequest

  const loaded = await loadSource(entry)
  if (!loaded.ok) return loaded
  const { materialised } = loaded.value
  // Another Place may have started, or the document changed, while the source was read.
  if (request !== takeRequest) return { ok: true, warnings: [] }
  if (activeDocument()?.id !== doc.id) return fail('The document changed; try again.')
  hold({
    source: entry.id,
    title: entry.title,
    materialised,
    orientation: { turns: 0, mirror: false }
  })
  return { ok: true, warnings: materialised.warnings }
}

/** Why `source` cannot go into a document, or undefined (only library documents can close a cycle). */
function cycleFor(doc: OpenDocument, source: string): string | undefined {
  return doc.libraryId
    ? cycleMessage(useLibrary.getState().index, doc.libraryId, source)
    : undefined
}

/** Puts an instance in hand with its source oriented as the ghost. */
function hold(instance: InstanceInHand): void {
  const clip = orient(
    instance.materialised.blueprint,
    instance.orientation,
    useAssets.getState().lookup
  )
  useTool.getState().setPaste(clip, instance)
}

/** R / Shift+R and F / G with a sub-blueprint in hand: composes into its orientation. */
export function reorientInstance(instance: InstanceInHand, turn: Turn | MirrorAxis): void {
  const transform =
    turn === 'cw' || turn === 'ccw'
      ? ({ kind: 'rotate', turn } as const)
      : ({ kind: 'mirror', axis: turn } as const)
  const { turns, mirror } = composed(
    { ...instance.orientation, offset: { x: 0, y: 0 } },
    transform,
    (p) => p
  )
  hold({ ...instance, orientation: { turns, mirror } })
}

/** A click with a sub-blueprint in hand: places an instance at `offset`; it stays in hand. */
export function placeHeldInstance(offset: Position): CommandResult {
  const doc = activeDocument()
  const instance = useTool.getState().paste?.instance
  if (!doc || !instance) return { ok: true, warnings: [] }
  // The hand survives a tab switch: check again for the document now shown.
  const cycle = cycleFor(doc, instance.source)
  if (cycle) return fail(cycle)
  return useDocuments.getState().runCommand(placeInstance, {
    path: doc.activePath,
    id: crypto.randomUUID(),
    source: instance.source,
    title: instance.title,
    materialised: instance.materialised,
    placement: { ...instance.orientation, offset },
    lookup: useAssets.getState().lookup
  })
}

/** A library entry dropped on the canvas: taken in hand and placed where it was dropped. */
export async function dropSubBlueprint(entryId: string, world: Position): Promise<CommandResult> {
  const taken = await takeSubBlueprint(entryId)
  if (!taken.ok) return taken
  const doc = activeDocument()
  const paste = useTool.getState().paste
  const node = doc && getNode(doc.envelope, doc.activePath)
  if (!paste || node?.kind !== 'blueprint') return taken
  const { lookup } = useAssets.getState()
  const offset = pasteOffset(node.payload as Blueprint, clipInfo(paste.clip, lookup), world, lookup)
  const placed = placeHeldInstance(offset)
  return placed.ok ? { ok: true, warnings: [...taken.warnings, ...placed.warnings] } : placed
}

/** Whether the selection holds a member of an instance, so it must move as whole instances. */
export function selectionHasMembers(
  doc: OpenDocument,
  path: BookPath,
  selection: readonly number[]
): boolean {
  const list = doc.links.instances?.[pathKey(path)]
  if (!list?.length) return false
  const node = getNode(doc.envelope, path)
  const entities = node?.kind === 'blueprint' ? (node.payload as Blueprint).entities : undefined
  const members = lockedMembers(list)
  return selection.some((i) => {
    const e = entities?.[i]
    return e !== undefined && members.has(e.entity_number)
  })
}

/** Tile cells the brush may change: not those of an instance (11 § Locking). */
export function unlockedCells(
  doc: OpenDocument,
  cells: readonly Position[]
): { cells: Position[]; skipped: number } {
  const locked = lockedCells(shownInstances(doc))
  if (!locked.size) return { cells: [...cells], skipped: 0 }
  const free = cells.filter((c) => !locked.has(`${c.x},${c.y}`))
  return { cells: free, skipped: cells.length - free.length }
}

/**
 * The outlines of the shown blueprint's instances. An instance whose source
 * is no longer in the library is missing; out of date comes with the check on
 * open (11 § Out of date).
 */
export function instanceOutlines(
  doc: OpenDocument | undefined,
  blueprint: Blueprint | null,
  index: LibraryIndex,
  lookup: PrototypeLookup
): InstanceOutline[] {
  const list = shownInstances(doc)
  if (!list.length || !blueprint) return []
  const entries = new Map(index.entries.map((e) => [e.id, e]))
  return instanceBoxes(blueprint, list, lookup).map(({ instance, box }) => {
    const source = entries.get(instance.source)
    return {
      id: instance.id,
      title: source?.title ?? instance.title,
      variant: source?.kind === 'variant',
      state: source ? 'current' : 'missing',
      box
    }
  })
}

// ---------------------------------------------------------------------------
// Selection (11 § Canvas and UI: a member selects its whole instance)

/** The entities of the blueprint a document shows. */
function shownEntities(doc: OpenDocument): readonly { entity_number: number }[] {
  const node = getNode(doc.envelope, doc.activePath)
  return node?.kind === 'blueprint' ? ((node.payload as Blueprint).entities ?? []) : []
}

/** Entity indexes by entity_number in the shown blueprint. */
function indexByNumber(doc: OpenDocument): Map<number, number> {
  return new Map(shownEntities(doc).map((e, i) => [e.entity_number, i]))
}

/** The entity indexes of an instance's members in the shown blueprint. */
function memberIndexes(instance: Instance, byNumber: ReadonlyMap<number, number>): number[] {
  return instance.members.flatMap((m) => {
    const i = byNumber.get(m.entity)
    return i === undefined ? [] : [i]
  })
}

/** `indexes` with every instance they touch made whole, in order, once each. */
export function withWholeInstances(doc: OpenDocument, indexes: readonly number[]): number[] {
  return [...new Set(instanceGroups(doc, indexes).flat())]
}

/**
 * What the selection's entity indexes cannot say (11 § Canvas and UI): that
 * an Alt+click picked one member to inspect, and which instances Contents
 * selected (an instance of tiles only has no entity to select). A note holds
 * only while the selection is the very array it was made for: any other
 * selection change makes a new array, and the note no longer applies.
 */
export interface SelectionNote {
  selection: readonly number[] | null
  /** Alt+click: inspect this member, not its instance. */
  member: boolean
  /** Instances selected by id, with or without entities. */
  ids: readonly string[]
}

export const useSelectionNote = create<SelectionNote>()(() => ({
  selection: null,
  member: false,
  ids: []
}))

/** The note for `selection`, or an empty one when it was made for another selection. */
export function noteFor(note: SelectionNote, selection: readonly number[]): SelectionNote {
  return note.selection === selection ? note : { selection, member: false, ids: [] }
}

/** The ids selected by id for the current selection (for tiles-only instances). */
export function selectedIds(): readonly string[] {
  return noteFor(useSelectionNote.getState(), useDocuments.getState().selection).ids
}

function selectWithNote(indexes: number[], note: Omit<SelectionNote, 'selection'>): void {
  useDocuments.getState().select(indexes)
  useSelectionNote.setState({ ...note, selection: useDocuments.getState().selection })
}

/**
 * A click or box on the canvas: members select their whole instance, and
 * Ctrl toggles each instance as one. `single` (Alt+click) selects just the
 * entity hit, to inspect a member read-only.
 */
export function selectOnCanvas(indexes: number[], mode: SelectionMode, single = false): void {
  const doc = activeDocument()
  const { select, selection } = useDocuments.getState()
  if (single && indexes.length === 1) return selectWithNote(indexes, { member: true, ids: [] })
  if (!doc || single) return select(indexes, mode)
  if (mode !== 'toggle') return select(withWholeInstances(doc, indexes), mode)
  // Toggle: an instance fully selected goes; otherwise all of it comes in.
  const current = new Set(selection)
  for (const group of instanceGroups(doc, indexes)) {
    const all = group.every((i) => current.has(i))
    for (const i of group) {
      if (all) current.delete(i)
      else current.add(i)
    }
  }
  select([...current])
}

/** `indexes` grouped: one group per instance touched (all its members), one per loose entity. */
function instanceGroups(doc: OpenDocument, indexes: readonly number[]): number[][] {
  const list = shownInstances(doc)
  const entities = shownEntities(doc)
  const members = lockedMembers(list)
  const byNumber = indexByNumber(doc)
  const done = new Set<string>()
  const groups: number[][] = []
  for (const i of indexes) {
    const instance = members.get(entities[i]?.entity_number ?? Number.NaN)
    if (!instance) groups.push([i])
    else if (!done.has(instance.id)) {
      done.add(instance.id)
      groups.push(memberIndexes(instance, byNumber))
    }
  }
  return groups
}

/** Selects instances of the shown blueprint by id (Contents), tiles-only ones included. */
export function selectInstances(ids: readonly string[]): void {
  const doc = activeDocument()
  if (!doc) return
  const byNumber = indexByNumber(doc)
  const wanted = new Set(ids)
  const list = shownInstances(doc).filter((i) => wanted.has(i.id))
  selectWithNote(
    list.flatMap((i) => memberIndexes(i, byNumber)),
    { member: false, ids: list.map((i) => i.id) }
  )
}

/** How a selection splits into whole instances, instances only partly in it, and other entities. */
export interface SelectionParts {
  whole: Instance[]
  partial: Instance[]
  /** Selected entities that belong to no instance. */
  loose: number
}

/** `ids`: instances selected by id (the selection note), whole whatever their entities. */
export function selectionParts(
  doc: OpenDocument,
  selection: readonly number[],
  ids: readonly string[] = []
): SelectionParts {
  const list = shownInstances(doc)
  if (!list.length) return { whole: [], partial: [], loose: selection.length }
  const entities = shownEntities(doc)
  const members = lockedMembers(list)
  const hits = new Map<Instance, number>()
  let loose = 0
  for (const i of selection) {
    const instance = members.get(entities[i]?.entity_number ?? Number.NaN)
    if (instance) hits.set(instance, (hits.get(instance) ?? 0) + 1)
    else loose++
  }
  const named = new Set(ids)
  const byNumber = indexByNumber(doc)
  const whole: Instance[] = []
  const partial: Instance[] = []
  for (const instance of list) {
    const hit = hits.get(instance) ?? 0
    if (named.has(instance.id) || (hit > 0 && hit === memberIndexes(instance, byNumber).length))
      whole.push(instance)
    else if (hit > 0) partial.push(instance)
  }
  return { whole, partial, loose }
}

// ---------------------------------------------------------------------------
// Update, swap, relink, detach (11 § Canvas and UI)

/** The library entry of an instance's source, or undefined when it is missing. */
export function sourceEntry(index: LibraryIndex, instance: Instance): LibraryEntry | undefined {
  return index.entries.find((e) => e.id === instance.source)
}

/** The base an entry belongs to: a variant's base, or the entry itself. */
const baseOf = (entry: LibraryEntry): string => entry.base ?? entry.id

/**
 * What the Variant picker offers for these instances: the base and all its
 * variants, when every instance's source is in the library and they share a
 * base; otherwise nothing.
 */
export function variantChoices(
  index: LibraryIndex,
  instances: readonly Instance[]
): LibraryEntry[] {
  const bases = new Set<string>()
  for (const instance of instances) {
    const entry = sourceEntry(index, instance)
    if (!entry) return []
    bases.add(baseOf(entry))
  }
  if (bases.size !== 1) return []
  const [baseId] = bases
  const base = index.entries.find((e) => e.id === baseId)
  return base ? [base, ...variantsOf(index, base.id)] : []
}

/** The shown document and the ids of its instances that still exist, or why not. */
function targetInstances(
  ids: readonly string[]
): { ok: true; doc: OpenDocument; list: Instance[] } | { ok: false; message: string } {
  const doc = activeDocument()
  if (!doc) return fail('Open a blueprint first.')
  const wanted = new Set(ids)
  const list = shownInstances(doc).filter((i) => wanted.has(i.id))
  if (!list.length) return fail('That sub-blueprint no longer exists.')
  return { ok: true, doc, list }
}

/**
 * Updates instances from their sources, or swaps them all to `target` (a
 * variant picker choice or a relink). Each source is read and materialised
 * once; the update is one undo step.
 */
export async function updateInstances(
  ids: readonly string[],
  target?: string
): Promise<CommandResult> {
  const picked = targetInstances(ids)
  if (!picked.ok) return picked
  const { doc, list } = picked
  const index = useLibrary.getState().index
  const updates = list.map((i) => ({ id: i.id, source: target ?? i.source }))
  const sourceIds = [...new Set(updates.map((u) => u.source))]
  const entries: LibraryEntry[] = []
  for (const id of sourceIds) {
    const entry = index.entries.find((e) => e.id === id)
    if (!entry) {
      const title = list.find((i) => i.source === id)?.title ?? 'The source'
      return fail(`${title} is no longer in the library: relink or detach it.`)
    }
    const cycle = cycleFor(doc, id)
    if (cycle) return fail(cycle)
    entries.push(entry)
  }
  const sources: Record<string, SyncSource> = {}
  for (const entry of entries) {
    const loaded = await loadSource(entry)
    if (!loaded.ok) return loaded
    sources[entry.id] = loaded.value
  }
  // The sources were read asynchronously: run only on the document they were read for.
  const now = activeDocument()
  if (now?.id !== doc.id || pathKey(now.activePath) !== pathKey(doc.activePath))
    return fail('The document changed; try again.')
  const { lookup, db } = useAssets.getState()
  const selected = selectionParts(now, useDocuments.getState().selection, selectedIds()).whole
  const result = useDocuments.getState().runCommand(syncInstances, {
    path: doc.activePath,
    updates,
    sources,
    lookup,
    db,
    ...(target === undefined ? {} : { swap: true })
  })
  // An update can remove and append members, so the indexes may now point
  // elsewhere: select the same instances again by id.
  if (result.ok && selected.length) selectInstances(selected.map((i) => i.id))
  return result
}

/** Detach: the instances' entities become ordinary entities of the parent. */
export function detachShownInstances(ids: readonly string[]): CommandResult {
  const picked = targetInstances(ids)
  if (!picked.ok) return picked
  return useDocuments.getState().runCommand(detachInstances, {
    path: picked.doc.activePath,
    ids: picked.list.map((i) => i.id)
  })
}

/**
 * The entries an instance can be relinked to: blueprints and variants, not
 * those that would put the shown entry inside itself. By title.
 */
export function relinkChoices(doc: OpenDocument, index: LibraryIndex): LibraryEntry[] {
  return index.entries
    .filter((e) => (e.kind === 'blueprint' || e.kind === 'variant') && !cycleFor(doc, e.id))
    .toSorted((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
}
