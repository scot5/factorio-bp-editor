import type { BalancerReport } from '../../analysis'
import type { Cnf } from './cnf'
import { encodeLayout, type LayoutSize } from './encode'
import { checkGrid, type SplitterNetwork } from './network'

/**
 * Lays out a splitter network with a SAT solver (docs/spec/06-analysis.md
 * § 9 Balancer generation). The solver is a port: core stays pure TS, and the
 * WASM build runs where the caller puts it (a Web Worker in the app).
 */

export type SatResult =
  { status: 'satisfiable'; model: readonly boolean[] } | { status: 'unsatisfiable' | 'unknown' }

export interface SatSolver {
  /** `unknown` when the budget ran out or the solve was cancelled. */
  solve(cnf: Cnf, budgetMs: number): Promise<SatResult>
}

export interface LayoutResult {
  status: SatResult['status']
  /** The layout in the template format (grid.ts), when one was found. */
  rows?: string[]
  /** check_balancer's verdict on `rows`. */
  report?: BalancerReport
  vars: number
  clauses: number
  encodeMs: number
  solveMs: number
}

export async function layoutNetwork(
  network: SplitterNetwork,
  size: LayoutSize,
  solver: SatSolver,
  budgetMs: number,
  now: () => number = Date.now
): Promise<LayoutResult> {
  const t0 = now()
  const { cnf, decode } = encodeLayout(network, size)
  const t1 = now()
  const result = await solver.solve(cnf, budgetMs)
  const t2 = now()
  const base = {
    status: result.status,
    vars: cnf.numVars,
    clauses: cnf.clauses.length,
    encodeMs: t1 - t0,
    solveMs: t2 - t1
  }
  if (result.status !== 'satisfiable') return base
  const rows = decode(result.model)
  return { ...base, rows, report: checkGrid(rows) }
}
