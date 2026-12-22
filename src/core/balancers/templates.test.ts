import { describe, expect, it } from 'vitest'
import { beltGraph, checkBalancer, type BalancerReport } from '../analysis'
import type { Direction } from '../geometry'
import { layoutBlueprint, type Blueprint } from '../model'
import { fallbackPrototypeLookup } from '../prototypes'
import { placeTemplate, resolveTier, type PlacedEntity } from './find'
import { BALANCER_TEMPLATES, type BalancerTemplate } from './templates'

/** Runs check_balancer's core on placed template entities, as the tool does. */
function checkPlaced(entities: readonly PlacedEntity[]): BalancerReport {
  const blueprint = {
    item: 'blueprint',
    version: 0,
    entities: entities.map((e, i) => ({
      entity_number: i + 1,
      name: e.name,
      position: e.position,
      direction: e.direction,
      ...(e.type ? { type: e.type } : {})
    }))
  } as unknown as Blueprint
  const layout = layoutBlueprint(blueprint, fallbackPrototypeLookup)
  // A long budget: `tu` must come from every combination, not a stopped check.
  return checkBalancer(
    beltGraph(layout, (n) => fallbackPrototypeLookup(n)?.type),
    {
      budgetMs: 60_000
    }
  )
}

const tier = resolveTier(null)

function check(t: BalancerTemplate, direction: Direction): BalancerReport {
  return checkPlaced(placeTemplate(t, tier, { x: 0, y: 0 }, direction).entities)
}

describe('balancer templates', () => {
  it('have unique ids', () => {
    const ids = BALANCER_TEMPLATES.map((t) => t.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('have at most one plain and one TU template per size, the plain one first', () => {
    for (const t of BALANCER_TEMPLATES) {
      const size = `${t.inputs}-${t.outputs}`
      expect([size, `${size}-tu`]).toContain(t.id)
      if (t.id === size) continue
      // A -tu template is TU, and exists only when the size's plain one is not.
      expect(t.tu).toBe(true)
      expect(BALANCER_TEMPLATES.find((p) => p.id === size)?.tu).not.toBe(true)
    }
  })

  for (const t of BALANCER_TEMPLATES) {
    it(`${t.id}${t.tu ? ' tu' : ''} is a balancer facing every way`, () => {
      for (const direction of [0, 4, 8, 12] as const) {
        const report = check(t, direction)
        const summary = {
          direction,
          inputs: report.inputs.length,
          outputs: report.outputs.length,
          lost: report.lost.every((l) => l === 0),
          balanced: report.balanced,
          tu: report.throughput_unlimited?.ok,
          checked: report.throughput_unlimited?.checked
        }
        expect(summary).toEqual({
          direction,
          inputs: t.inputs,
          outputs: t.outputs,
          lost: true,
          balanced: true,
          tu: t.tu,
          checked: 'all'
        })
      }
    })
  }
})
