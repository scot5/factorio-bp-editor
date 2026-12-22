import { describe, expect, it } from 'vitest'
import { balancerNetwork, tuBalancerNetwork } from '@core/balancers/sat/families'
import type { SatSolver } from '@core/balancers/sat/layout'
import { smallestLayout } from '@core/balancers/sat/search'
import { cadicalSolver } from './cadical-solver'

/** The smallest-layout search behind `pnpm gen:balancers` (docs/spec/06-analysis.md § 9). */

const options = { maxDistance: 5, budgetMs: 30_000 }

describe('smallestLayout', () => {
  it('finds 2 → 2 as one splitter on two belts', async () => {
    const r = await smallestLayout(balancerNetwork(2, 2), cadicalSolver, options)
    expect(r.found).toMatchObject({ width: 2, length: 2, tu: true, rows: ['s^ s^', 'b^ b^'] })
    expect(r.timedOut).toBe(false)
  })

  it('tries sizes by area and finds the 4 → 4 butterfly without edge splitters', async () => {
    const r = await smallestLayout(balancerNetwork(4, 4), cadicalSolver, options)
    expect(r.found).toMatchObject({ width: 4, length: 7, tu: false })
    const areas = r.steps.map((s) => s.width * s.length)
    expect(areas).toEqual(areas.toSorted((a, b) => a - b))
    // Edge splitters prove 4 × 7 too small; without them it solves.
    expect(r.steps.slice(-2)).toMatchObject([
      { width: 4, length: 7, edgeSplitters: true, status: 'unsatisfiable' },
      { width: 4, length: 7, edgeSplitters: false, status: 'satisfiable' }
    ])
  })

  it('skips sizes inside one proven too small', async () => {
    const r = await smallestLayout(balancerNetwork(4, 4), cadicalSolver, options)
    // A size is proven too small once its solve without edge splitters is unsatisfiable.
    const proven: { width: number; length: number }[] = []
    for (const s of r.steps) {
      const inside = proven.some((u) => s.width <= u.width && s.length <= u.length)
      expect(inside, `${s.width} × ${s.length}`).toBe(false)
      if (!s.edgeSplitters && s.status === 'unsatisfiable') proven.push(s)
    }
    expect(proven.length).toBeGreaterThan(0)
  })

  it('reads a TU layout as TU', async () => {
    const r = await smallestLayout(tuBalancerNetwork(4, 2), cadicalSolver, options)
    expect(r.found?.tu).toBe(true)
    expect(r.found?.report.balanced).toBe(true)
  })

  it('goes on past solves that run out of budget, and reports them', async () => {
    let calls = 0
    const slow: SatSolver = {
      solve: async (cnf, budgetMs) => {
        calls++
        // Only the first solve times out.
        return calls === 1 ? { status: 'unknown' } : cadicalSolver.solve(cnf, budgetMs)
      }
    }
    const r = await smallestLayout(balancerNetwork(2, 2), slow, options)
    expect(r.steps[0]).toMatchObject({ width: 2, length: 1, status: 'unknown' })
    expect(r.found).toMatchObject({ width: 2, length: 2 })
    expect(r.timedOut).toBe(true)
  })

  it('finds nothing when every solve runs out of budget', async () => {
    const never: SatSolver = { solve: async () => ({ status: 'unknown' }) }
    const r = await smallestLayout(balancerNetwork(2, 2), never, {
      ...options,
      extraWidth: 0,
      maxLength: 3
    })
    expect(r.found).toBeUndefined()
    // One solve per size: no retry without edge splitters after a timeout.
    expect(r.steps).toHaveLength(3)
    expect(r.gaveUp).toBe(false)
  })

  it('gives up after so many solves in a row run out of budget', async () => {
    const never: SatSolver = { solve: async () => ({ status: 'unknown' }) }
    const r = await smallestLayout(balancerNetwork(2, 2), never, { ...options, giveUpAfter: 4 })
    expect(r.found).toBeUndefined()
    expect(r.steps).toHaveLength(4)
    expect(r.gaveUp).toBe(true)
  })

  it('counts only timeouts in a row towards giving up', async () => {
    // 2 × 1 is proven too small between the timeouts, so the count starts again.
    let calls = 0
    const solver: SatSolver = {
      solve: async (cnf, budgetMs) => {
        calls++
        return calls === 1 || calls === 4
          ? { status: 'unknown' }
          : cadicalSolver.solve(cnf, budgetMs)
      }
    }
    const r = await smallestLayout(tuBalancerNetwork(2, 2), solver, {
      ...options,
      edgeSplitters: [false],
      giveUpAfter: 2
    })
    expect(r.gaveUp).toBe(false)
    expect(r.found).toBeDefined()
  })

  it('counts each solve, not each size, towards giving up', async () => {
    // Each size: unsatisfiable with edge splitters, then out of budget without them.
    let calls = 0
    const solver: SatSolver = {
      solve: async () => ({ status: ++calls % 2 === 1 ? 'unsatisfiable' : 'unknown' })
    }
    const r = await smallestLayout(balancerNetwork(2, 2), solver, {
      ...options,
      extraWidth: 0,
      maxLength: 3,
      giveUpAfter: 2
    })
    expect(r.steps).toHaveLength(6)
    expect(r.gaveUp).toBe(false)
    expect(r.timedOut).toBe(true)
  })
})
