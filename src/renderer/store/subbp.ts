import { create } from 'zustand'
import { decode, DecodeError, type BlueprintEnvelope } from '@core/codec'
import {
  clipInfo,
  composed,
  pasteOffset,
  placeInstance,
  type MirrorAxis,
  type Turn
} from '@core/edit'
import type { Position } from '@core/geometry'
import { getNode, pathKey, type Blueprint, type BookPath } from '@core/model'
import type { LibraryIndex } from '@core/library'
import type { PrototypeLookup } from '@core/prototypes'
import {
  cycleMessage,
  instanceBoxes,
  lockedCells,
  lockedMembers,
  materialise,
  orient,
  type Instance
} from '@core/subbp'
import type { VariantDef } from '@core/variants'
import type { InstanceOutline } from '../canvas/outlines'
import { useAssets } from './assets'
import { useDocuments, type CommandResult, type OpenDocument } from './documents'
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

const fail = (message: string): CommandResult => ({ ok: false, message })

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
  if (entry.kind !== 'blueprint' && entry.kind !== 'variant')
    return fail('Only a blueprint or a variant can be a sub-blueprint.')
  const cycle = cycleFor(doc, entry.id)
  if (cycle) return fail(cycle)
  const request = ++takeRequest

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
