import type { StoreApi } from 'zustand'
import type { AnalysisSettings, DiffReport } from '@core/analysis'
import type { Blueprint } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import { onWorkerError, requestAnalysis } from '../analysis/client'
import type { AnalysisResponse } from '../analysis/protocol'

/**
 * One comparison of two blueprints in the analysis worker (06 § 7 Diff): the
 * Compare section and the agent's proposal card each own one.
 */
export interface CompareState {
  status: 'idle' | 'running' | 'done' | 'error'
  report: DiffReport | null
  /** The `after` blueprint the report belongs to. */
  after: Blueprint | null
  error: string | null
  /** Compares `before` with `after`; a null side clears the report. */
  run(
    before: Blueprint | null,
    after: Blueprint | null,
    db: PrototypeDb | null,
    settings: AnalysisSettings
  ): void
}

/** The compare part of a store; only the latest request's answer is kept. */
export function compareSlice<S extends CompareState>(set: StoreApi<S>['setState']): CompareState {
  const update = set as StoreApi<CompareState>['setState']
  let latest = 0
  let lastInputs: readonly unknown[] = []

  const onResponse = (response: AnalysisResponse): void => {
    if (response.id !== latest) return
    if (!response.ok) update({ status: 'error', report: null, error: response.message })
    else if (response.kind === 'diff')
      update({ status: 'done', report: response.diff, error: null })
  }

  onWorkerError((message) => {
    if (latest) update({ status: 'error', error: message })
  })

  return {
    status: 'idle',
    report: null,
    after: null,
    error: null,
    run(before, after, db, settings) {
      const inputs = [before, after, db, settings]
      if (inputs.every((v, i) => v === lastInputs[i])) return
      lastInputs = inputs
      if (!before || !after) {
        latest = 0
        update({ status: 'idle', report: null, after: null, error: null })
        return
      }
      update({ status: 'running', after, error: null })
      latest = requestAnalysis({ kind: 'diff', before, after, settings }, db, onResponse)
    }
  }
}
