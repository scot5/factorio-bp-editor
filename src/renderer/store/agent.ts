import { create } from 'zustand'
import {
  EMPTY_TRANSCRIPT,
  abandon,
  addPermission,
  addUserMessage,
  applyUpdate,
  buildPrompt,
  chatFile,
  closePermission,
  endTurn,
  failTurn,
  DEFAULT_AGENT_PREFERENCES,
  type AgentConfigOption,
  type AgentEvent,
  type AgentPreferences,
  type AgentStatus,
  type ChatFile,
  type PromptContext,
  type Transcript
} from '@core/agent'
import { formatVersion, rootKind, unpackVersion, type JsonObject } from '@core/codec'
import { rootNode } from '@core/model'
import { parametersOf } from '@core/variants'
import { useAnalysis } from './analysis'
import { useAssets } from './assets'
import { useDocuments, type OpenDocument } from './documents'
import { useProposals } from './proposals'

/** A chat put aside with New chat (07 § New chat and history). */
export interface ArchivedChat {
  id: number
  /** The first message the user sent, shortened. */
  title: string
  /** When New chat was pressed (ms since the epoch). */
  endedAt: number
  transcript: Transcript
}

/** Longest archived chat title. */
const MAX_CHAT_TITLE = 80

/**
 * Agent chat state (docs/spec/07-agent-acp.md § UI): the agent status and one
 * transcript per document. Events from the main process update it; the panel
 * only reads it and calls the actions.
 */
interface AgentState {
  status: AgentStatus
  transcripts: Record<string, Transcript>
  /** Earlier chats of each document, newest first (in memory only). */
  history: Record<string, ArchivedChat[]>
  /** The config options (model, effort) each document's session reported. */
  sessions: Record<string, AgentConfigOption[]>
  /** Each document's ACP session id, kept for resuming a library chat (08 § Agent chat). */
  sessionIds: Record<string, string>
  /** The options any session reported last: what the pickers offer while a document has no session. */
  lastOptions: AgentConfigOption[] | undefined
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
  /** Puts the current chat into the history and starts a fresh session on the next message. */
  newChat(docId: string): Promise<void>
  respond(requestId: string, optionId: string | null): Promise<void>
  /** Stops and starts the agent process again. */
  restart(): Promise<void>
}

export function transcriptOf(state: Pick<AgentState, 'transcripts'>, docId: string): Transcript {
  return state.transcripts[docId] ?? EMPTY_TRANSCRIPT
}

const NO_CHATS: ArchivedChat[] = []

export function historyOf(state: Pick<AgentState, 'history'>, docId: string): ArchivedChat[] {
  return state.history[docId] ?? NO_CHATS
}

/** The title of an archived chat: its first user message, on one line. */
export function chatTitle(t: Transcript): string {
  const first = t.items.find((i) => i.kind === 'user')
  if (!first) return 'Chat without messages'
  const line = first.text.replaceAll(/\s+/g, ' ').trim()
  return line.length <= MAX_CHAT_TITLE ? line : `${line.slice(0, MAX_CHAT_TITLE - 1)}…`
}

let nextChatId = 1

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
      // The process is gone: no turn runs and no session exists.
      if (event.status.state === 'error' || event.status.state === 'stopped') {
        updateAll(abandon)
        useAgent.setState({ sessions: {} })
      }
      break
    case 'session':
      useAgent.setState((s) => ({
        sessions: { ...s.sessions, [event.docId]: event.options },
        sessionIds: { ...s.sessionIds, [event.docId]: event.sessionId },
        lastOptions: event.options
      }))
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
      void persistChat(event.docId)
      break
    case 'turn-error':
      update(event.docId, (t) => (t.busy ? failTurn(t, event.message) : t))
      void persistChat(event.docId)
      break
  }
}

