import { Cadical } from 'cadical-wasm'
import type { Cnf } from '@core/balancers/sat/cnf'
import type { SatResult, SatSolver } from '@core/balancers/sat/layout'

/**
 * The SatSolver port on cadical-wasm, for the SAT layout tests and the
 * benchmark (docs/spec/06-analysis.md § 9). The app's adapter will run the
 * same calls in a Web Worker (#200).
 */
export const cadicalSolver: SatSolver = {
  async solve(cnf: Cnf, budgetMs: number): Promise<SatResult> {
    if (cnf.clauses.some((c) => c.length === 0)) return { status: 'unsatisfiable' }
    const solver = await Cadical.create({ quiet: true })
    try {
      solver.ensureVars(cnf.numVars)
      solver.addClauses(cnf.clauses)
      for (const lit of cnf.prefer) solver.phase(lit)
      const deadline = Date.now() + budgetMs
      solver.setTerminate(() => Date.now() > deadline)
      const status = solver.solve()
      if (status !== 'satisfiable') return { status }
      return { status, model: solver.model() }
    } finally {
      solver.dispose()
    }
  }
}
