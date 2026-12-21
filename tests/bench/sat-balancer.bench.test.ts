import { Cadical, createModule } from 'cadical-wasm'
import { expect, it } from 'vitest'
import type { Cnf } from '@core/balancers/sat/cnf'
import { layoutNetwork, type SatResult, type SatSolver } from '@core/balancers/sat/layout'
import { butterflyNetwork, networkOfGrid, type SplitterNetwork } from '@core/balancers/sat/network'
import { BALANCER_TEMPLATES } from '@core/balancers'

/**
 * The SAT layout measurements (#199, #210, docs/spec/06-analysis.md § 9):
 * for each network, every length from `from` up to the first layout and one
 * longer, at a fixed width. A timeout ends the case, unless the case goes on
 * to a given length. Prints solve times, CNF
 * size and the WASM heap.
 * Run with `pnpm bench`; not part of `pnpm test` or CI.
 */

const BUDGET_MS = 120_000
/** underground-belt's max_distance: ends at most 5 tiles apart, centre to centre. */
const MAX_DISTANCE = 5

const template = (id: string): SplitterNetwork =>
  networkOfGrid(BALANCER_TEMPLATES.find((t) => t.id === id)!.grid)

const CASES: {
  name: string
  network: SplitterNetwork
  width: number
  from: number
  edgeSplitters?: boolean
  /** Keep going after a timeout up to this length. */
  to?: number
  /** The case must find a layout. */
  mustFind?: boolean
}[] = [
  { name: '2 → 2', network: template('2-2'), width: 2, from: 1 },
  { name: '4 → 4 (butterfly)', network: butterflyNetwork(4), width: 4, from: 4 },
  { name: '4 → 4 TU', network: template('4-4-tu'), width: 4, from: 5 },
  {
    name: '8 → 8 (butterfly)',
    network: butterflyNetwork(8),
    width: 8,
    from: 8,
    to: 14,
    mustFind: true
  },
  {
    name: '8 → 8 (butterfly, edge splitters)',
    network: butterflyNetwork(8),
    width: 8,
    from: 8,
    to: 14,
    mustFind: true,
    edgeSplitters: true
  }
]

/** A fresh WASM module per solve, so its heap size is this solve's peak. */
function measuringSolver(): SatSolver & { heapBytes: number } {
  const s = {
    heapBytes: 0,
    async solve(cnf: Cnf, budgetMs: number): Promise<SatResult> {
      const mod = await createModule()
      const solver = new Cadical(mod, { quiet: true })
      try {
        solver.ensureVars(cnf.numVars)
        solver.addClauses(cnf.clauses)
        for (const lit of cnf.prefer) solver.phase(lit)
        const deadline = Date.now() + budgetMs
        solver.setTerminate(() => Date.now() > deadline)
        const status = solver.solve()
        s.heapBytes = mod.HEAP32.buffer.byteLength
        return status === 'satisfiable' ? { status, model: solver.model() } : { status }
      } finally {
        solver.dispose()
      }
    }
  }
  return s
}

it('SAT balancer layout timings', async () => {
  const lines = ['| network | grid | result | solve ms | vars | clauses | heap MB | check |']
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
  const layouts: string[] = []
  /**
   * Layouts check_balancer does not confirm (the encoding would be wrong), and
   * cases that must find a layout but did not.
   */
  const wrong: string[] = []
  for (const c of CASES) {
    let found = 0
    for (let length = c.from; found < 2 && length <= c.from + 20; length++) {
      const solver = measuringSolver()
      const r = await layoutNetwork(
        c.network,
        { width: c.width, length, maxDistance: MAX_DISTANCE, edgeSplitters: c.edgeSplitters },
        solver,
        BUDGET_MS
      )
      const rep = r.report
      const check = rep
        ? `${rep.inputs.length}→${rep.outputs.length} balanced ${rep.balanced} TU ${rep.throughput_unlimited?.ok}`
        : ''
      const heap = (solver.heapBytes / 2 ** 20).toFixed(0)
      lines.push(
        `| ${c.name} | ${c.width} × ${length} | ${r.status} | ${r.solveMs} | ${r.vars} | ${r.clauses} | ${heap} | ${check} |`
      )
      console.log(lines.at(-1))
      if (r.rows) {
        found++
        const ok =
          rep?.balanced &&
          rep.inputs.length === c.network.inputs &&
          rep.outputs.length === c.network.outputs
        if (!ok) wrong.push(`${c.name}, ${c.width} × ${length}`)
        layouts.push(`${c.name}, ${c.width} × ${length}:\n${r.rows.join('\n')}`)
      }
      if (r.status === 'unknown' && length >= (c.to ?? 0)) break
    }
    if (c.mustFind && found === 0) wrong.push(`${c.name}: no layout`)
  }
  console.log(['', ...lines, '', ...layouts].join('\n'))
  expect(wrong).toEqual([])
}, 1_800_000)
