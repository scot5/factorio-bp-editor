import type { AnalysisResult } from '@core/analysis'
import type { Blueprint } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import { useAnalysis } from '../store/analysis'
import { requestAnalysis } from './client'

/**
 * One analysis of a blueprint outside the Analysis panel (agent tools and
 * proposals): the panel's result when it is current, else one worker run,
 * cached per blueprint object.
 */
const cache = new WeakMap<Blueprint, { db: PrototypeDb | null; result: Promise<AnalysisResult> }>()

export function analyseBlueprint(
  blueprint: Blueprint,
  db: PrototypeDb | null
): Promise<AnalysisResult> {
  const shown = useAnalysis.getState()
  if (shown.blueprint === blueprint && shown.status === 'done' && shown.result) {
    if (shown.result.hasGameData === (db !== null)) return Promise.resolve(shown.result)
  }
  const cached = cache.get(blueprint)
  if (cached && cached.db === db) return cached.result
  const result = new Promise<AnalysisResult>((resolve, reject) => {
    requestAnalysis({ kind: 'analyse', blueprint, settings: shown.settings }, db, (response) => {
      if (!response.ok) reject(new Error(response.message))
      else if (response.kind === 'analyse') resolve(response.result)
    })
  })
  result.catch(() => cache.delete(blueprint))
  cache.set(blueprint, { db, result })
  return result
}
