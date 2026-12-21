/**
 * A small CNF builder for the balancer layout encoding
 * (docs/spec/06-analysis.md § 9 Balancer generation). Variables are positive
 * integers from 1; a literal is a variable or its negation, as in DIMACS.
 */

export interface Cnf {
  numVars: number
  clauses: number[][]
  /** Literals the solver should try first (decision phases); hints only. */
  prefer: number[]
}

/** Above this many literals, at-most-one uses the sequential (ladder) encoding. */
const PAIRWISE_LIMIT = 6

export class CnfBuilder {
  private next = 1
  readonly clauses: number[][] = []
  readonly prefer: number[] = []

  newVar(): number {
    return this.next++
  }

  get numVars(): number {
    return this.next - 1
  }

  /** Adds a clause; a clause holding the constant `true` (TRUE) is dropped, FALSE literals are removed. */
  add(...lits: number[]): void {
    if (lits.includes(TRUE)) return
    this.clauses.push(lits.filter((l) => l !== FALSE))
  }

  /** a → (b1 ∨ b2 ∨ …) */
  implies(a: number, ...bs: number[]): void {
    this.add(-a, ...bs)
  }

  atMostOne(lits: readonly number[]): void {
    const live = lits.filter((l) => l !== FALSE)
    if (live.length <= PAIRWISE_LIMIT) {
      for (let i = 0; i < live.length; i++) {
        for (let j = i + 1; j < live.length; j++) this.add(-live[i]!, -live[j]!)
      }
      return
    }
    // Sequential counter: s_i is true once some literal up to i is true.
    let prev = live[0]!
    for (let i = 1; i < live.length; i++) {
      const lit = live[i]!
      this.add(-prev, -lit)
      if (i === live.length - 1) break
      const s = this.newVar()
      this.add(-prev, s)
      this.add(-lit, s)
      prev = s
    }
  }

  exactlyOne(lits: readonly number[]): void {
    this.add(...lits)
    this.atMostOne(lits)
  }

  /** v ↔ (l1 ∨ l2 ∨ …) */
  orEquals(v: number, lits: readonly number[]): void {
    this.add(-v, ...lits)
    for (const l of lits) this.add(-l, v)
  }

  build(): Cnf {
    return { numVars: this.numVars, clauses: this.clauses, prefer: this.prefer }
  }
}

/**
 * Constants usable as literals in `add`: TRUE satisfies its clause, FALSE is
 * dropped from it. They stand for tiles outside the grid and fixed edges.
 * Never pass them to the solver directly.
 */
export const TRUE = Number.MAX_SAFE_INTEGER
export const FALSE = -Number.MAX_SAFE_INTEGER
