import { describe, expect, it } from 'vitest'
import { BALANCER_TEMPLATES } from '@core/balancers'
import { layoutNetwork, type LayoutResult } from '@core/balancers/sat/layout'
import { butterflyNetwork, networkOfGrid, type SplitterNetwork } from '@core/balancers/sat/network'
import { cadicalSolver } from './cadical-solver'

/** SAT balancer layout (spike #199, docs/spec/06-analysis.md § 9) with cadical-wasm. */

const template = (id: string): SplitterNetwork =>
  networkOfGrid(BALANCER_TEMPLATES.find((t) => t.id === id)!.grid)

const lay = (network: SplitterNetwork, width: number, length: number): Promise<LayoutResult> =>
  layoutNetwork(network, { width, length, maxDistance: 5 }, cadicalSolver, 30_000)

const verdict = (r: LayoutResult): unknown => ({
  status: r.status,
  inputs: r.report?.inputs.length,
  outputs: r.report?.outputs.length,
  balanced: r.report?.balanced,
  lost: r.report?.lost.every((l) => l === 0)
})

describe('SAT balancer layout', () => {
  it('lays out 2 → 2 as a splitter on two belts', async () => {
    const r = await lay(template('2-2'), 2, 2)
    expect(r.rows).toEqual(['s^ s^', 'b^ b^'])
    expect(verdict(r)).toEqual({
      status: 'satisfiable',
      inputs: 2,
      outputs: 2,
      balanced: true,
      lost: true
    })
  })

  it('refuses a grid narrower than the inputs', async () => {
    expect((await lay(template('2-2'), 1, 3)).status).toBe('unsatisfiable')
  })

  it('lays out 1 → 4 and a looped 1 → 3, checked by check_balancer', async () => {
    expect(verdict(await lay(template('1-4'), 4, 3))).toEqual({
      status: 'satisfiable',
      inputs: 1,
      outputs: 4,
      balanced: true,
      lost: true
    })
    expect(verdict(await lay(template('1-3'), 5, 5))).toEqual({
      status: 'satisfiable',
      inputs: 1,
      outputs: 3,
      balanced: true,
      lost: true
    })
  })

  it('lays out the 4 → 4 butterfly with undergrounds, and proves 4 × 4 too short', async () => {
    expect((await lay(butterflyNetwork(4), 4, 4)).status).toBe('unsatisfiable')
    const r = await lay(butterflyNetwork(4), 4, 9)
    expect(verdict(r)).toEqual({
      status: 'satisfiable',
      inputs: 4,
      outputs: 4,
      balanced: true,
      lost: true
    })
    expect(r.rows!.join(' ')).toMatch(/i\^/)
  })
})
