import { create } from 'zustand'
import type { BlueprintEntity } from '@core/model'
import type { PrototypeLookup } from '@core/prototypes'
import {
  bindShared,
  emptySharedIndex,
  toShared,
  type Scenario,
  type SharedIndex,
  type SlotEntity
} from '@core/sim'
import { scenariosOf, useDebug } from './debug'

/**
 * The shared scenario library in the renderer
 * (docs/spec/09-circuit-debugger.md § Scenario library): the index from
 * main, saving a blueprint's scenario with slots, and applying one to a
 * blueprint through the slot mapping.
 */

export type SharedOutcome = { ok: true; message?: string } | { ok: false; message: string }

interface SharedState {
  index: SharedIndex
  loaded: boolean
  refresh(): Promise<void>
}

export const useShared = create<SharedState>()((set) => ({
  index: emptySharedIndex(),
  loaded: false,
  async refresh() {
    const result = await window.api.library.listShared()
    if (result.ok) set({ index: result.value, loaded: true })
  }
}))

/** What slots can match among a blueprint's entities: name, prototype type, and station for stops. */
export function slotEntitiesOf(
  entities: readonly BlueprintEntity[],
  lookup: PrototypeLookup
): SlotEntity[] {
  return entities.map((e) => {
    const type = lookup(e.name)?.type
    const station =
      type === 'train-stop' && typeof e['station'] === 'string' ? e['station'] : undefined
    return {
      entity: e.entity_number,
      name: e.name,
      ...(type ? { type } : {}),
      ...(station === undefined ? {} : { station })
    }
  })
}

/** The scenario as it would be shared: slots made from the blueprint's entities. */
export const sharedDraft = (s: Scenario, entities: readonly SlotEntity[]): Scenario =>
  toShared(s, entities)

/** Saves a shared draft (with the user's slot labels) to the scenario library. */
export async function saveShared(draft: Scenario): Promise<SharedOutcome> {
  const result = await window.api.library.createShared(draft)
  await useShared.getState().refresh()
  return result.ok
    ? { ok: true, message: `Saved “${draft.name}” to the scenario library.` }
    : { ok: false, message: result.message }
}

/**
 * Adds a shared scenario, bound with `mapping`, to a blueprint's scenarios
 * and makes it the active one. Unmapped slots are skipped with a warning.
 */
export function applyShared(
  shared: Scenario,
  sharedId: string,
  mapping: ReadonlyMap<string, number | undefined>,
  docId: string,
  path: readonly number[],
  entities: readonly SlotEntity[]
): SharedOutcome {
  const bound = bindShared(shared, mapping, sharedId, crypto.randomUUID(), entities)
  const store = useDebug.getState()
  const config = scenariosOf(store, docId, path)
  store.setScenarios(docId, path, { list: [...config.list, bound], active: bound.id })
  const left = (shared.slots ?? []).filter((s) => mapping.get(s.id) === undefined).length
  const what = left === 1 ? '1 slot is' : `${left} slots are`
  return {
    ok: true,
    message: left
      ? `Applied “${shared.name}”. ${what} unbound; their parts are skipped.`
      : `Applied “${shared.name}”.`
  }
}

/** How a slot is matched: "station Iron", "name iron-chest", or "anything". */
export function matchText(m: NonNullable<Scenario['slots']>[number]['match']): string {
  if (m.station !== undefined) return `station ${m.station}`
  if (m.name !== undefined) return `name ${m.name}`
  if (m.type !== undefined) return `type ${m.type}`
  return 'picked by hand'
}
