import { isJsonObject, type JsonObject, type JsonValue } from '../codec'
import { byOrder, type EntityStats, type PrototypeDb } from '../prototypes'
import { withKey } from './circuit'

/**
 * Logistic requests: the `request_filters` sections of requester and buffer
 * chests, roboports, space platform hubs, cargo landing pads and spidertrons
 * (docs/spec/05-editing.md § Inspector editing). Shapes follow
 * `runtime-api.json`'s `BlueprintLogisticSections`; sections and their filters
 * are edited with the `LogisticSections` helpers in `circuit.ts`.
 */

/** The request settings of one prototype. */
export interface RequestFormSpec {
  /** Each request names the planet it imports from (space platform hubs). */
  importFrom: boolean
  /** `request_from_buffers` (requester chests). */
  requestFromBuffers: boolean
  /** `trash_not_requested`. */
  trashNotRequested: boolean
}

const spec = (importFrom: boolean, fromBuffers: boolean, trash: boolean): RequestFormSpec => ({
  importFrom,
  requestFromBuffers: fromBuffers,
  trashNotRequested: trash
})

const BY_TYPE: Readonly<Record<string, RequestFormSpec>> = {
  roboport: spec(false, false, false),
  'space-platform-hub': spec(true, false, true),
  'cargo-landing-pad': spec(false, false, true),
  'spider-vehicle': spec(false, false, true)
}

const BY_LOGISTIC_MODE: Readonly<Record<string, RequestFormSpec>> = {
  requester: spec(false, true, true),
  buffer: spec(false, false, true)
}

/**
 * The request settings of a prototype type, or undefined when it requests
 * nothing. Logistic chests need the prototype's `logistic_mode` (game data):
 * only requester and buffer chests request.
 */
export function requestForm(
  type: string | undefined,
  stats: EntityStats | undefined
): RequestFormSpec | undefined {
  if (type === 'logistic-container') {
    const mode = stats?.logisticMode
    return mode !== undefined && Object.hasOwn(BY_LOGISTIC_MODE, mode)
      ? BY_LOGISTIC_MODE[mode]
      : undefined
  }
  return type !== undefined && Object.hasOwn(BY_TYPE, type) ? BY_TYPE[type] : undefined
}

const REQUESTS_ORDER = ['sections', 'request_from_buffers', 'trash_not_requested']

/**
 * `request_filters` with a switch set: `true` writes it, `false` (the default)
 * removes it. Undefined when nothing is left, as the game omits it.
 */
export function withRequestFlag(
  requests: JsonValue | undefined,
  key: 'request_from_buffers' | 'trash_not_requested',
  on: boolean
): JsonObject | undefined {
  return nonEmpty(
    withKey(isJsonObject(requests) ? requests : {}, key, on || undefined, REQUESTS_ORDER)
  )
}

/** `obj`, or undefined when it has no keys. */
export function nonEmpty(obj: JsonObject): JsonObject | undefined {
  return Object.keys(obj).length ? obj : undefined
}

/** The planet a new request imports from: `nauvis` when the game data has it, as the game writes. */
export function defaultImportFrom(db: PrototypeDb | null): string | undefined {
  return db?.planets['nauvis'] ? 'nauvis' : undefined
}

/** Planets for the import-from picker, in menu order. */
export function planetChoices(db: PrototypeDb): string[] {
  return Object.entries(db.planets)
    .map(([name, p]) => ({ name, order: p.order ?? '' }))
    .toSorted(byOrder)
    .map((p) => p.name)
}

/** The count a new request asks for: the item's stack size, else 1. */
export function defaultRequestCount(db: PrototypeDb | null, item: string): number {
  return db?.items[item]?.stackSize ?? 1
}
