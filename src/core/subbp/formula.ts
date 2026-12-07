/**
 * Dependent parameter formulas (docs/spec/10-variants.md § Background,
 * 11-sub-blueprints.md § Parameters): `8*p0_s`, `p0_i1+p1_s`, `4*ts`.
 *
 * A small parser for `+ - * / ( )`, numbers and variable names. Anything else
 * does not parse, and the caller keeps the literal with a warning.
 */

export type Formula =
  | { kind: 'number'; value: number }
  | { kind: 'variable'; name: string }
  | { kind: 'negate'; operand: Formula }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/'; left: Formula; right: Formula }

const MAX_LENGTH = 1_000
const MAX_DEPTH = 64
const TOKEN = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_]\w*)|([-+*/()]))/y

type Token = { number: number } | { name: string } | { op: string }

function tokenize(source: string): Token[] | null {
  const text = source.trim()
  const tokens: Token[] = []
  TOKEN.lastIndex = 0
  while (TOKEN.lastIndex < text.length) {
    const m = TOKEN.exec(text)
    if (!m) return null
    if (m[1] !== undefined) tokens.push({ number: Number(m[1]) })
    else if (m[2] !== undefined) tokens.push({ name: m[2] })
    else tokens.push({ op: m[3]! })
  }
  return tokens
}

class Parser {
  private at = 0
  constructor(private readonly tokens: Token[]) {}

  parse(): Formula | null {
    const formula = this.sum(0)
    return formula && this.at === this.tokens.length ? formula : null
  }

  private op(): string | undefined {
    const t = this.tokens[this.at]
    return t && 'op' in t ? t.op : undefined
  }

  private sum(depth: number): Formula | null {
    let left = this.product(depth)
    while (left && (this.op() === '+' || this.op() === '-')) {
      const op = this.op() as '+' | '-'
      this.at++
      const right = this.product(depth)
      left = right ? { kind: 'binary', op, left, right } : null
    }
    return left
  }

  private product(depth: number): Formula | null {
    let left = this.unary(depth)
    while (left && (this.op() === '*' || this.op() === '/')) {
      const op = this.op() as '*' | '/'
      this.at++
      const right = this.unary(depth)
      left = right ? { kind: 'binary', op, left, right } : null
    }
    return left
  }

  private unary(depth: number): Formula | null {
    if (depth > MAX_DEPTH) return null
    const op = this.op()
    if (op === '-' || op === '+') {
      this.at++
      const operand = this.unary(depth + 1)
      if (!operand) return null
      return op === '-' ? { kind: 'negate', operand } : operand
    }
    return this.primary(depth)
  }

  private primary(depth: number): Formula | null {
    const t = this.tokens[this.at]
    if (!t) return null
    this.at++
    if ('number' in t) return { kind: 'number', value: t.number }
    if ('name' in t) return { kind: 'variable', name: t.name }
    if (t.op !== '(') return null
    const inner = this.sum(depth + 1)
    if (!inner || this.op() !== ')') return null
    this.at++
    return inner
  }
}

/** The formula, or null when it is not one this parser reads. */
export function parseFormula(text: string): Formula | null {
  if (text.length > MAX_LENGTH) return null
  const tokens = tokenize(text)
  return tokens?.length ? new Parser(tokens).parse() : null
}

/** The variable names a formula reads, in order of first use. */
export function variablesOf(formula: Formula): string[] {
  const out = new Set<string>()
  const visit = (f: Formula): void => {
    if (f.kind === 'variable') out.add(f.name)
    else if (f.kind === 'negate') visit(f.operand)
    else if (f.kind === 'binary') {
      visit(f.left)
      visit(f.right)
    }
  }
  visit(formula)
  return [...out]
}

/** The formula's value; NaN when a variable is missing or it divides by zero. */
export function evaluateFormula(formula: Formula, values: ReadonlyMap<string, number>): number {
  switch (formula.kind) {
    case 'number':
      return formula.value
    case 'variable':
      return values.get(formula.name) ?? Number.NaN
    case 'negate':
      return -evaluateFormula(formula.operand, values)
    case 'binary': {
      const a = evaluateFormula(formula.left, values)
      const b = evaluateFormula(formula.right, values)
      if (formula.op === '+') return a + b
      if (formula.op === '-') return a - b
      if (formula.op === '*') return a * b
      return b === 0 ? Number.NaN : a / b
    }
  }
}
