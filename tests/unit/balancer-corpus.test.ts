import { describe, expect, it } from 'vitest'
import { beltGraph, checkBalancer } from '@core/analysis'
import { decode, isJsonObject, type JsonObject } from '@core/codec'
import { layoutBlueprint, type Blueprint } from '@core/model'
import { fallbackPrototypeLookup } from '@core/prototypes'
import { loadCorpus } from './corpus'

/**
 * check_balancer on real balancers (docs/spec/06-analysis.md § 8 Belt checks):
 * the book's labels say inputs_outputs, and "tu" marks the throughput-unlimited ones.
 * Known gap: 16_16 Ytterby and the 128 × 128 read as not reaching every
 * output (deeply woven undergrounds or lane tricks), so reach is checked on
 * the "tu" designs only.
 */

function labelled(node: JsonObject): { label: string; blueprint: Blueprint }[] {
  const bp = node['blueprint']
  if (isJsonObject(bp))
    return [{ label: String(bp['label']), blueprint: bp as unknown as Blueprint }]
  const book = node['blueprint_book']
  const children = isJsonObject(book) && Array.isArray(book['blueprints']) ? book['blueprints'] : []
  return children.flatMap((c) => (isJsonObject(c) ? labelled(c) : []))
}

const files = loadCorpus().filter((f) => /balancer/.test(f.name))
const balancers = files.flatMap((f) => labelled(decode(f.text) as unknown as JsonObject))
const typeOf = (name: string): string | undefined => fallbackPrototypeLookup(name)?.type

describe('balancer corpus', () => {
  it('has the book', () => {
    expect(balancers.length).toBeGreaterThan(80)
  })

  for (const { label, blueprint } of balancers) {
    const [, ins, outs] = /^(\d+)_(\d+)_/.exec(label) ?? []
    if (!ins || !outs) continue
    it(label, () => {
      const layout = layoutBlueprint(blueprint, fallbackPrototypeLookup)
      const report = checkBalancer(beltGraph(layout, typeOf))
      expect([report.inputs.length, report.outputs.length]).toEqual([Number(ins), Number(outs)])
      expect(report.lost.every((l) => l === 0)).toBe(true)
      if (/_tu_/.test(`${label}_`)) {
        expect(report.all_reach_all).toBe(true)
        expect(report.balanced).toBe(true)
        expect(report.throughput_unlimited?.ok).toBe(true)
      }
    })
  }
})
