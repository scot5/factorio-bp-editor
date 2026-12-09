import { ToolError, runTool, type ToolImage, type ToolResult } from '@core/agent'
import type { BookPath } from '@core/model'
import { analyseBlueprint } from '../analysis/analyse'
import { captureCanvas } from '../canvas/capture'
import { useAgent } from '../store/agent'
import { useAssets } from '../store/assets'
import { useDocuments } from '../store/documents'
import { proposalHost } from '../store/proposals'
import { simToolHost } from './sim-tools'

/**
 * Answers the agent's blueprint tool calls against the live document store
 * (docs/spec/07-agent-acp.md § Blueprint tools). Nothing here changes a
 * document: write tools only build the document's proposal.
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
      analyse: (blueprint) => analyseBlueprint(blueprint, db),
      proposals: proposalHost(doc.id),
      sim: simToolHost(doc.id, db),
      ...(useAgent.getState().preferences.allowScreenshots
        ? { snapshot: (path: BookPath) => snapshot(call.docId, path) }
        : {})
    })
  })
}

/** The canvas as a PNG, when it shows the document's item at `path` (07 § Blueprint tools). */
function snapshot(docId: string, path: BookPath): Promise<ToolImage> {
  const docs = useDocuments.getState()
  const doc = docs.documents.find((d) => d.id === docId)
  if (docs.activeId !== docId || doc?.activePath.join('/') !== path.join('/')) {
    throw new ToolError(
      'disabled',
      'Only the item the user has on screen can be captured. Ask the user to open it, or use get_ascii_map.'
    )
  }
  const url = captureCanvas()
  if (!url?.startsWith('data:image/png;base64,')) {
    throw new ToolError('internal', 'The canvas could not be captured.')
  }
  return Promise.resolve({
    data: url.slice('data:image/png;base64,'.length),
    mimeType: 'image/png'
  })
}
