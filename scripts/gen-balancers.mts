/**
 * Generates src/core/generated/balancer-templates.ts: the balancer templates
 * `find_balancer` picks from, laid out by the SAT encoder
 * (docs/spec/06-analysis.md § 9 Balancer generation, Templates; #203).
 *
 * For every n → m with 1 ≤ n, m ≤ 8 (not 1 → 1) it lays out the small
 * balancer network at the smallest area it finds. When check_balancer reads
 * that layout as TU, it is the size's only template; otherwise the TU network
 * is laid out too. It prints, per template, the size found, the solve times
 * and the smallest design of that size in the community book
 * (tests/corpus/balancer_book.txt, a benchmark only: nothing is copied from it),
 * and the sizes it could not lay out. A size and kind it could not lay out
 * keeps its previous template.
 *
 * Usage (Node 24):
 *   pnpm gen:balancers                    # every size
 *   pnpm gen:balancers --only 8-8,6-6     # these sizes; the others keep their templates
 *   pnpm gen:balancers --budget 300 --jobs 8
 *
 *   --budget <s>   time per solve (default 120)
 *   --give-up <n>  stop a search after n solves in a row run out of budget (default 15)
 *   --jobs <n>     sizes solved at once, one process each (default: half the cores, at most 16)
 *
 * Solve times are measured with the other jobs running, so they vary with --jobs.
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as prettier from 'prettier'
import { balancerNetwork, tuBalancerNetwork } from '../src/core/balancers/sat/families.ts'
import { smallestLayout, type SearchResult } from '../src/core/balancers/sat/search.ts'
import type { BalancerTemplate } from '../src/core/balancers/templates.ts'
import { decode, isJsonObject, type JsonObject } from '../src/core/codec/index.ts'
import { cadicalSolver } from '../tests/unit/cadical-solver.ts'

const MAX_SIDE = 8
/** underground-belt's max_distance: the templates fit every tier. */
const MAX_DISTANCE = 5

const root = join(import.meta.dirname, '..')
const target = join(root, 'src', 'core', 'generated', 'balancer-templates.ts')
const args = process.argv.slice(2)
const argValue = (flag: string): string | undefined => {
  const i = args.indexOf(flag)
  return i >= 0 ? args[i + 1] : undefined
}
/** A flag's positive number (a whole one when `whole`), or `fallback` when absent. */
const positiveArg = (flag: string, fallback: number, whole: boolean): number => {
  const raw = argValue(flag)
  if (raw === undefined) return fallback
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0 || (whole && !Number.isInteger(value))) {
    throw new Error(`${flag} needs a positive ${whole ? 'whole ' : ''}number, not '${raw}'`)
  }
  return value
}
const budgetMs = positiveArg('--budget', 120, false) * 1000
const giveUpAfter = positiveArg('--give-up', 15, true)
const jobs = positiveArg(
  '--jobs',
  Math.max(1, Math.min(16, Math.floor(availableParallelism() / 2))),
  true
)

interface Layout {
  rows: string[]
  width: number
  length: number
  tu: boolean
  /** The solve that found it. */
  foundMs: number
  /** Every solve of the search. */
  searchMs: number
  timedOut: boolean
}

interface SizeResult {
  n: number
  m: number
  plain?: Layout
  tu?: Layout
  /** What could not be laid out, and why. */
  missing: string[]
}

const key = (n: number, m: number): string => `${n}-${m}`

// ---------------------------------------------------------------- one size

async function search(n: number, m: number, kind: 'plain' | 'tu'): Promise<Layout | undefined> {
  const network = kind === 'plain' ? balancerNetwork(n, m) : tuBalancerNetwork(n, m)
  const result: SearchResult = await smallestLayout(network, cadicalSolver, {
    maxDistance: MAX_DISTANCE,
    budgetMs,
    giveUpAfter,
    onStep: (s) =>
      process.stderr.write(
        `${key(n, m)} ${kind}: ${s.width} × ${s.length}${s.edgeSplitters ? ' edge' : ''} ${s.status} ${seconds(s.solveMs)} s\n`
      )
  })
  const { found } = result
  if (!found) return undefined
  const last = result.steps.findLast((s) => s.status === 'satisfiable')!
  return {
    rows: found.rows,
    width: found.width,
    length: found.length,
    tu: found.tu,
    foundMs: last.solveMs,
    searchMs: result.steps.reduce((sum, s) => sum + s.solveMs, 0),
    timedOut: result.timedOut
  }
}