export const useAgent = create<AgentState>()((set, get) => ({
  status: { state: 'stopped' },
  transcripts: {},
  history: {},
  sessions: {},
  sessionIds: {},
  lastOptions: undefined,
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
    update(docId, (t) => addUserMessage(t, text))
    if (!context) {
      update(docId, (t) => failTurn(t, 'The document is no longer open.'))
      return
    }
    try {
      await window.api.agent.prompt(docId, buildPrompt(text, context))
    } catch (error) {
      // Main reports agent failures as turn-error events; this catches the rest (IPC, invalid input).
      const message = error instanceof Error ? error.message : String(error)
      update(docId, (t) => (t.busy ? failTurn(t, message) : t))
    }
  },

  async cancel(docId) {
    await window.api.agent.cancel(docId)
  },

  async newChat(docId) {
    const current = transcriptOf(get(), docId)
    set((s) => {
      const sessions = Object.fromEntries(Object.entries(s.sessions).filter(([id]) => id !== docId))
      const sessionIds = Object.fromEntries(
        Object.entries(s.sessionIds).filter(([id]) => id !== docId)
      )
      const history =
        current.items.length > 0
          ? {
              ...s.history,
              [docId]: [
                {
                  id: nextChatId++,
                  title: chatTitle(current),
                  endedAt: Date.now(),
                  transcript: abandon(current)
                },
                ...historyOf(s, docId)
              ]
            }
          : s.history
      return {
        transcripts: { ...s.transcripts, [docId]: EMPTY_TRANSCRIPT },
        sessions,
        sessionIds,
        history
      }
    })
    await window.api.agent.setResume(docId, null)
    await window.api.agent.newChat(docId)
    await persistChat(docId)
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

/**
 * Saves a library document's chat with its entry (08 § Agent chat): when a
 * turn ends, on New chat, and when the document is saved. Other documents'
 * chats stay in memory only.
 */
export async function persistChat(docId: string): Promise<void> {
  const doc = useDocuments.getState().documents.find((d) => d.id === docId)
  if (!doc?.libraryId) return
  const s = useAgent.getState()
  const file = chatFile(transcriptOf(s, docId), historyOf(s, docId), s.sessionIds[docId])
  await window.api.library.writeChat(doc.libraryId, file)
}

/** Shows a library entry's saved chat for a document just opened from it, resuming its session. */
export async function restoreChat(docId: string, file: ChatFile): Promise<void> {
  nextChatId = Math.max(nextChatId, ...file.history.map((c) => c.id + 1))
  useAgent.setState((s) => ({
    transcripts: { ...s.transcripts, [docId]: file.transcript },
    history: { ...s.history, [docId]: file.history },
    ...(file.sessionId ? { sessionIds: { ...s.sessionIds, [docId]: file.sessionId } } : {})
  }))
  if (file.sessionId) await window.api.agent.setResume(docId, file.sessionId)
}

/** The context block facts for a document, from the live stores (07 § Context sent with each prompt). */
export function promptContext(docId: string): PromptContext | null {
  const docs = useDocuments.getState()
  const doc = docs.documents.find((d) => d.id === docId)
  if (!doc) return null
  const node = rootNode(doc.envelope)
  const version = node.payload['version']
  const entities =
    node.kind === 'blueprint' && Array.isArray(node.payload['entities'])
      ? (node.payload['entities'] as { name?: unknown }[])
      : undefined
  const selection =
    docs.activeId === docId && entities ? selectedNames(entities, docs.selection) : []
  const db = useAssets.getState().db
  const warnings = node.kind === 'blueprint' ? currentWarnings(node.payload) : null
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
    ...(warnings ? { warnings } : {}),
    ...editorFacts(doc, node.kind === 'blueprint' ? node.payload : null)
  }
}

/** Warning counts by code, when the Analysis panel's result is for this blueprint; else null. */
function currentWarnings(blueprint: JsonObject): Record<string, number> | null {
  const analysis = useAnalysis.getState()
  if (analysis.blueprint !== blueprint || analysis.status !== 'done' || !analysis.result)
    return null
  const warnings: Record<string, number> = {}
  for (const w of analysis.result.validation.warnings) {
    warnings[w.code] = (warnings[w.code] ?? 0) + w.count
  }
  return warnings
}

/** The names of the selected entities, one per entity. */
function selectedNames(
  entities: readonly { name?: unknown }[],
  selection: readonly number[]
): string[] {
  return selection.flatMap((i) => {
    const name = entities[i]?.name
    return typeof name === 'string' ? [name] : []
  })
}

/** The variant, instance and parameter facts of the context block (07 § Context sent with each prompt). */
function editorFacts(
  doc: OpenDocument,
  blueprint: JsonObject | null
): Pick<PromptContext, 'variantOf' | 'instances' | 'parameters'> {
  const facts: Pick<PromptContext, 'variantOf' | 'instances' | 'parameters'> = {}
  if (doc.base) facts.variantOf = doc.base.title
  const instances = doc.links.instances ?? []
  if (instances.length > 0) facts.instances = instances.map((i) => i.title)
  const params = blueprint ? parametersOf(blueprint) : []
  if (params.length > 0) {
    const id = params.filter((p) => p.type === 'id').length
    facts.parameters = { id, number: params.length - id }
  }
  return facts
}
