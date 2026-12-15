import { decode, encode, rootKind, rootPayload, type BlueprintEnvelope } from '@core/codec'
import {
  copySelection,
  cutEntities,
  entityIndex,
  mirrorClip,
  pasteCollisions,
  pasteEntities,
  pasteOffset,
  rotateClip,
  type ClipInfo,
  type LockedMembers,
  type MirrorAxis,
  type Turn
} from '@core/edit'
import type { Position, SpatialIndex } from '@core/geometry'
import { migrate1to2 } from '@core/migrate'
import { rootNode, type Blueprint, type BlueprintLayout, type EntityLayout } from '@core/model'
import type { PrototypeLookup } from '@core/prototypes'
import type { WireSegment } from '@core/sprites'
import type { Ghost, GhostOverlap, PasteGhost, SpriteSource } from '../canvas/scene'
import { migrateOptions, useAssets } from './assets'
import { useBookImport } from './book-import'
import { useDocuments, type CommandResult, type OpenDocument } from './documents'
import {
  askParametersAt,
  lockedIn,
  placeHeldInstance,
  reorientInstance,
  selectedTiles
} from './subbp'
import { useTool } from './tool'

/**
 * Copy, cut, paste and extract (docs/spec/05-editing.md § Copy and paste).
 * Copy and cut put the selection on the system clipboard as a blueprint
 * string, which the game can paste too. Ctrl+V with a blueprint on the canvas
 * takes a pasted blueprint string in hand as a ghost; a click pastes it.
 */

const plural = (n: number): string => (n === 1 ? '1 entity' : `${n} entities`)

/** The active blueprint and the selection, or null when none is shown. */
function activeSelection(): {
  doc: OpenDocument
  blueprint: Blueprint
  selection: number[]
} | null {
  const { documents, activeId, selection } = useDocuments.getState()
  const doc = documents.find((d) => d.id === activeId)
  const node = doc && rootNode(doc.envelope)
  if (node?.kind !== 'blueprint') return null
  return { doc: doc!, blueprint: node.payload as Blueprint, selection }
}

/** The selection as a clipboard blueprint, or null when nothing is selected. */
function selectionClip(): Blueprint | null {
  const active = activeSelection()
  if (!active?.selection.length) return null
  const { lookup } = useAssets.getState()
  return copySelection(active.blueprint, active.selection, lookup, selectedTiles(active.blueprint))
}

const envelopeOf = (clip: Blueprint): BlueprintEnvelope =>
  ({ blueprint: clip }) as unknown as BlueprintEnvelope

/** Ctrl+C: the selection goes to the system clipboard as a blueprint string. */
export async function copyToClipboard(): Promise<CommandResult> {
  const clip = selectionClip()
  if (!clip) return { ok: false, message: 'Select something to copy.' }
  try {
    await window.api.clipboard.writeText(encode(envelopeOf(clip)))
  } catch (error) {
    return { ok: false, message: `Could not copy: ${String(error)}` }
  }
  return { ok: true, warnings: [`Copied ${plural(clip.entities?.length ?? 0)}.`] }
}

/** Ctrl+X: copy, then delete the selection (one undo step, "Cut"). */
export async function cutToClipboard(): Promise<CommandResult> {
  const active = activeSelection()
  const copied = await copyToClipboard()
  if (!copied.ok || !active) return copied
  const result = useDocuments.getState().runCommand(cutEntities, {
    indexes: active.selection,
    lookup: useAssets.getState().lookup
  })
  return result.ok ? { ok: true, warnings: [`Cut ${plural(active.selection.length)}.`] } : result
}

/** Opens the selection as a new blueprint document; the source is unchanged. */
export function extractSelection(): CommandResult {
  const clip = selectionClip()
  if (!clip) return { ok: false, message: 'Select something to extract.' }
  useDocuments.getState().openEnvelope(envelopeOf(clip))
  return { ok: true, warnings: [] }
}

/**
 * A pasted string as a clipboard: a single blueprint with entities or tiles
 * (1.1 strings are migrated), else null (books and planners import instead).
 */
export function clipFromText(text: string): Blueprint | null {
  let envelope: BlueprintEnvelope
  try {
    envelope = migrate1to2(decode(text), migrateOptions()).envelope
  } catch {
    return null
  }
  if (rootKind(envelope) !== 'blueprint') return null
  const clip = rootPayload(envelope) as Blueprint
  return clip.entities?.length || clip.tiles?.length ? clip : null
}

/** Takes the clipboard in hand. Returns false when the text is no single blueprint. */
export function startPaste(text: string): boolean {
  if (!activeSelection()) return false
  const clip = clipFromText(text)
  if (!clip) return false
  useTool.getState().setPaste(clip)
  return true
}

