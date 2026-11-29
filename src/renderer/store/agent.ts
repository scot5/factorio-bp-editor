import { create } from 'zustand'
import {
  EMPTY_TRANSCRIPT,
  abandon,
  addPermission,
  addUserMessage,
  applyUpdate,
  buildPrompt,
  closePermission,
  endTurn,
  failTurn,
  DEFAULT_AGENT_PREFERENCES,
  type AgentEvent,
  type AgentPreferences,
  type AgentStatus,
  type PromptContext,
  type Transcript
} from '@core/agent'
import { formatVersion, rootKind, unpackVersion } from '@core/codec'
import { getNode } from '@core/model'
import { useAnalysis } from './analysis'
import { useAssets } from './assets'
import { useDocuments } from './documents'
import { useProposals } from './proposals'

/**
 * Agent chat state (docs/spec/07-agent-acp.md § UI): the agent status and one
 * transcript per document. Events from the main process update it; the panel
 * only reads it and calls the actions.
 */
interface AgentState {
  status: AgentStatus
  transcripts: Record<string, Transcript>
  /** The agent panel is on screen; permission requests are denied while it is not. */
  panelOpen: boolean
  /** Screenshots, web search, privacy notice (from settings.json). */
  preferences: AgentPreferences
  setPreferences(patch: Partial<AgentPreferences>): Promise<void>
  /** Subscribes to agent events; returns the unsubscribe function. */
  init(): () => void
  setPanelOpen(open: boolean): void
  /** Sends `text` in the document's session, with the context block. */
  send(docId: string, text: string): Promise<void>
  cancel(docId: string): Promise<void>
  respond(requestId: string, optionId: string | null): Promise<void>
  /** Stops and starts the agent process again. */
  restart(): Promise<void>
}

export function transcriptOf(state: Pick<AgentState, 'transcripts'>, docId: string): Transcript {
  return state.transcripts[docId] ?? EMPTY_TRANSCRIPT
}

function update(docId: string, change: (t: Transcript) => Transcript): void {
  useAgent.setState((s) => ({
    transcripts: { ...s.transcripts, [docId]: change(transcriptOf(s, docId)) }
  }))
}

function updateAll(change: (t: Transcript) => Transcript): void {
  useAgent.setState((s) => ({
    transcripts: Object.fromEntries(Object.entries(s.transcripts).map(([id, t]) => [id, change(t)]))
  }))
}

function onEvent(event: AgentEvent): void {
  switch (event.type) {
    case 'status':
      useAgent.setState({ status: event.status })
      // The process is gone: no turn runs, no session exists (the next prompt sends the instructions again).
      if (event.status.state === 'error' || event.status.state === 'stopped') {
        updateAll((t) => ({ ...abandon(t), prompts: 0 }))
      }
      break
    case 'update':
      update(event.docId, (t) => applyUpdate(t, event.update))
      break
    case 'permission':
      if (useAgent.getState().panelOpen) {
        update(event.request.docId, (t) => addPermission(t, event.request))
      } else {
        void window.api.agent.respondPermission(event.request.requestId, null) // deny (07 § Permissions)
      }
      break
    case 'permission-closed':
      updateAll((t) => closePermission(t, event.requestId))
      break
    case 'turn-end':
      update(event.docId, (t) => endTurn(t, event.stopReason))
      break
    case 'turn-error':
      update(event.docId, (t) => (t.busy ? failTurn(t, event.message) : t))
      break
  }
}

export const useAgent = create<AgentState>()((set, get) => ({
  status: { state: 'stopped' },
  transcripts: {},
  panelOpen: false,
  preferences: DEFAULT_AGENT_PREFERENCES,

  init() {
    const off = window.api.agent.onEvent(onEvent)
    void window.api.agent.getStatus().then((status) => set({ status }))
    void window.api.agent.getPreferences().then((preferences) => set({ preferences }))
    return off
  },

  async setPreferences(patch) {
    set({ preferences: { ...get().preferences, ...patch } })
    set({ preferences: await window.api.agent.setPreferences(patch) })
  },

  setPanelOpen(open) {
    set({ panelOpen: open })
  },

  async send(docId, text) {
    const context = promptContext(docId)
    const outcome = useProposals.getState().takeOutcome(docId)
    if (context && outcome) context.notes = [...(context.notes ?? []), outcome]
    const first = transcriptOf(get(), docId).prompts === 0
    update(docId, (t) => addUserMessage(t, text))
    if (!context) {
      update(docId, (t) => failTurn(t, 'The document is no longer open.'))
      return
    }
    try {
      await window.api.agent.prompt(docId, buildPrompt(text, context, first))
    } catch (error) {
      // Main reports agent failures as turn-error events; this catches the rest (IPC, invalid input).
      const message = error instanceof Error ? error.message : String(error)
      update(docId, (t) => (t.busy ? failTurn(t, message) : t))
    }
  },

  async cancel(docId) {
    await window.api.agent.cancel(docId)
  },

  async respond(requestId, optionId) {
    updateAll((t) => closePermission(t, requestId, optionId))
    await window.api.agent.respondPermission(requestId, optionId)
  },

  async restart() {
    await window.api.agent.stop()
    set({ status: await window.api.agent.start() })
  }
}))

/** The context block facts for a document, from the live stores (07 § Context sent with each prompt). */
export function promptContext(docId: string): PromptContext | null {
  const docs = useDocuments.getState()
  const doc = docs.documents.find((d) => d.id === docId)
  if (!doc) return null
  const node = getNode(doc.envelope, doc.activePath)
  const root = getNode(doc.envelope, [])
  const version = root?.payload['version']
  const entities =
    node?.kind === 'blueprint' && Array.isArray(node.payload['entities'])
      ? (node.payload['entities'] as { name?: unknown }[])
      : undefined
  const selection =
    docs.activeId === docId && entities
      ? docs.selection.flatMap((i) => {
          const name = entities[i]?.name
          return typeof name === 'string' ? [name] : []
        })
      : []
  const db = useAssets.getState().db
  const analysis = useAnalysis.getState()
  const current =
    node?.kind === 'blueprint' && analysis.blueprint === node.payload && analysis.result
      ? analysis.result
      : null
  const warnings: Record<string, number> = {}
  for (const w of current?.validation.warnings ?? []) {
    warnings[w.code] = (warnings[w.code] ?? 0) + w.count
  }
  const proposal = useProposals.getState().proposals[docId]
  const notes = proposal
    ? [
        proposal.kind === 'import'
          ? 'Proposal: a replacement blueprint is waiting for the user to review (nothing applied yet).'
          : `Proposal: ${proposal.ops.length} edits are waiting for the user to review (nothing applied yet).`
      ]
    : []
  return {
    notes,
    title: doc.title,
    kind: rootKind(doc.envelope),
    ...(entities ? { entityCount: entities.length } : {}),
    ...(typeof version === 'number' ? { gameVersion: formatVersion(unpackVersion(version)) } : {}),
    ...(db ? { mods: db.mods.map((m) => m.name).filter((m) => m !== 'base') } : {}),
    selection,
    ...(current ? { warnings } : {})
  }
}
