import type { AnalysisResult } from '@core/analysis'
import { runTool, type ToolResult } from '@core/agent'
import type { Blueprint } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import { requestAnalysis } from '../analysis/client'
import { useAnalysis } from '../store/analysis'
import { useAssets } from '../store/assets'
import { useDocuments } from '../store/documents'

/**
 * Answers the agent's blueprint tool calls against the live document store
 * (docs/spec/07-agent-acp.md § Blueprint tools). Read tools only: nothing here
 * changes a document.
 */
export function installToolHost(): () => void {
  return window.api.agent.onToolCall(async (call): Promise<ToolResult> => {
    const state = useDocuments.getState()
    const doc = state.documents.find((d) => d.id === call.docId)
    if (!doc) {
      return { ok: false, code: 'no-document', message: 'The document was closed in the app' }
    }
    const db = useAssets.getState().db
    return runTool(call.tool, call.args, {
      title: doc.title,
      envelope: doc.envelope,
      activePath: doc.activePath,
      selection: state.activeId === doc.id ? state.selection : [],
      db,
      analyse: (blueprint) => analyseBlueprint(blueprint, db)
    })
  })
}

const cache = new WeakMap<Blueprint, { db: PrototypeDb | null; result: Promise<AnalysisResult> }>()

/** The analysis of `blueprint`: the panel's result when it is current, else one worker run (cached). */
function analyseBlueprint(blueprint: Blueprint, db: PrototypeDb | null): Promise<AnalysisResult> {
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