/**
 * Paste button: the system clipboard's blueprint in hand. A book goes to the
 * library's Import a book dialog, as with Ctrl+V (05 § Copy and paste).
 */
export async function pasteFromClipboard(): Promise<CommandResult> {
  const text = await window.api.clipboard.readText()
  if (startPaste(text)) return { ok: true, warnings: [] }
  if (isBookString(text)) {
    useBookImport.getState().ask(text)
    return { ok: true, warnings: [] }
  }
  return { ok: false, message: 'The clipboard holds no blueprint to paste.' }
}

function isBookString(text: string): boolean {
  try {
    return rootKind(decode(text)) === 'blueprint_book'
  } catch {
    return false
  }
}

/** R / Shift+R and F / G while pasting: turns or flips the clipboard in hand. */
export function turnPaste(turn: Turn): void {
  const { paste, setPaste } = useTool.getState()
  if (paste?.instance) reorientInstance(paste.instance, turn)
  else if (paste) setPaste(rotateClip(paste.clip, turn, useAssets.getState().lookup))
}

export function flipPaste(axis: MirrorAxis): void {
  const { paste, setPaste } = useTool.getState()
  if (paste?.instance) reorientInstance(paste.instance, axis)
  else if (paste) setPaste(mirrorClip(paste.clip, axis, useAssets.getState().lookup))
}

// ---------------------------------------------------------------------------
// The paste ghost

export interface PasteContext {
  blueprint: Blueprint
  layout: BlueprintLayout
  lookup: PrototypeLookup
  info: ClipInfo
  /** The clipboard's ghosts where its entities are in the clipboard. */
  parts: readonly Ghost[]
  /** The clipboard's wires, where its entities are in the clipboard. */
  wires: readonly WireSegment[]
  /** The target's sub-blueprint members (`lockedIn`), which a paste keeps. */
  locked: LockedMembers
}

/** The clipboard's entities as ghosts, with sprites from a sprite source of the clipboard itself. */
export function pasteParts(
  info: ClipInfo,
  spriteSource: SpriteSource | null,
  icon: (name: string) => string | null
): Ghost[] {
  return info.layout.entities.map((e) => ({
    layout: e,
    layers: spriteSource?.entity(e) ?? null,
    icon: icon(e.entity.name),
    overlap: 'none'
  }))
}

const indexes = new WeakMap<BlueprintLayout, SpatialIndex<EntityLayout>>()

/**
 * The paste ghost for a cursor position. The overlap check only reruns when
 * the snapped offset changes.
 */
export function pasteGhostFactory(context: PasteContext): (world: Position) => PasteGhost {
  let last: PasteGhost | null = null
  return (world) => {
    const { blueprint, layout, lookup, info, parts, wires, locked } = context
    const offset = pasteOffset(blueprint, info, world, lookup)
    if (last?.offset.x === offset.x && last.offset.y === offset.y) return last
    let index = indexes.get(layout)
    if (!index) {
      index = entityIndex(layout.entities)
      indexes.set(layout, index)
    }
    const hits = pasteCollisions(info, offset, index, lookup, locked)
    const overlap = new Map<number, GhostOverlap>([
      ...hits.replaces.map((i): [number, GhostOverlap] => [i, 'replaces']),
      ...hits.kept.map((i): [number, GhostOverlap] => [i, 'kept'])
    ])
    const counts = [
      hits.replaces.length ? ` replaces ${hits.replaces.length}` : '',
      hits.kept.length ? ` kept ${hits.kept.length}` : ''
    ].join('')
    last = {
      parts: parts.map((p, i) => {
        const o = overlap.get(i)
        return o ? { ...p, overlap: o } : p
      }),
      offset,
      wires,
      state: `${parts.length}@${offset.x},${offset.y}${counts}`
    }
    return last
  }
}

/**
 * A click with the clipboard in hand: pastes it at the ghost (it stays in
 * hand). Pastes of one drag share a `stroke` (one undo step). With a
 * sub-blueprint in hand, places an instance (11); with Shift, asks for its
 * parameters first.
 */
export function pasteAt(ghost: PasteGhost, stroke?: number, shift = false): CommandResult {
  const active = activeSelection()
  const paste = useTool.getState().paste
  if (!active || !paste) return { ok: true, warnings: [] }
  if (paste.instance) return shift ? askParametersAt(ghost.offset) : placeHeldInstance(ghost.offset)
  const { lookup, db } = useAssets.getState()
  return useDocuments.getState().runCommand(pasteEntities, {
    clip: paste.clip,
    offset: ghost.offset,
    lookup,
    db,
    locked: lockedIn(active.doc),
    ...(stroke === undefined ? {} : { stroke })
  })
}
