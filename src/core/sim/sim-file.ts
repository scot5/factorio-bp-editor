import { z } from 'zod'
import { isJsonObject } from '../codec/json'
import { PATH_KEY } from '../model/book'
import { BreakpointSchema, type Breakpoint } from './breakpoints'
import { ScenarioSchema, type Scenario } from './scenario'
import { MAX_WATCHES, WatchSchema, type Watch } from './watches'

/**
 * A library entry's debug config on disk, `entries/<id>.sim.json`
 * (docs/spec/09-circuit-debugger.md § Persistence): its blueprint's
 * scenarios, breakpoints and watches. Version 1 files, from when documents
 * were books, kept a config per book path ("" for a lone blueprint, "0/2"
 * for the third item of the first sub-book); `readSimFile` takes the root's,
 * and converting an old book entry reads them all (`readBookSimFile`).
 */

export const SIM_FILE_VERSION = 2
/** Most scenarios a blueprint keeps. */
export const MAX_SCENARIOS = 100
/** Most breakpoints a blueprint keeps. */
export const MAX_BREAKPOINTS = 500
/** Most blueprints of a version 1 (book) file with a config. */
const MAX_SIM_BLUEPRINTS = 2000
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
  config: SimConfig
}

const SimConfigSchema = z.object({
  scenarios: z.array(ScenarioSchema).max(MAX_SCENARIOS).default([]),
  active: z.string().max(100).nullable().default(null),
  breakpoints: z.array(BreakpointSchema).max(MAX_BREAKPOINTS).default([]),
  watches: z.array(WatchSchema).max(MAX_WATCHES).default([])
})

const SimFileSchema = z.object({
  version: z.literal(SIM_FILE_VERSION),
  config: SimConfigSchema
})

const BookSimFileSchema = z.object({
  version: z.literal(1),
  blueprints: z
    .record(z.string().regex(PATH_KEY), SimConfigSchema)
    .refine((r) => Object.keys(r).length <= MAX_SIM_BLUEPRINTS, 'too many blueprints')
})

type Read<T> = { ok: true; value: T } | { ok: false; message: string }

function parse<T>(schema: z.ZodType<T>, value: unknown): Read<T> {
  const result = schema.safeParse(value)
  if (result.success) return { ok: true, value: result.data }
  const issue = result.error.issues[0]
  return {
    ok: false,
    message: issue ? `${issue.path.join('.') || 'file'}: ${issue.message}` : 'Invalid file'
  }
}

/** An active id that names no scenario means circuits only. */
function checkActive(c: SimConfig): SimConfig {
  if (c.active !== null && !c.scenarios.some((s) => s.id === c.active)) c.active = null
  return c
}

/** A config holding nothing. */
export const emptyConfig = (): SimConfig => ({
  scenarios: [],
  active: null,
  breakpoints: [],
  watches: []
})

/**
 * Validates untrusted JSON as a sim file; the reason when it is not one.
 * A version 1 file gives its root blueprint's config (none: an empty one).
 */
export function readSimFile(
  value: unknown
): { ok: true; file: SimFile } | { ok: false; message: string } {
  if (isJsonObject(value) && value['version'] === 1) {
    const old = parse(BookSimFileSchema, value)
    if (!old.ok) return old
    const config = old.value.blueprints[''] ?? emptyConfig()
    return { ok: true, file: { version: SIM_FILE_VERSION, config: checkActive(config) } }
  }
  const read = parse(SimFileSchema, value)
  if (!read.ok) return read
  checkActive(read.value.config)
  return { ok: true, file: read.value as SimFile }
}

/**
 * The configs of a version 1 sim file by book path, for converting an old
 * book entry (08 § Folders and books); null when it is not one.
 */
export function readBookSimFile(value: unknown): Record<string, SimConfig> | null {
  const read = parse(BookSimFileSchema, value)
  if (!read.ok) return null
  for (const c of Object.values(read.value.blueprints)) checkActive(c)
  return read.value.blueprints as Record<string, SimConfig>
}

/** What the library read for an entry: its file, or none; `broken` says why a saved one was not read. */
export interface SimRead {
  file: SimFile | null
  broken?: string
}

/** Whether a config holds nothing worth saving. */
export const isEmptyConfig = (c: SimConfig): boolean =>
  c.scenarios.length === 0 && c.breakpoints.length === 0 && c.watches.length === 0

/** A sim file of a config. */
export const simFileOf = (config: SimConfig): SimFile => ({ version: SIM_FILE_VERSION, config })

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
