import { create } from 'zustand'
import {
  DEFAULT_ANALYSIS_SETTINGS,
  type AnalysisResult,
  type AnalysisSettings,
  type ResearchBonuses
} from '@core/analysis'
import type { Blueprint } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import { currentWorkerDb, onWorkerError, requestAnalysis } from '../analysis/client'
import type { AnalysisResponse } from '../analysis/protocol'

/**
 * Analysis of the active blueprint, computed in a Web Worker
 * (docs/spec/06-analysis.md). Only the latest request's result is kept.
 */
interface AnalysisState {
  status: 'idle' | 'running' | 'done' | 'error'
  result: AnalysisResult | null
  /** The blueprint the result belongs to. */
  blueprint: Blueprint | null
  error: string | null
  settings: AnalysisSettings
  /** Analyses `blueprint` with `db`; null clears the result. */
  run(blueprint: Blueprint | null, db: PrototypeDb | null): void
  /** Changes the settings and analyses the current blueprint again. */
  setSettings(settings: AnalysisSettings): void
  /** Changes the research levels, saves them for later sessions, and analyses again. */
  setResearch(research: ResearchBonuses): void
}

/** Set once the user picks research levels, so a late load does not undo the choice. */
let researchChosen = false

let latest = 0

/**
 * Edits in quick succession (a drag, a tile brush stroke, typing) are
 * coalesced: a run within DEBOUNCE_MS of the last request waits until then,
 * and only the newest blueprint of that wait is analysed. A single edit after
 * a pause still runs at once. Until it runs, the store keeps the previous
 * blueprint and result, so nothing takes the old result for the new one.
 */
export const DEBOUNCE_MS = 150
let lastRequest = Number.NEGATIVE_INFINITY
let pending: { timer: ReturnType<typeof setTimeout>; blueprint: Blueprint | null } | null = null

function onResponse(response: AnalysisResponse): void {
  if (response.id !== latest) return
  if (!response.ok) useAnalysis.setState({ status: 'error', result: null, error: response.message })
  else if (response.kind === 'analyse')
    useAnalysis.setState({ status: 'done', result: response.result, error: null })
}

onWorkerError((message) => {
  if (latest) useAnalysis.setState({ status: 'error', error: message })
})

export const useAnalysis = create<AnalysisState>()((set, get) => ({
  status: 'idle',
  result: null,
  blueprint: null,
  error: null,
  settings: DEFAULT_ANALYSIS_SETTINGS,

  run(blueprint, db) {
    const dbChanged = db !== currentWorkerDb()
    if (!dbChanged && blueprint === (pending ? pending.blueprint : get().blueprint)) return
    cancelPending()
    const wait = lastRequest + DEBOUNCE_MS - Date.now()
    // A cleared blueprint, new game data or the first run after a pause go at once.
    if (!blueprint || dbChanged || wait <= 0) {
      analyseNow(blueprint, db)
      return
    }
    pending = { timer: setTimeout(() => analyseNow(blueprint, db), wait), blueprint }
  },

  setSettings(settings) {
    set({ settings })
    analyseNow(pending ? pending.blueprint : get().blueprint, currentWorkerDb() ?? null)
  },

  setResearch(research) {
    researchChosen = true
    get().setSettings({ ...get().settings, research })
    void window.api.ui.setResearch(research)
  }
}))

/** Loads the saved research levels once at startup (06 § 3). */
export async function loadResearch(): Promise<void> {
  const saved = await window.api.ui.getResearch()
  if (researchChosen || Object.keys(saved).length === 0) return
  const { settings, setSettings } = useAnalysis.getState()
  setSettings({ ...settings, research: saved })
}

function cancelPending(): void {
  if (pending) clearTimeout(pending.timer)
  pending = null
}

function analyseNow(blueprint: Blueprint | null, db: PrototypeDb | null): void {
  cancelPending()
  lastRequest = Date.now()
  const set = useAnalysis.setState
  if (!blueprint) {
    latest = 0
    set({ status: 'idle', result: null, blueprint: null, error: null })
    return
  }
  set({ status: 'running', blueprint, error: null })
  latest = requestAnalysis(
    { kind: 'analyse', blueprint, settings: useAnalysis.getState().settings },
    db,
    onResponse
  )
}
