import { checkBalancer, type BalancerReport } from '../../analysis'
import { layoutNetwork, type SatResult, type SatSolver } from './layout'
import { gridGraph, type SplitterNetwork } from './network'

/**
 * The smallest layout of a network (docs/spec/06-analysis.md § 9 Balancer
 * generation, Templates): grid sizes from the widest side up to `extraWidth`
 * wider, in order of area, then width; the first that solves is the
 * smallest. A size is tried with edge splitters first, and without them when
 * that is proven too small, since edge splitters can miss a layout. A solve
 * that runs out of budget counts as not solved, and the search goes on,
 * unless `giveUpAfter` solves in a row have run out of budget. A size within
 * one proven too small (no wider, no longer) is skipped.
 */

export interface SearchOptions {
  /** The underground reach (the tier's max_distance). */
  maxDistance: number
  /** Time per solve. */
  budgetMs: number
  /** Widths to try beyond the narrowest. Default 2. */
  extraWidth?: number
  /** Longest length to try. Default 30. */
  maxLength?: number
  /** Stop after this many solves in a row run out of budget. Default: never. */
  giveUpAfter?: number
  /** Edge-splitter settings to try at each size, in order (encode.ts). Default: with, then without. */
  edgeSplitters?: readonly boolean[]
  /** Time budget for the throughput check of the layout found. Default 60 s. */
  checkBudgetMs?: number
  /** Called after each solve. */
  onStep?: (step: SearchStep) => void
}

export interface SearchStep {
  width: number
  length: number
  edgeSplitters: boolean
  status: SatResult['status']
  solveMs: number
}

export interface FoundLayout {
  rows: string[]
  width: number
  length: number
  /** check_balancer's verdict, with the throughput check run to the end if it can be. */
  report: BalancerReport
  /** Whether check_balancer read it as throughput-unlimited, every combination checked. */
  tu: boolean
}

export interface SearchResult {
  found?: FoundLayout
  steps: SearchStep[]
  /** Some solve ran out of budget, so a smaller layout may exist. */
  timedOut: boolean
  /** The search stopped after `giveUpAfter` solves in a row ran out of budget. */
  gaveUp: boolean
}

export async function smallestLayout(
  network: SplitterNetwork,
  solver: SatSolver,
  options: SearchOptions
): Promise<SearchResult> {
  const narrowest = Math.max(network.inputs, network.outputs, 2)
  const {
    extraWidth = 2,
    maxLength = 30,
    edgeSplitters = [true, false],
    giveUpAfter = Infinity
  } = options
  const sizes = candidateSizes(narrowest, extraWidth, maxLength)
  const steps: SearchStep[] = []
  const tooSmall: { width: number; length: number }[] = []
  let timedOut = false
  let inRow = 0
  for (const { width, length } of sizes) {
    if (tooSmall.some((u) => width <= u.width && length <= u.length)) continue
    const solved = steps.length
    const r = await trySize(network, solver, options, edgeSplitters, width, length, steps)
    inRow = timeoutsInRow(inRow, steps.slice(solved))
    if (r === 'unsat') {
      tooSmall.push({ width, length })
      continue
    }
    if (r !== 'unknown') return { found: r, steps, timedOut, gaveUp: false }
    timedOut = true
    if (inRow >= giveUpAfter) return { steps, timedOut, gaveUp: true }
  }
  return { steps, timedOut, gaveUp: false }
}

/** The count of solves in a row that ran out of budget, after these solves. */
function timeoutsInRow(inRow: number, solves: readonly SearchStep[]): number {
  return solves.reduce((n, s) => (s.status === 'unknown' ? n + 1 : 0), inRow)
}

/** Every width × length to try, smallest area first, then narrowest. */
function candidateSizes(
  narrowest: number,
  extraWidth: number,
  maxLength: number
): { width: number; length: number }[] {
  const sizes: { width: number; length: number }[] = []
  for (let width = narrowest; width <= narrowest + extraWidth; width++) {
    for (let length = 1; length <= maxLength; length++) sizes.push({ width, length })
  }
  return sizes.sort((a, b) => a.width * a.length - b.width * b.length || a.width - b.width)
}

/**
 * Solves one size with each edge-splitter setting in turn: the verified layout,
 * `'unsat'` when no setting has one, or `'unknown'` when a solve ran out of budget.
 */
async function trySize(
  network: SplitterNetwork,
  solver: SatSolver,
  options: SearchOptions,
  edgeSplitters: readonly boolean[],
  width: number,
  length: number,
  steps: SearchStep[]
): Promise<FoundLayout | 'unsat' | 'unknown'> {
  for (const edge of edgeSplitters) {
    const size = { width, length, maxDistance: options.maxDistance, edgeSplitters: edge }
    const r = await layoutNetwork(network, size, solver, options.budgetMs)
    const step = { width, length, edgeSplitters: edge, status: r.status, solveMs: r.solveMs }
    steps.push(step)
    options.onStep?.(step)
    if (r.rows) return verified(network, r.rows, width, length, options.checkBudgetMs ?? 60_000)
    if (r.status === 'unknown') return 'unknown'
  }
  return 'unsat'
}

/** check_balancer on a layout; one the encoding promised but that fails it is a bug. */
function verified(
  network: SplitterNetwork,
  rows: string[],
  width: number,
  length: number,
  budgetMs: number
): FoundLayout {
  const report = checkBalancer(gridGraph(rows), { budgetMs })
  const ok =
    report.inputs.length === network.inputs &&
    report.outputs.length === network.outputs &&
    report.lost.every((l) => l === 0) &&
    report.balanced
  if (!ok) throw new Error(`Layout fails check_balancer:\n${rows.join('\n')}`)
  const tu = report.throughput_unlimited
  return { rows, width, length, report, tu: tu?.ok === true && tu.checked === 'all' }
}
