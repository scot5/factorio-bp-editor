import { runTool, type ToolResult } from '@core/agent'
import { analyseBlueprint } from '../analysis/analyse'
import { useAssets } from '../store/assets'
import { useDocuments } from '../store/documents'
import { proposalHost } from '../store/proposals'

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
      proposals: proposalHost(doc.id)
    })
  })
}
