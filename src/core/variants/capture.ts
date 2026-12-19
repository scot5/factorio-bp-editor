import { changedKeys, jsonEqual } from '../analysis/match'
import { isJsonObject, type BlueprintEnvelope, type JsonObject, type JsonValue } from '../codec'
import { copy } from '../edit/properties'
import {
  entitiesOf,
  entityFinder,
  entityOrphanText,
  entityTakeover,
  replaceInSetting,
  settingAt,
  settingView
} from './entities'
import { settingSignals } from './fields'
import { variantFile } from './file'
import { resolveVariant, variantPlaceholders } from './resolve'
import {
  FIXED_ENTITY_KEYS,
  MAX_SETTING_DEPTH,
  MAX_VARIANT_ENTITIES,
  VariantEntitySchema,
  type VariantDef,
  type VariantEntity,
  type VariantEntitySetting,
  type VariantSignal
} from './types'

/**
 * Turns an edit of a variant's resolved blueprint into own entity settings
 * (docs/spec/10-variants.md § Entity settings). The inspector's forms run
 * their usual commands; what the result differs in from what the variant
 * would inherit is what it stores.
 */

export type CaptureResult =
  | { ok: true; entities: VariantEntity[] }
  /** No message: the edit changed more than entity settings. */
  | { ok: false; message?: string }

/** Objects stored whole: their keys mean nothing apart. */
const WHOLE_KEYS: ReadonlySet<string> = new Set(['color'])

/** Settings are told apart inside plain objects; a signal (with a `name`) or a list is one value. */
const isGroup = (value: JsonValue | undefined): value is JsonObject =>
  value !== undefined && isJsonObject(value) && typeof value['name'] !== 'string'

/** The settings in which `to` differs from `from`. */
function diffSettings(
  from: JsonObject,
  to: JsonObject,
  ignored: ReadonlySet<string> = new Set(),
  path: readonly string[] = []
): VariantEntitySetting[] {
  return changedKeys(from, to, ignored).flatMap((key): VariantEntitySetting[] => {
    const a = from[key]
    const b = to[key]
    const at = [...path, key]
    if (at.length < MAX_SETTING_DEPTH && !WHOLE_KEYS.has(key) && isGroup(a) && isGroup(b))
      return diffSettings(a, b, undefined, at)
    return [{ path: at, ...(b === undefined ? {} : { value: copy(b) }) }]
  })
}

/** Whether `path` is `parent` or below it. */
const isWithin = (path: readonly string[], parent: readonly string[]): boolean =>
  parent.every((key, i) => path[i] === key)

/**
 * An own value as it is stored: what the variant filled in for a placeholder
 * that the base's setting uses goes back to the placeholder, so the setting
 * follows the parameter as the base's does. Kept as typed when that would not
 * resolve to what was typed.
 */
function inBaseNames(
  setting: VariantEntitySetting,
  base: JsonObject | undefined,
  placeholders: ReadonlyMap<string, VariantSignal>
): VariantEntitySetting {
  const { path, value } = setting
  if (value === undefined || placeholders.size === 0) return setting
  const used = settingSignals(settingView(path, settingAt(base, path)))
  const back = new Map<string, VariantSignal>()
  for (const [placeholder, signal] of placeholders)
    if (used.has(placeholder) && !back.has(signal.name))
      back.set(signal.name, { name: placeholder })
  const stored = replaceInSetting(path, value, back)
  return stored !== undefined && jsonEqual(replaceInSetting(path, stored, placeholders), value)
    ? { path, value: stored }
    : setting
}

/** Whether an edit kept the blueprint's entities, and everything that is no entity. */
function onlySettingsChanged(before: JsonObject, after: JsonObject): boolean {
  if (changedKeys(before, after, new Set(['entities'])).length > 0) return false
  const was = entitiesOf(before)
  const is = entitiesOf(after)
  return (
    was.length === is.length &&
    was.every((from, i) => {
      const to = is[i]
      if (from === to) return true
      return (
        from !== undefined &&
        to !== undefined &&
        [...FIXED_ENTITY_KEYS].every((key) => jsonEqual(from[key], to[key]))
      )
    })
  )
}

/**
 * The variant's `entities` after an edit that turned its resolved blueprint
 * `before` into `after`. Own settings the edit did not touch stay as they
 * are; one set back to the inherited value is dropped.
 */
export function captureSettings(
  base: BlueprintEnvelope,
  variant: VariantDef,
  before: BlueprintEnvelope,
  after: BlueprintEnvelope
): CaptureResult {
  if (!('blueprint' in base) || !('blueprint' in before) || !('blueprint' in after))
    return { ok: false }
  if (!onlySettingsChanged(before.blueprint, after.blueprint)) return { ok: false }

  const items = variant.entities ?? []
  const was = entitiesOf(before.blueprint)
  const bare = resolveVariant(base.blueprint, { ...variant, entities: [] })
  const inherited = entitiesOf(bare.blueprint)
  // Excluded entities are not in the resolved blueprint, so its indexes can differ from the base's.
  const { baseIndexes } = bare
  const baseEntities = entitiesOf(base.blueprint)
  const placeholders = variantPlaceholders(base.blueprint, variant)
  const finder = entityFinder(base.blueprint, items)

  const next: (VariantEntity | undefined)[] = [...items]
  for (const [index, to] of entitiesOf(after.blueprint).entries()) {
    const from = was[index]
    const baseIndex = baseIndexes[index]
    if (!to || from === to || baseIndex === undefined) continue
    const at = finder.itemOf(baseIndex)
    const item = at === undefined ? undefined : items[at]
    const fresh = diffSettings(inherited[index] ?? {}, to, FIXED_ENTITY_KEYS)
    const kept = (item?.settings ?? []).filter(
      ({ path }) =>
        jsonEqual(settingAt(from, path), settingAt(to, path)) &&
        !fresh.some((s) => s.path.length < path.length && isWithin(path, s.path))
    )
    const added = fresh
      .filter((s) => !kept.some((k) => isWithin(s.path, k.path)))
      .map((s) => inBaseNames(s, baseEntities[baseIndex], placeholders))
    const settings = [...kept, ...added]
    const key = item?.key ?? finder.keyOf(baseIndex)
    if (!key) return { ok: false }
    next[at ?? next.length] = settings.length > 0 ? { key, settings } : undefined
  }
  return checked(
    base.blueprint,
    variant,
    next.filter((item) => item !== undefined)
  )
}

/** Refuses settings that could not be saved, or whose place an orphan would take. */
function checked(base: JsonObject, variant: VariantDef, entities: VariantEntity[]): CaptureResult {
  if (
    entities.length > MAX_VARIANT_ENTITIES ||
    entities.some((e) => !VariantEntitySchema.safeParse(e).success)
  )
    return { ok: false, message: 'A variant cannot keep these settings. Change them in the base.' }
  if (variantFile({ ...variant, entities }) === null)
    return {
      ok: false,
      message: 'The variant would be too large to save (64 KB). Change these settings in the base.'
    }
  const orphan = entityTakeover(base, variant.entities ?? [], entities)
  return orphan ? { ok: false, message: takeoverMessage(orphan) } : { ok: true, entities }
}

/** Why own settings cannot be cleared while `orphan` would take their place. */
export const takeoverMessage = (orphan: VariantEntity): string =>
  `The settings of “${entityOrphanText(orphan).title}”, which is no longer in the base, would take their place. Remove those first.`