async function solveSize(n: number, m: number): Promise<SizeResult> {
  const result: SizeResult = { n, m, missing: [] }
  const plain = await search(n, m, 'plain')
  if (plain) result.plain = plain
  else result.missing.push('no layout found')
  if (plain?.tu) return result
  const tu = await search(n, m, 'tu')
  if (!tu) result.missing.push('no TU layout found')
  else if (tu.tu) result.tu = tu
  else result.missing.push('the TU network’s layout does not read as TU')
  return result
}

// ---------------------------------------------------------------- all sizes

function allSizes(): [number, number][] {
  const only = argValue('--only')
  if (only) return only.split(',').map((s) => s.split('-').map(Number) as [number, number])
  const sizes: [number, number][] = []
  for (let n = 1; n <= MAX_SIDE; n++) {
    for (let m = 1; m <= MAX_SIDE; m++) if (n + m > 2) sizes.push([n, m])
  }
  // The slow ones first, so the pool is not left waiting for one at the end.
  return sizes.sort(([a, b], [c, d]) => Math.max(c, d) - Math.max(a, b) || c + d - (a + b) || a - c)
}

/** Solves each size in a child process running this script with --worker. */
function runWorker(n: number, m: number): Promise<SizeResult> {
  return new Promise((resolve, reject) => {
    const script = fileURLToPath(import.meta.url)
    const child = spawn(
      process.execPath,
      [
        ...process.execArgv,
        script,
        '--worker',
        key(n, m),
        '--budget',
        String(budgetMs / 1000),
        '--give-up',
        String(giveUpAfter)
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    )
    let out = ''
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve(JSON.parse(out) as SizeResult)
      else reject(new Error(`${key(n, m)} exited with ${code}`))
    })
  })
}

async function runAll(sizes: [number, number][]): Promise<SizeResult[]> {
  const results: SizeResult[] = []
  const queue = [...sizes]
  const work = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      results.push(await runWorker(...next))
    }
  }
  await Promise.all(Array.from({ length: jobs }, work))
  return results
}

// ---------------------------------------------------------------- the book

interface BookSize {
  width: number
  length: number
  label: string
}

/** The smallest plain and TU design of each n → m in the book, by area. */
function bookSizes(): Map<string, { any?: BookSize; tu?: BookSize }> {
  const text = readFileSync(join(root, 'tests', 'corpus', 'balancer_book.txt'), 'utf8').trim()
  const sizes = new Map<string, { any?: BookSize; tu?: BookSize }>()
  const keep = (k: string, kind: 'any' | 'tu', size: BookSize): void => {
    const entry = sizes.get(k) ?? {}
    const old = entry[kind]
    if (!old || size.width * size.length < old.width * old.length) entry[kind] = size
    sizes.set(k, entry)
  }
  const visit = (node: JsonObject): void => {
    const bp = node['blueprint']
    if (isJsonObject(bp)) {
      const label = typeof bp['label'] === 'string' ? bp['label'] : ''
      const [, n, m, rest] = /^(\d+)_(\d+)_(.*)$/.exec(label) ?? []
      if (!n || !m || /lane/.test(label)) return
      const size = { ...footprint(bp), label }
      keep(key(Number(n), Number(m)), 'any', size)
      if (/(^|_)tu(_|$)/.test(rest!)) keep(key(Number(n), Number(m)), 'tu', size)
    }
    const book = node['blueprint_book']
    const children =
      isJsonObject(book) && Array.isArray(book['blueprints']) ? book['blueprints'] : []
    for (const c of children) if (isJsonObject(c)) visit(c)
  }
  visit(decode(text) as unknown as JsonObject)
  return sizes
}

/** Tiles across (x) and along (y) the flow; the book's designs flow north. */
function footprint(bp: JsonObject): { width: number; length: number } {
  const entities = Array.isArray(bp['entities']) ? bp['entities'].filter(isJsonObject) : []
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const e of entities) {
    const p = e['position'] as { x: number; y: number }
    const splitter = typeof e['name'] === 'string' && e['name'].endsWith('splitter')
    const across = splitter && Number(e['direction'] ?? 0) % 8 === 0
    const along = splitter && !across
    const [hx, hy] = [across ? 1 : 0.5, along ? 1 : 0.5]
    x0 = Math.min(x0, p.x - hx)
    x1 = Math.max(x1, p.x + hx)
    y0 = Math.min(y0, p.y - hy)
    y1 = Math.max(y1, p.y + hy)
  }
  return { width: Math.round(x1 - x0), length: Math.round(y1 - y0) }
}

// ---------------------------------------------------------------- output

