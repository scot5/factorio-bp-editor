import { describe, expect, it } from 'vitest'
import { CnfBuilder, FALSE, TRUE, type Cnf } from './cnf'

/** Whether some assignment of the auxiliary variables satisfies the CNF, given the first `fixed` values. */
function satisfiable(cnf: Cnf, fixed: readonly boolean[]): boolean {
  const free = cnf.numVars - fixed.length
  for (let bits = 0; bits < 1 << free; bits++) {
    const value = (v: number): boolean =>
      v <= fixed.length ? fixed[v - 1]! : ((bits >> (v - fixed.length - 1)) & 1) === 1
    const ok = cnf.clauses.every((c) => c.some((l) => (l > 0 ? value(l) : !value(-l))))
    if (ok) return true
  }
  return false
}

/**
 * Unit propagation from the first `fixed` values: true when it assigns every
 * variable without a conflict and satisfies every clause, false on a conflict.
 */
function propagates(cnf: Cnf, fixed: readonly boolean[]): boolean {
  const value = new Map<number, boolean>(fixed.map((v, i) => [i + 1, v]))
  const holds = (l: number): boolean | undefined => {
    const v = value.get(Math.abs(l))
    return v === undefined ? undefined : v === l > 0
  }
  for (let changed = true; changed;) {
    changed = false
    for (const clause of cnf.clauses) {
      const open = clause.filter((l) => holds(l) === undefined)
      if (clause.some((l) => holds(l) === true)) continue
      if (open.length === 0) return false
      if (open.length === 1) {
        value.set(Math.abs(open[0]!), open[0]! > 0)
        changed = true
      }
    }
  }
  expect(value.size).toBe(cnf.numVars)
  return true
}

const countTrue = (xs: readonly boolean[]): number => xs.filter(Boolean).length

function assignments(n: number): boolean[][] {
  return Array.from({ length: 1 << n }, (_, bits) =>
    Array.from({ length: n }, (_, i) => ((bits >> i) & 1) === 1)
  )
}

describe('CnfBuilder', () => {
  for (const n of [1, 2, 3, 6, 7, 9]) {
    it(`atMostOne and exactlyOne over ${n} literals (${n > 6 ? 'sequential' : 'pairwise'})`, () => {
      for (const exact of [false, true]) {
        const b = new CnfBuilder()
        const lits = Array.from({ length: n }, () => b.newVar())
        if (exact) b.exactlyOne(lits)
        else b.atMostOne(lits)
        const cnf = b.build()
        for (const a of assignments(n)) {
          const want = exact ? countTrue(a) === 1 : countTrue(a) <= 1
          expect(satisfiable(cnf, a)).toBe(want)
        }
      }
    })
  }

  for (const n of [1, 3, 5, 7]) {
    it(`exactly k of ${n} literals, for every k`, () => {
      for (let k = -1; k <= n + 1; k++) {
        const b = new CnfBuilder()
        const lits = Array.from({ length: n }, () => b.newVar())
        b.exactly(lits, k)
        const cnf = b.build()
        for (const a of assignments(n)) expect(propagates(cnf, a)).toBe(countTrue(a) === k)
      }
    })
  }

  it('exactly skips FALSE literals', () => {
    const b = new CnfBuilder()
    const x = b.newVar()
    b.exactly([x, FALSE], 1)
    expect(b.build().clauses).toEqual([[x]])
  })

  it('orEquals ties a variable to a disjunction', () => {
    const b = new CnfBuilder()
    const [v, x, y] = [b.newVar(), b.newVar(), b.newVar()]
    b.orEquals(v, [x, y])
    for (const a of assignments(3)) {
      expect(satisfiable(b.build(), a)).toBe(a[0] === (a[1] || a[2]))
    }
  })

  it('drops clauses with TRUE and FALSE literals from clauses', () => {
    const b = new CnfBuilder()
    const x = b.newVar()
    b.add(x, TRUE)
    b.add(x, FALSE)
    b.implies(-FALSE, x)
    b.atMostOne([x, FALSE])
    expect(b.build().clauses).toEqual([[x], [x]])
  })

  it('collects preferred literals', () => {
    const b = new CnfBuilder()
    b.prefer.push(-b.newVar())
    expect(b.build().prefer).toEqual([-1])
  })
})
