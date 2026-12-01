import { z } from 'zod'
import { BreakpointSchema, type Breakpoint } from './breakpoints'
import { ScenarioSchema, type Scenario } from './scenario'
import { MAX_WATCHES, WatchSchema, type Watch } from './watches'

/**
 * A library entry's debug config on disk, `entries/<id>.sim.json`
 * (docs/spec/09-circuit-debugger.md § Persistence): each blueprint's
 * scenarios, breakpoints and watches, keyed by its path in the book ("" for
 * a lone blueprint, "0/2" for the third item of the first sub-book).
 */

export const SIM_FILE_VERSION = 1
/** Most scenarios a blueprint keeps. */
export const MAX_SCENARIOS = 100
/** Most breakpoints a blueprint keeps. */
export const MAX_BREAKPOINTS = 500
/** Most blueprints of a book with a config. */
export const MAX_SIM_BLUEPRINTS = 2000
/** The largest `.sim.json` or `.fbe-scenario.json` read or written. */
export const MAX_SIM_FILE_BYTES = 8 * 1024 * 1024

export interface SimConfig {
  scenarios: Scenario[]
  /** The active scenario's id; null for circuits only. */
  active: string | null
  breakpoints: Breakpoint[]
  watches: Watch[]
}

export interface SimFile {
  version: typeof SIM_FILE_VERSION
  /** Configs by book path (`pathKey`). */
  blueprints: Record<string, SimConfig>
}

/** A book path as a key: "" for the root, "0/2" for nested items. */
export const pathKey = (path: readonly number[]): string => path.join('/')

const PATH_KEY = /^(?:\d{1,6}(?:\/\d{1,6}){0,31})?$/

/** The path a key stands for, or undefined when it is not one. */
export function pathOfKey(key: string): number[] | undefined {
  if (!PATH_KEY.test(key)) return undefined
  return key === '' ? [] : key.split('/').map(Number)
}

const SimConfigSchema = z.object({
  scenarios: z.array(ScenarioSchema).max(MAX_SCENARIOS).default([]),
  active: z.string().max(100).nullable().default(null),
  breakpoints: z.array(BreakpointSchema).max(MAX_BREAKPOINTS).default([]),
  watches: z.array(WatchSchema).max(MAX_WATCHES).default([])
})

const SimFileSchema = z.object({
  version: z.literal(SIM_FILE_VERSION),
  blueprints: z
    .record(z.string().regex(PATH_KEY), SimConfigSchema)
    .refine((r) => Object.keys(r).length <= MAX_SIM_BLUEPRINTS, 'too many blueprints')
})

/** Validates untrusted JSON as a sim file; the reason when it is not one. */
export function readSimFile(
  value: unknown
): { ok: true; file: SimFile } | { ok: false; message: string } {
  const result = SimFileSchema.safeParse(value)
  if (!result.success) {
    const issue = result.error.issues[0]
    return {
      ok: false,
      message: issue ? `${issue.path.join('.') || 'file'}: ${issue.message}` : 'Invalid file'
    }
  }
  const file = result.data
  // An active id that names no scenario means circuits only.
  for (const c of Object.values(file.blueprints))
    if (c.active !== null && !c.scenarios.some((s) => s.id === c.active)) c.active = null
  return { ok: true, file: file as SimFile }
}

/** What the library read for an entry: its file, or none; `broken` says why a saved one was not read. */
export interface SimRead {
  file: SimFile | null
  broken?: string
}

/** Whether a config holds nothing worth saving. */
export const isEmptyConfig = (c: SimConfig): boolean =>
  c.scenarios.length === 0 && c.breakpoints.length === 0 && c.watches.length === 0

/** A sim file of the non-empty configs. */
export function simFileOf(configs: Readonly<Record<string, SimConfig>>): SimFile {
  const blueprints: Record<string, SimConfig> = {}
  for (const [key, c] of Object.entries(configs)) if (!isEmptyConfig(c)) blueprints[key] = c
  return { version: SIM_FILE_VERSION, blueprints }
}

// --- Scenario files (.fbe-scenario.json) -------------------------------------

export const SCENARIO_FILE_EXTENSION = 'fbe-scenario.json'

/** A scenario as an export file: the scenario itself, formatted. */
export const scenarioFileText = (s: Scenario): string => `${JSON.stringify(s, null, 2)}\n`

/** An imported scenario file: untrusted text, at most `MAX_SIM_FILE_BYTES`. */
export function readScenarioFile(
  text: string
): { ok: true; scenario: Scenario } | { ok: false; message: string } {
  if (text.length > MAX_SIM_FILE_BYTES) return { ok: false, message: 'The file is too large.' }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { ok: false, message: 'The file is not JSON.' }
  }
  const parsed = ScenarioSchema.safeParse(json)
  if (parsed.success) return { ok: true, scenario: parsed.data }
  const issue = parsed.error.issues[0]
  const where = issue ? (issue.path.join('.') || 'scenario') + ': ' + issue.message : 'invalid'
  return { ok: false, message: `Not a scenario: ${where}` }
}