function templatesOf(r: SizeResult): BalancerTemplate[] {
  const out: BalancerTemplate[] = []
  const id = key(r.n, r.m)
  if (r.plain) out.push({ id, inputs: r.n, outputs: r.m, tu: r.plain.tu, grid: r.plain.rows })
  if (r.tu) out.push({ id: `${id}-tu`, inputs: r.n, outputs: r.m, tu: true, grid: r.tu.rows })
  return out
}

/**
 * The new templates, plus the previous ones the run did not replace: those of
 * sizes not run, and of a size and kind whose search found no layout, so a
 * rerun that runs out of budget keeps what it had.
 */
function merge(
  previous: readonly BalancerTemplate[],
  results: SizeResult[]
): { templates: BalancerTemplate[]; retained: string[] } {
  const byKey = new Map(results.map((r) => [key(r.n, r.m), r]))
  const retained: string[] = []
  const keep = (t: BalancerTemplate): boolean => {
    const r = byKey.get(key(t.inputs, t.outputs))
    if (!r) return true
    const kept = t.id.endsWith('-tu') ? !r.tu && !r.plain?.tu : !r.plain
    if (kept) retained.push(t.id)
    return kept
  }
  return { templates: [...previous.filter(keep), ...results.flatMap(templatesOf)], retained }
}

async function existing(): Promise<readonly BalancerTemplate[]> {
  if (!existsSync(target)) return []
  const mod = (await import('../src/core/generated/balancer-templates.ts')) as {
    GENERATED_BALANCER_TEMPLATES: readonly BalancerTemplate[]
  }
  return mod.GENERATED_BALANCER_TEMPLATES
}

async function write(templates: BalancerTemplate[]): Promise<void> {
  const sorted = templates.toSorted(
    (a, b) => a.inputs - b.inputs || a.outputs - b.outputs || Number(a.tu) - Number(b.tu)
  )
  const source = `// Generated by scripts/gen-balancers.mts with the SAT encoder (docs/spec/06-analysis.md § 9). Do not edit.
// Every grid passed check_balancer when generated; \`tu\` is its verdict.

import type { BalancerTemplate } from '../balancers/templates'

export const GENERATED_BALANCER_TEMPLATES: readonly BalancerTemplate[] = ${JSON.stringify(sorted)}
`
  const config = await prettier.resolveConfig(target)
  writeFileSync(target, await prettier.format(source, { ...config, filepath: target }))
}

const seconds = (ms: number): string => (ms / 1000).toFixed(1)

function table(results: SizeResult[]): string {
  const book = bookSizes()
  const lines = [
    '| n → m | template | size | found in s | search s | book (smallest) | book TU |',
    '| --- | --- | --- | --- | --- | --- | --- |'
  ]
  const size = (s?: { width: number; length: number }): string =>
    s ? `${s.width} × ${s.length}` : '–'
  for (const r of results.toSorted((a, b) => a.n - b.n || a.m - b.m)) {
    const b = book.get(key(r.n, r.m))
    const layouts = [
      ['plain', r.plain],
      ['tu', r.tu]
    ] as const
    for (const [kind, l] of layouts) {
      if (!l) continue
      const name = kind === 'tu' ? `${key(r.n, r.m)}-tu` : key(r.n, r.m)
      const flag = l.tu ? ' (TU)' : ''
      const timeout = l.timedOut ? '*' : ''
      lines.push(
        `| ${r.n} → ${r.m} | ${name}${flag} | ${size(l)} | ${seconds(l.foundMs)} | ${seconds(l.searchMs)}${timeout} | ${size(b?.any)} | ${size(b?.tu)} |`
      )
    }
  }
  return lines.join('\n')
}

async function main(): Promise<void> {
  const worker = argValue('--worker')
  if (worker) {
    const [n, m] = worker.split('-').map(Number) as [number, number]
    process.stdout.write(JSON.stringify(await solveSize(n, m)))
    return
  }
  const sizes = allSizes()
  const started = Date.now()
  const results = await runAll(sizes)
  const { templates, retained } = merge(await existing(), results)
  await write(templates)
  console.log(`\n${table(results)}`)
  console.log('\n* a solve ran out of budget: a smaller layout may exist.')
  const missing = results.flatMap((r) => r.missing.map((why) => `${r.n} → ${r.m}: ${why}`))
  console.log(
    missing.length > 0 ? `\nNot laid out:\n${missing.join('\n')}` : '\nEvery size laid out.'
  )
  if (retained.length > 0) console.log(`\nKept the previous templates: ${retained.join(', ')}`)
  console.log(`\nWrote ${target} in ${seconds(Date.now() - started)} s.`)
}

await main()
