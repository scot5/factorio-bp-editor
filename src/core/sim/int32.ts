/**
 * 32-bit signed integer arithmetic as the game does it
 * (docs/spec/09-circuit-debugger.md § Circuit semantics). Results wrap.
 * Edge cases confirmed in game (2.1.25, 2026-11-30).
 */

const INT_MIN = -2147483648

/**
 * Wraps a number to a signed 32-bit integer, truncating any fraction: the
 * ECMAScript ToInt32. Unlike `Math.trunc` it wraps on overflow, which is the
 * point here.
 */
export const toInt32 = (x: number): number => x | 0 // NOSONAR: 32-bit wrap is intended; Math.trunc does not wrap

export const add = (a: number, b: number): number => toInt32(a + b)
export const sub = (a: number, b: number): number => toInt32(a - b)
export const mul = (a: number, b: number): number => Math.imul(a, b)

/** Truncates toward zero; `x / 0 = 0`, and `-2147483648 / -1 = 0` (not the wrapped value). */
export function div(a: number, b: number): number {
  if (b === 0) return 0
  if (a === INT_MIN && b === -1) return 0
  return toInt32(a / b)
}

/** Takes the dividend's sign; `x % 0 = 0`. */
export function mod(a: number, b: number): number {
  if (b === 0) return 0
  return toInt32(a % b)
}

/** `a ^ b` by squaring, wrapping; a negative exponent gives 0. */
export function pow(a: number, b: number): number {
  if (b < 0) return 0
  let result = 1
  let base = toInt32(a)
  let exp = b
  while (exp > 0) {
    if (exp & 1) result = Math.imul(result, base)
    base = Math.imul(base, base)
    exp >>>= 1
  }
  return result
}

/** The shift count is masked to 5 bits (JS shifts do the same); `>>` keeps the sign. */
export const shl = (a: number, b: number): number => a << b
export const shr = (a: number, b: number): number => a >> b

export type ArithmeticOp = '*' | '/' | '+' | '-' | '%' | '^' | '<<' | '>>' | 'AND' | 'OR' | 'XOR'

const OPS: Readonly<Record<ArithmeticOp, (a: number, b: number) => number>> = {
  '*': mul,
  '/': div,
  '+': add,
  '-': sub,
  '%': mod,
  '^': pow,
  '<<': shl,
  '>>': shr,
  AND: (a, b) => a & b,
  OR: (a, b) => a | b,
  XOR: (a, b) => a ^ b
}

export const isArithmeticOp = (v: unknown): v is ArithmeticOp =>
  typeof v === 'string' && Object.hasOwn(OPS, v)

export function arithmetic(op: ArithmeticOp, a: number, b: number): number {
  return OPS[op](a, b)
}

export type Comparator = '<' | '>' | '=' | '≥' | '≤' | '≠'

const COMPARATOR_ALIASES: Readonly<Record<string, Comparator>> = {
  '<': '<',
  '>': '>',
  '=': '=',
  '≥': '≥',
  '>=': '≥',
  '≤': '≤',
  '<=': '≤',
  '≠': '≠',
  '!=': '≠'
}

/** A `ComparatorString` in either spelling, or undefined when unknown. */
export const comparatorOf = (v: unknown): Comparator | undefined =>
  typeof v === 'string' ? COMPARATOR_ALIASES[v] : undefined

export function compare(cmp: Comparator, a: number, b: number): boolean {
  switch (cmp) {
    case '<':
      return a < b
    case '>':
      return a > b
    case '=':
      return a === b
    case '≥':
      return a >= b
    case '≤':
      return a <= b
    case '≠':
      return a !== b
  }
}
