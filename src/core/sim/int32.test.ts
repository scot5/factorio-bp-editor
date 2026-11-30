import { describe, expect, it } from 'vitest'
import { arithmetic, compare, comparatorOf, isArithmeticOp, type ArithmeticOp } from './int32'

const MAX = 2147483647
const MIN = -2147483648

describe('32-bit arithmetic', () => {
  // Every row checked in game (2.1.25, 2026-11-30), docs/spec/09-circuit-debugger.md § Combinators.
  it.each<[number, ArithmeticOp, number, number]>([
    [2, '^', -1, 0],
    [0, '^', -1, 0],
    [1, '<<', 32, 1],
    [1, '<<', 33, 2],
    [1, '<<', -1, MIN],
    [-8, '>>', 1, -4],
    [-7, '%', 3, -1],
    [7, '%', -3, 1],
    [-7, '/', 2, -3],
    [5, '/', 0, 0],
    [5, '%', 0, 0],
    [MAX, '+', 1, MIN],
    [MIN, '/', -1, 0],
    [MIN, '%', -1, 0]
  ])('%i %s %i = %i (in game)', (a, op, b, expected) => {
    expect(arithmetic(op, a, b)).toBe(expected)
  })

  it.each<[number, ArithmeticOp, number, number]>([
    [6, '*', 7, 42],
    [MAX, '*', 2, -2],
    [65536, '*', 65536, 0],
    [MIN, '-', 1, MAX],
    [3, '^', 4, 81],
    [2, '^', 31, MIN],
    [2, '^', 32, 0],
    [-2, '^', 3, -8],
    [5, '^', 0, 1],
    [12, 'AND', 10, 8],
    [12, 'OR', 10, 14],
    [12, 'XOR', 10, 6],
    [-1, '>>', 31, -1],
    [7, '/', -2, -3]
  ])('%i %s %i = %i', (a, op, b, expected) => {
    expect(arithmetic(op, a, b)).toBe(expected)
  })

  it('knows the 11 operations', () => {
    for (const op of ['*', '/', '+', '-', '%', '^', '<<', '>>', 'AND', 'OR', 'XOR'])
      expect(isArithmeticOp(op)).toBe(true)
    expect(isArithmeticOp('**')).toBe(false)
    expect(isArithmeticOp('toString')).toBe(false)
  })
})

describe('comparators', () => {
  it('reads both spellings', () => {
    expect(comparatorOf('>=')).toBe('≥')
    expect(comparatorOf('<=')).toBe('≤')
    expect(comparatorOf('!=')).toBe('≠')
    expect(comparatorOf('≠')).toBe('≠')
    expect(comparatorOf('~')).toBeUndefined()
    expect(comparatorOf(3)).toBeUndefined()
  })

  it('compares', () => {
    expect(compare('<', 1, 2)).toBe(true)
    expect(compare('>', 1, 2)).toBe(false)
    expect(compare('=', 2, 2)).toBe(true)
    expect(compare('≥', 2, 2)).toBe(true)
    expect(compare('≤', 3, 2)).toBe(false)
    expect(compare('≠', 3, 2)).toBe(true)
  })
})
