import { describe, expect, it } from 'vitest'
import { decode, isJsonObject } from '@core/codec'
import { parameterRows } from '@core/agent'
import { rootNode } from '@core/model'
import { loadCorpus } from './corpus'

/** get_parameters on the corpus stations (docs/spec/07-agent-acp.md § Read tools). */

const stations = loadCorpus().filter((f) =>
  ['provider_station.txt', 'requester_station.txt', 'updated_provider_station.txt'].includes(f.name)
)

describe('parameterRows on corpus stations', () => {
  it('finds the corpus stations', () => {
    expect(stations).toHaveLength(3)
  })

  for (const file of stations) {
    it(`${file.name}: every asked placeholder is used, and uses name real entities`, () => {
      const blueprint = rootNode(decode(file.text)).payload
      const numbers = new Set(
        (blueprint['entities'] as unknown[]).flatMap((e) =>
          isJsonObject(e) && typeof e['entity_number'] === 'number' ? [e['entity_number']] : []
        )
      )
      const rows = parameterRows(blueprint)
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) {
        for (const n of row.used_by) expect(numbers).toContain(n)
        if (row.type === 'id' && row.asked && row.id?.startsWith('parameter-')) {
          expect(row.used_by.length, `${row.id} unused`).toBeGreaterThan(0)
        }
      }
    })
  }
})
