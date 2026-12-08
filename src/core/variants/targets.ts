import type { JsonObject } from '../codec'
import { numberSlotValues, settingSignals } from './fields'
import { isPlaceholder, parametersOf, wholeNumber, type BaseParameter } from './types'

/**
 * Everything a variant can set (docs/spec/10-variants.md § Settings values):
 * the blueprint's parameter entries, then the values in its settings that no
 * entry covers. The game lists only the entries the user touched in its
 * parameter dialog, so a signal or an amount that was never ticked is in the
 * settings but not in `parameters`.
 *
 * A settings value is an id (a signal, item, fluid or recipe name) or a whole
 * amount. Ids that an entry names, placeholders, and amounts equal to a
 * number entry's value (the game matches numbers by value, so they are that
 * entry) are left out. Settings values get indexes past the list, ids first
 * in the order they are found, then amounts in ascending order.
 */
export function variantTargets(blueprint: JsonObject): BaseParameter[] {
  const parameters = parametersOf(blueprint)
  const list = blueprint['parameters']
  let index = Array.isArray(list) ? list.length : 0
  const ids = new Set(parameters.map((p) => p.id))
  const numbers = new Set(parameters.map((p) => wholeNumber(p.number)))

  const settings: BaseParameter[] = []
  for (const name of settingSignals(blueprint).keys()) {
    if (ids.has(name) || isPlaceholder(name)) continue
    settings.push({
      index: index++,
      type: 'id',
      id: name,
      dependent: false,
      asked: false,
      setting: true
    })
  }
  const amounts = [...new Set(numberSlotValues(blueprint))]
    .filter((n) => !numbers.has(n))
    .sort((a, b) => a - b)
  for (const n of amounts)
    settings.push({
      index: index++,
      type: 'number',
      number: String(n),
      dependent: false,
      asked: false,
      setting: true
    })
  return [...parameters, ...settings]
}
