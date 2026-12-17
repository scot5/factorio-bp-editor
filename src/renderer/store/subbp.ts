import { create } from 'zustand'
import {
  clipInfo,
  composed,
  pasteOffset,
  detachInstances,
  placeInstance,
  syncInstances,
  emptyHistory,
  execute,
  type MirrorAxis,
  type StateCommand,
  type SyncInstancesArgs,
  type Turn
} from '@core/edit'
import type { BlueprintEnvelope } from '@core/codec'
import type { Position } from '@core/geometry'
import { type Blueprint, type BlueprintTile, rootNode } from '@core/model'
import { variantsOf, type LibraryEntry, type LibraryIndex } from '@core/library'
import type { PrototypeLookup } from '@core/prototypes'
import {
  cycleMessage,
  instanceBoxes,
  lockedCells,
  lockedMembers,
  orient,
  outsideInstances,
  type Instance,
  type SyncSource
} from '@core/subbp'
import {
  VARIANT_VERSION,
  variantRows,
  type ParameterChanges,
  type VariantDef
} from '@core/variants'
import type { InstanceOutline } from '../canvas/outlines'
import { useAssets } from './assets'
import {
  useDocuments,
  type CommandResult,
  type OpenDocument,
  type SelectionMode
} from './documents'
import { useLibrary } from './library'
import {
  currentSource,
  freshSource,
  loadSource,
  shownInstances,
  useSourceChecks
} from './subbp-sources'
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

export { shownInstances } from './subbp-sources'

/** The latest Place request: an older one that finishes later is dropped. */
let takeRequest = 0

/**
 * Place as sub-blueprint: reads and materialises a library entry and takes it
 * in hand on the shown blueprint. Books, planners and sources that would put
 * the shown entry inside itself are refused.
 */
export async function takeSubBlueprint(entryId: string): Promise<CommandResult> {
  const doc = activeDocument()
  if (!doc || rootNode(doc.envelope).kind !== 'blueprint')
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

/**
 * A click with a sub-blueprint in hand: places an instance at `offset`, with
 * own parameters filled in first (Shift+click); it stays in hand. `held` is
 * the source the parameters were asked for, which a later hand does not change.
 */
export function placeHeldInstance(
  offset: Position,
  overrides?: ParameterChanges,
  held?: InstanceInHand
): CommandResult {
  const doc = activeDocument()
  const instance = held ?? useTool.getState().paste?.instance
  if (!doc || !instance) return { ok: true, warnings: [] }
  // The hand survives a tab switch: check again for the document now shown.
  const cycle = cycleFor(doc, instance.source)
  if (cycle) return fail(cycle)
  return useDocuments.getState().runCommand(placeInstance, {
    id: crypto.randomUUID(),
    source: instance.source,
    title: instance.title,
    materialised: instance.materialised,
    placement: { ...instance.orientation, offset },
    lookup: useAssets.getState().lookup,
    db: useAssets.getState().db,
    ...(overrides ? { overrides } : {})
  })
}

/** Where Shift+click asked for parameters before placing (11 § Canvas and UI), or null. */
export const usePlaceParameters = create<{
  ask: { offset: Position; instance: InstanceInHand } | null
  close(): void
}>()((set) => ({ ask: null, close: () => set({ ask: null }) }))

/**
 * Shift+click with a sub-blueprint in hand: asks for its parameters, then
 * places it with them. A source with no parameters to show is placed at once.
 */
export function askParametersAt(offset: Position): CommandResult {
  const instance = useTool.getState().paste?.instance
  if (!instance) return { ok: true, warnings: [] }
  const empty: VariantDef = { version: VARIANT_VERSION, base: instance.source, values: [] }
  const { rows } = variantRows(instance.materialised.source, empty)
  if (!rows.some((row) => !row.hidden)) return placeHeldInstance(offset)
  usePlaceParameters.setState({ ask: { offset, instance } })
  return { ok: true, warnings: [] }
}

/**
 * Runs a variant command on a definition that holds only an instance's own
 * parameters: the changes it then has, null when it changed nothing.
 */
export function changedOwn<A>(
  source: string,
  overrides: ParameterChanges | undefined,
  command: StateCommand<A>,
  args: A
): { ok: true; changes: ParameterChanges | null } | { ok: false; message: string } {
  const variant: VariantDef = { version: VARIANT_VERSION, base: source, values: [], ...overrides }
  const empty: BlueprintEnvelope = { blueprint: { item: 'blueprint', version: 0 } }
  const result = execute(empty, emptyHistory(), command, args, { links: { variant } })
  if (!result.ok) return result
  if (!result.changed) return { ok: true, changes: null }
  const { values, names, variables, formulas, relations } = result.links.variant!
  return { ok: true, changes: { values, names, variables, formulas, relations } }
}

/** A library entry dropped on the canvas: taken in hand and placed where it was dropped. */
export async function dropSubBlueprint(entryId: string, world: Position): Promise<CommandResult> {
  const taken = await takeSubBlueprint(entryId)
  if (!taken.ok) return taken
  const doc = activeDocument()
  const paste = useTool.getState().paste
  const node = doc && rootNode(doc.envelope)
  if (!paste || node?.kind !== 'blueprint') return taken
  const { lookup } = useAssets.getState()
  const offset = pasteOffset(node.payload as Blueprint, clipInfo(paste.clip, lookup), world, lookup)
  const placed = placeHeldInstance(offset)
  return placed.ok ? { ok: true, warnings: [...taken.warnings, ...placed.warnings] } : placed
}

/** The members of a blueprint's instances, which placing and pasting keep (05 § Replacing). */
export function lockedIn(doc: OpenDocument): ReturnType<typeof lockedMembers> {
  return lockedMembers(shownInstances(doc))
}

/** Whether the selection holds a member of an instance, so it must move as whole instances. */
export function selectionHasMembers(doc: OpenDocument, selection: readonly number[]): boolean {
  const list = shownInstances(doc)
  if (!list.length) return false
  const node = rootNode(doc.envelope)
  const entities = node.kind === 'blueprint' ? (node.payload as Blueprint).entities : undefined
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
 * The outlines of the shown blueprint's instances (11 § Canvas and UI): an
 * instance whose source is no longer in the library is missing, and one in
 * `stale` is out of date (11 § Out of date).
 */
export function instanceOutlines(
  doc: OpenDocument | undefined,
  blueprint: Blueprint | null,
  index: LibraryIndex,
  lookup: PrototypeLookup,
  stale: ReadonlySet<string> = new Set()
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
      state: outlineState(source !== undefined, stale.has(instance.id)),
      box
    }
  })
}

