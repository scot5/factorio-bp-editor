import { ToolError, runTool, type ToolImage, type ToolResult } from '@core/agent'
import { emptyLibrary } from '@core/library'
import { analyseBlueprint } from '../analysis/analyse'
import { captureCanvas } from '../canvas/capture'
import { useAgent } from '../store/agent'
import { useAssets } from '../store/assets'
import { useDocuments } from '../store/documents'
import { loadedLibrary } from '../store/library'
import { proposalHost } from '../store/proposals'
import { freshSource } from '../store/subbp-sources'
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
    const index = LIBRARY_TOOLS.has(call.tool) ? await loadedLibrary() : emptyLibrary()
    return runTool(call.tool, call.args, {
      title: doc.title,
      envelope: doc.envelope,
      selection: state.activeId === doc.id ? state.selection : [],
      db,
      analyse: (blueprint) => analyseBlueprint(blueprint, db),
      proposals: proposalHost(doc.id),
      sim: simToolHost(doc.id, db),
      ...(doc.links.instances?.length ? { instances: doc.links.instances } : {}),
      ...(doc.base ? { variantOf: doc.base.title, excluded: doc.excludedEntities ?? [] } : {}),
      library: {
        index,
        ...(doc.libraryId ? { parent: doc.libraryId } : {}),
        source: freshSource
      },
      ...(useAgent.getState().preferences.allowScreenshots
        ? { snapshot: () => snapshot(call.docId) }
        : {})
    })
  })
}

/** Tools that read the library index (`propose_edits` reads it for instance ops, in its host). */
const LIBRARY_TOOLS: ReadonlySet<string> = new Set(['search_library'])

/** The canvas as a PNG, when it shows the document (07 § Blueprint tools). */
function snapshot(docId: string): Promise<ToolImage> {
  const docs = useDocuments.getState()
  if (docs.activeId !== docId) {
    throw new ToolError(
      'disabled',
      'Only the document the user has on screen can be captured. Ask the user to open it, or use get_ascii_map.'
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
