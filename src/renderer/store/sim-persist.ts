import { create } from 'zustand'
import type { BlueprintEnvelope } from '@core/codec'
import { getNode } from '@core/model'
import {
  pathKey,
  pathOfKey,
  readScenarioFile,
  scenarioFileText,
  simFileOf,
  type Scenario,
  type SimConfig,
  type SimFile
} from '@core/sim'
import { useDocuments } from './documents'
import { useDebug } from './debug'

/**
 * Saving the debug config with library entries
 * (docs/spec/09-circuit-debugger.md § Persistence): each blueprint's
 * scenarios, breakpoints and watches go to `entries/<id>.sim.json`, written
 * 500 ms after the last change. Other documents keep theirs for the session.
 */

/** How long after the last change the file is written. */
export const SIM_WRITE_DELAY_MS = 500

interface SimPersistState {
  /** Why a document's saved config could not be read, by document id. */
  broken: Readonly<Record<string, string>>
  /** Why the last write failed, by document id. */
  failed: Readonly<Record<string, string>>
}

export const useSimPersist = create<SimPersistState>()(() => ({ broken: {}, failed: {} }))

type Configs = Pick<ReturnType<typeof useDebug.getState>, 'scenarios' | 'breakpoints' | 'watches'>

/** The document and book path of a `configKey`. */
function splitKey(key: string): { docId: string; path: string } {
  const at = key.lastIndexOf(':')
  return { docId: key.slice(0, at), path: key.slice(at + 1) }
}

/** A document's configs by book path key. */
export function configsOf(state: Configs, docId: string): Record<string, SimConfig> {
  const out: Record<string, SimConfig> = {}
  const get = (path: string): SimConfig =>
    (out[path] ??= { scenarios: [], active: null, breakpoints: [], watches: [] })
  const each = <T>(
    record: Readonly<Record<string, T>>,
    put: (c: SimConfig, v: T) => void
  ): void => {
    for (const [key, value] of Object.entries(record)) {
      const k = splitKey(key)
      if (k.docId === docId) put(get(k.path), value)
    }
  }
  each(state.scenarios, (c, v) => {
    c.scenarios = [...v.list]
    c.active = v.active
  })
  each(state.breakpoints, (c, v) => (c.breakpoints = [...v]))
  each(state.watches, (c, v) => (c.watches = [...v]))
  return out
}

/** Puts a saved file's configs on a document just opened from the library. */
export function applySimFile(docId: string, file: SimFile): void {
  const scenarios: Record<string, Configs['scenarios'][string]> = {}
  const breakpoints: Record<string, Configs['breakpoints'][string]> = {}
  const watches: Record<string, Configs['watches'][string]> = {}
  for (const [path, c] of Object.entries(file.blueprints)) {
    const key = `${docId}:${path}`
    if (c.scenarios.length) scenarios[key] = { list: c.scenarios, active: c.active }
    if (c.breakpoints.length) breakpoints[key] = c.breakpoints
    if (c.watches.length) watches[key] = c.watches
  }
  useDebug.setState((s) => ({
    scenarios: { ...s.scenarios, ...scenarios },
    breakpoints: { ...s.breakpoints, ...breakpoints },
    watches: { ...s.watches, ...watches }
  }))
}

/** Reads a library entry's saved config onto a document just opened from it. */
export async function restoreSim(docId: string, libraryId: string): Promise<void> {
  const read = await window.api.library.readSim(libraryId)
  if (!read.ok) return
  if (read.value.broken) {
    const reason = read.value.broken
    useSimPersist.setState((s) => ({ broken: { ...s.broken, [docId]: reason } }))
  }
  if (read.value.file) applySimFile(docId, read.value.file)
}

/** Writes a library document's config now (also after Save to library makes its entry). */
export async function persistSim(docId: string, libraryId?: string): Promise<void> {
  const id = libraryId ?? useDocuments.getState().documents.find((d) => d.id === docId)?.libraryId
  if (!id) return
  const file = simFileOf(configsOf(useDebug.getState(), docId))
  const result = await window.api.library.writeSim(id, file)
  useSimPersist.setState((s) => {
    const broken = without(s.broken, docId)
    const failed = without(s.failed, docId)
    return result.ok
      ? { broken, failed }
      : { broken, failed: { ...failed, [docId]: result.message } }
  })
}

const without = (r: Readonly<Record<string, string>>, key: string): Record<string, string> =>
  Object.fromEntries(Object.entries(r).filter(([k]) => k !== key))

/** The documents whose configs differ between two states. */
export function changedDocs(now: Configs, before: Configs): Set<string> {
  const out = new Set<string>()
  const compare = <T>(a: Readonly<Record<string, T>>, b: Readonly<Record<string, T>>): void => {
    if (a === b) return
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
      if (a[key] !== b[key]) out.add(splitKey(key).docId)
  }
  compare(now.scenarios, before.scenarios)
  compare(now.breakpoints, before.breakpoints)
  compare(now.watches, before.watches)
  return out
}

/** Writes library documents' configs 500 ms after they change; returns the unsubscribe. */
export function startSimPersistence(): () => void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const unsubscribe = useDebug.subscribe((now, before) => {
    for (const docId of changedDocs(now, before)) {
      // The entry is taken now, so a document closed meanwhile still saves.
      const libraryId = useDocuments.getState().documents.find((d) => d.id === docId)?.libraryId
      if (!libraryId) continue
      clearTimeout(timers.get(docId))
      timers.set(
        docId,
        setTimeout(() => {
          timers.delete(docId)
          void persistSim(docId, libraryId)
        }, SIM_WRITE_DELAY_MS)
      )
    }
  })
  return () => {
    unsubscribe()
    for (const t of timers.values()) clearTimeout(t)
  }
}

/** Saved configs whose book path no longer resolves in the document (shown as unbound). */
export function unboundPaths(
  state: Configs,
  docId: string,
  envelope: BlueprintEnvelope
): number[][] {
  const out: number[][] = []
  for (const key of Object.keys(configsOf(state, docId))) {
    const path = pathOfKey(key)
    if (path && !getNode(envelope, path)) out.push(path)
  }
  return out.sort((a, b) => pathKey(a).localeCompare(pathKey(b)))
}

// --- Scenario files ----------------------------------------------------------

/** Exports a scenario to a `.fbe-scenario.json` file; false when cancelled. */
export const exportScenario = (s: Scenario): Promise<boolean> =>
  window.api.files.saveScenario(scenarioFileText(s), s.name)

/** An imported scenario added to a list: a new id when its id is taken. */
export function importedInto(list: readonly Scenario[], s: Scenario): Scenario {
  return list.some((x) => x.id === s.id) ? { ...s, id: crypto.randomUUID() } : s
}

/** Imports a scenario file: the scenario to add, null when cancelled, or why it was refused. */
export async function importScenario(
  list: readonly Scenario[]
): Promise<{ ok: true; scenario: Scenario | null } | { ok: false; message: string }> {
  let opened
  try {
    opened = await window.api.files.openScenario()
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
  if (!opened) return { ok: true, scenario: null }
  const read = readScenarioFile(opened.contents)
  return read.ok ? { ok: true, scenario: importedInto(list, read.scenario) } : read
}
