import { describe, expect, it } from 'vitest'
import { encodeLayout } from '@core/balancers/sat/encode'
import { balancerNetwork, butterflyNetwork } from '@core/balancers/sat/families'
import { layoutNetwork, type LayoutResult } from '@core/balancers/sat/layout'
import type { SplitterNetwork } from '@core/balancers/sat/network'
import { cadicalSolver } from './cadical-solver'

/** SAT balancer layout (spike #199, docs/spec/06-analysis.md § 9) with cadical-wasm. */

/** The small balancer family network for "n-m". */
const template = (id: string): SplitterNetwork => {
  const [n, m] = id.split('-').map(Number)
  return balancerNetwork(n!, m!)
}

const lay = (
  network: SplitterNetwork,
  width: number,
  length: number,
  edgeSplitters?: boolean
): Promise<LayoutResult> =>
  layoutNetwork(network, { width, length, maxDistance: 5, edgeSplitters }, cadicalSolver, 30_000)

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

  it('lays out the 4 → 4 butterfly with edge splitters: behind the inputs and at the outputs', async () => {
    const r = await lay(butterflyNetwork(4), 4, 9, true)
    expect(verdict(r)).toMatchObject({ status: 'satisfiable', balanced: true })
    const splitterRows = r.rows!.flatMap((row, y) => (row.includes('s^') ? [y] : []))
    expect(splitterRows).toEqual([0, 7])
    // The per-edge network (no colours) lays out the same.
    const plain = { ...butterflyNetwork(4), colours: undefined }
    expect(verdict(await lay(plain, 4, 9))).toMatchObject({ status: 'satisfiable', balanced: true })
  })

  it('keeps a splitter fed by inputs and feeding outputs free with edge splitters', async () => {
    expect((await lay(template('2-2'), 2, 3, true)).status).toBe('satisfiable')
  })

  it('pins no splitter fed by inputs and feeding outputs with edge splitters, one output or two', () => {
    // Pinning a type to a row rules its other places out with one-literal clauses.
    const units = (network: SplitterNetwork, edgeSplitters: boolean): number =>
      encodeLayout(network, {
        width: 4,
        length: 5,
        maxDistance: 5,
        edgeSplitters
      }).cnf.clauses.filter((c) => c.length === 1).length
    for (const id of ['2-1', '2-2']) {
      expect(units(template(id), true), id).toBe(units(template(id), false))
    }
    expect(units(butterflyNetwork(4), true)).toBeGreaterThan(units(butterflyNetwork(4), false))
  })

  it('keeps a splitter with one output free with edge splitters: the top row needs two', async () => {
    expect(verdict(await lay(template('4-1'), 4, 4, true))).toEqual({
      status: 'satisfiable',
      inputs: 4,
      outputs: 1,
      balanced: true,
      lost: true
    })
  })
})
