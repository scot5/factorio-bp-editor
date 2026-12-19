import { produce, type Draft } from 'immer'
import { unpackVersion, type BlueprintEnvelope, type JsonObject, type JsonValue } from '../codec'
import { walk, type Blueprint } from '../model'
import { remapReferences } from './clipboard'

/**
 * Export rules (docs/spec/05-editing.md § Export): dense `entity_number`s and
 * the optional version stamp. They only change the exported string, never the
 * open document.
 */

export interface ExportOptions {
  /** A packed version to stamp on every item (`Stamp game version`). */
  stampVersion?: number
}

/**
 * The envelope as it is exported: every blueprint whose entities are not
 * numbered 1..n in array order is renumbered in that order, with its wires,
 * schedules and stock connections remapped, and the version is stamped when
 * asked. Returns `envelope` itself when nothing changes, so an unedited
 * import exports exactly as it came in.
 */
export function prepareExport(
  envelope: BlueprintEnvelope,
  options: ExportOptions = {}
): BlueprintEnvelope {
  const { stampVersion } = options
  let changes = false
  walk(envelope, (node) => {
    if (node.kind === 'blueprint' && needsRenumber(node.payload as Blueprint)) changes = true
    if (stampVersion !== undefined && stampedVersion(node.payload, stampVersion) !== undefined)
      changes = true
  })
  if (!changes) return envelope
  return produce(envelope, (draft) => {
    walk(draft as BlueprintEnvelope, (node) => {
      if (node.kind === 'blueprint') renumberDraft(node.payload as Draft<Blueprint>)
      const version =
        stampVersion === undefined ? undefined : stampedVersion(node.payload, stampVersion)
      if (version !== undefined) node.payload['version'] = version
    })
  })
}

/** True when the entities are not numbered 1..n in array order. */
export function needsRenumber(blueprint: Blueprint): boolean {
  return (blueprint.entities ?? []).some((e, i) => e.entity_number !== i + 1)
}

/**
 * The version to write over `item`'s, or `undefined` to keep it: an item from
 * the same major.minor.patch keeps its own build part, which the install's
 * `info.json` does not have.
 */
function stampedVersion(item: JsonObject, stamp: number): number | undefined {
  const current = item['version']
  if (typeof current !== 'number' || !Number.isSafeInteger(current) || current < 0) return stamp
  const a = unpackVersion(current)
  const b = unpackVersion(stamp)
  const same = a.major === b.major && a.minor === b.minor && a.patch === b.patch
  return same ? undefined : stamp
}

/** `renumberDraft` on a plain blueprint, in place (10 § Excluded entities). */
export function renumberEntities(blueprint: JsonObject): void {
  renumberDraft(blueprint as unknown as Draft<Blueprint>)
}

/**
 * Numbers the entities 1..n in array order and remaps the references to them.
 * References to numbers no entity has are dropped, as they would point at a
 * different entity afterwards. Keys stay where they were; a list left empty
 * is removed.
 */
function renumberDraft(blueprint: Draft<Blueprint>): void {
  if (!needsRenumber(blueprint as Blueprint)) return
  const entities = blueprint.entities ?? []
  const numbers = new Map<number, number>()
  entities.forEach((e, i) => {
    if (!numbers.has(e.entity_number)) numbers.set(e.entity_number, i + 1)
  })
  const remapped = remapReferences(blueprint as Blueprint, numbers)
  entities.forEach((e, i) => {
    e.entity_number = i + 1
  })
  const target = blueprint as unknown as Record<string, JsonValue>
  for (const key of ['schedules', 'stock_connections', 'wires']) {
    if (!(key in target)) continue
    const value = remapped[key]
    if (value === undefined) delete target[key]
    else target[key] = value
  }
}