const outlineState = (found: boolean, stale: boolean): InstanceOutline['state'] => {
  if (!found) return 'missing'
  return stale ? 'stale' : 'current'
}

// ---------------------------------------------------------------------------
// Selection (11 § Canvas and UI: a member selects its whole instance)

/** The entities of the blueprint a document shows. */
function shownEntities(doc: OpenDocument): readonly { entity_number: number }[] {
  const node = rootNode(doc.envelope)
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
  /**
   * Tile cells (`"x,y"`) that Copy and New blueprint take with the entities
   * (§ Outside the instances), read from the blueprint when copied, so a tile
   * erased since is left out.
   */
  cells?: readonly string[]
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

/** The tiles of `blueprint` that go with the current selection when it is copied. */
export function selectedTiles(blueprint: Blueprint): BlueprintTile[] {
  const { cells } = noteFor(useSelectionNote.getState(), useDocuments.getState().selection)
  if (!cells?.length) return []
  const wanted = new Set(cells)
  return (blueprint.tiles ?? []).filter((t) => wanted.has(`${t.position.x},${t.position.y}`))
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

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/**
 * Selects what lies outside the shown blueprint's instances (11 § Outside the
 * instances): the loose entities, the members at the far end of their wires,
 * and the tiles no instance placed, which Copy and New blueprint take along.
 */
export function selectOutsideInstances(): CommandResult {
  const doc = activeDocument()
  const node = doc && rootNode(doc.envelope)
  if (node?.kind !== 'blueprint') return { ok: false, message: 'Open a blueprint first.' }
  const out = outsideInstances(node.payload as Blueprint, shownInstances(doc))
  if (!out.indexes.length)
    return { ok: false, message: 'Every entity here belongs to a sub-blueprint.' }
  selectWithNote(out.indexes, {
    member: false,
    ids: [],
    cells: out.tiles.map((t) => `${t.position.x},${t.position.y}`)
  })
  const loose = out.indexes.length - out.farEnds
  const parts = [count(loose, 'entity', 'entities') + ' outside sub-blueprints']
  if (out.farEnds)
    parts.push(
      count(out.farEnds, 'sub-blueprint entity', 'sub-blueprint entities') + ' wired to them'
    )
  if (out.tiles.length) parts.push(count(out.tiles.length, 'tile', 'tiles'))
  return { ok: true, warnings: [`Selected ${parts.join(', ')}.`] }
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

/** A sync of the shown blueprint ready to run, or why not. */
type SyncPlan =
  { ok: true; doc: OpenDocument; args: SyncInstancesArgs } | { ok: false; message: string }

/**
 * The `syncInstances` arguments that update instances from their sources, or
 * swap them all to `target`. Each source is read once (or taken from the
 * out-of-date check, when still fresh).
 */
async function planSync(ids: readonly string[], target?: string): Promise<SyncPlan> {
  const picked = targetInstances(ids)
  if (!picked.ok) return picked
  const { doc, list } = picked
  const index = useLibrary.getState().index
  const updates = list.map((i) => ({ id: i.id, source: target ?? i.source }))
  const entries: LibraryEntry[] = []
  for (const id of new Set(updates.map((u) => u.source))) {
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
    const loaded = await freshSource(entry)
    if (!loaded.ok) return loaded
    sources[entry.id] = loaded.value
  }
  // The sources were read asynchronously: run only on the document they were read for.
  const now = activeDocument()
  if (now?.id !== doc.id) return fail('The document changed; try again.')
  const { lookup, db } = useAssets.getState()
  const args: SyncInstancesArgs = { updates, sources, lookup, db }
  return { ok: true, doc: now, args: target === undefined ? args : { ...args, swap: true } }
}

/**
 * Updates instances from their sources, or swaps them all to `target` (a
 * variant picker choice or a relink). The update is one undo step.
 */
export async function updateInstances(
  ids: readonly string[],
  target?: string
): Promise<CommandResult> {
  const plan = await planSync(ids, target)
  if (!plan.ok) return plan
  const selected = selectionParts(plan.doc, useDocuments.getState().selection, selectedIds()).whole
  const result = useDocuments.getState().runCommand(syncInstances, plan.args)
  // An update can remove and append members, so the indexes may now point
  // elsewhere: select the same instances again by id.
  if (result.ok && selected.length) selectInstances(selected.map((i) => i.id))
  return result
}

/**
 * Changes an instance's own parameters (11 § Own parameters) with a variant
 * command, run on a definition that holds only them, and rebuilds the
 * instance from its source with them, as one undo step.
 */
export function changeOwnParameters<A>(
  id: string,
  command: StateCommand<A>,
  args: A
): CommandResult {
  const picked = targetInstances([id])
  if (!picked.ok) return picked
  const { source, overrides } = picked.list[0]!
  const result = changedOwn(source, overrides, command, args)
  if (!result.ok) return result
  if (!result.changes) return { ok: true, warnings: [] }
  const mergeKey = command.mergeKey?.(args)
  return syncOwnParameters(
    picked.list[0]!,
    result.changes,
    command.label(args),
    mergeKey === undefined ? undefined : `${id}:${mergeKey}`
  )
}

/** Drops an instance's own parameters, so it follows its source again. */
export function resetOwnParameters(id: string): CommandResult {
  const picked = targetInstances([id])
  return picked.ok ? syncOwnParameters(picked.list[0]!, null, 'Reset parameters') : picked
}

/** Rebuilds an instance with these own parameters, from the source the inspector shows. */
function syncOwnParameters(
  { id, source }: Instance,
  overrides: ParameterChanges | null,
  label: string,
  mergeKey?: string
): CommandResult {
  const { lookup, db } = useAssets.getState()
  const loaded = currentSource(
    source,
    useSourceChecks.getState().checked,
    useLibrary.getState().index,
    db
  )
  if (!loaded) return fail('The source of that sub-blueprint is still being read; try again.')
  const result = useDocuments.getState().runCommand(syncInstances, {
    updates: [{ id, source, overrides }],
    sources: { [source]: loaded },
    lookup,
    db,
    label,
    mergeKey
  })
  // An out-of-date instance is updated too, which can move its members' indexes.
  if (result.ok) selectInstances([id])
  return result
}

/**
 * Show changes (11 § Out of date): the shown blueprint before and after
 * updating `ids`, worked out on a copy; the document is not changed.
 */
export async function previewUpdate(
  ids: readonly string[]
): Promise<
  | { ok: true; doc: OpenDocument; envelope: BlueprintEnvelope; warnings: string[] }
  | { ok: false; message: string }
> {
  const plan = await planSync(ids)
  if (!plan.ok) return plan
  const { doc, args } = plan
  const result = execute(doc.envelope, emptyHistory(), syncInstances, args, { links: doc.links })
  if (!result.ok) return result
  return { ok: true, doc, envelope: result.envelope, warnings: result.warnings }
}

/** Detach: the instances' entities become ordinary entities of the parent. */
export function detachShownInstances(ids: readonly string[]): CommandResult {
  const picked = targetInstances(ids)
  if (!picked.ok) return picked
  return useDocuments.getState().runCommand(detachInstances, {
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
