import type {
  AgentPermissionRequest,
  AgentPlanEntry,
  AgentStopReason,
  AgentToolStatus,
  AgentUpdate
} from './types'

/**
 * The chat transcript of one document's agent session
 * (docs/spec/07-agent-acp.md § UI). Pure, immutable updates: each function
 * returns a new transcript, so a store can keep it as state.
 */

export type TranscriptItem =
  | { kind: 'user'; id: number; text: string }
  | { kind: 'agent'; id: number; text: string }
  | { kind: 'thought'; id: number; text: string }
  | {
      kind: 'tool'
      id: number
      toolId: string
      title: string
      status: AgentToolStatus
      toolKind?: string
      input?: string
      output?: string
    }
  | { kind: 'plan'; id: number; entries: AgentPlanEntry[] }
  | {
      kind: 'permission'
      id: number
      request: AgentPermissionRequest
      /** The chosen option id, `null` when dismissed; absent while waiting. */
      answer?: string | null
      /** No longer answerable (answered, cancelled, agent stopped). */
      closed: boolean
    }
  | { kind: 'error'; id: number; text: string }
  /** A turn that ended other than normally (cancelled, refusal, limits). */
  | { kind: 'stop'; id: number; reason: AgentStopReason }

export interface Transcript {
  items: TranscriptItem[]
  /** A prompt turn is running. */
  busy: boolean
  /** Prompts sent so far (the first one carries the instructions). */
  prompts: number
  nextId: number
}

export const EMPTY_TRANSCRIPT: Transcript = { items: [], busy: false, prompts: 0, nextId: 1 }

type NewItem = TranscriptItem extends infer T
  ? T extends { id: number }
    ? Omit<T, 'id'>
    : never
  : never

function push(t: Transcript, item: NewItem): Transcript {
  return {
    ...t,
    items: [...t.items, { ...item, id: t.nextId } as TranscriptItem],
    nextId: t.nextId + 1
  }
}

function replaceAt(t: Transcript, index: number, item: TranscriptItem): Transcript {
  const items = t.items.slice()
  items[index] = item
  return { ...t, items }
}

/** The user sent a prompt: a turn starts. */
export function addUserMessage(t: Transcript, text: string): Transcript {
  return { ...push(t, { kind: 'user', text }), busy: true, prompts: t.prompts + 1 }
}

/** Applies one streamed update; consecutive message or thought chunks join one item. */
export function applyUpdate(t: Transcript, update: AgentUpdate): Transcript {
  switch (update.kind) {
    case 'message':
    case 'thought': {
      const kind = update.kind === 'message' ? 'agent' : 'thought'
      const last = t.items.at(-1)
      if (last?.kind === kind) {
        return replaceAt(t, t.items.length - 1, { ...last, text: last.text + update.text })
      }
      return push(t, { kind, text: update.text })
    }
    case 'user-message':
      return t // the app already shows what the user sent
    case 'tool-call':
      return applyToolCall(t, update)
    case 'tool-call-update':
      return applyToolCallUpdate(t, update)
    case 'plan': {
      const index = t.items.findIndex((i) => i.kind === 'plan')
      if (index < 0) return push(t, { kind: 'plan', entries: update.entries })
      const existing = t.items[index]!
      return replaceAt(t, index, { kind: 'plan', id: existing.id, entries: update.entries })
    }
  }
}

/** A tool call starts, or is announced again: its card is added or replaced. */
function applyToolCall(
  t: Transcript,
  update: Extract<AgentUpdate, { kind: 'tool-call' }>
): Transcript {
  const index = t.items.findIndex((i) => i.kind === 'tool' && i.toolId === update.id)
  const item = {
    ...toolChanges(update),
    kind: 'tool' as const,
    toolId: update.id,
    title: update.title,
    status: update.status
  }
  return index < 0 ? push(t, item) : replaceAt(t, index, { ...item, id: t.items[index]!.id })
}

/** A tool call changes; an update for an unseen call adds its card. */
function applyToolCallUpdate(
  t: Transcript,
  update: Extract<AgentUpdate, { kind: 'tool-call-update' }>
): Transcript {
  const index = t.items.findIndex((i) => i.kind === 'tool' && i.toolId === update.id)
  const existing = t.items[index]
  if (existing?.kind !== 'tool') {
    return push(t, {
      kind: 'tool',
      toolId: update.id,
      title: update.title ?? update.id,
      status: update.status ?? 'pending',
      ...(update.input === undefined ? {} : { input: update.input }),
      ...(update.output === undefined ? {} : { output: update.output })
    })
  }
  return replaceAt(t, index, { ...existing, ...toolChanges(update) })
}

/** The tool card fields an update sets (absent fields stay as they are). */
function toolChanges(
  update: Extract<AgentUpdate, { kind: 'tool-call' | 'tool-call-update' }>
): Partial<Extract<TranscriptItem, { kind: 'tool' }>> {
  const changes: Partial<Extract<TranscriptItem, { kind: 'tool' }>> = {}
  if (update.title !== undefined) changes.title = update.title
  if (update.status !== undefined) changes.status = update.status
  if ('toolKind' in update && update.toolKind !== undefined) changes.toolKind = update.toolKind
  if (update.input !== undefined) changes.input = update.input
  if (update.output !== undefined) changes.output = update.output
  return changes
}

export function addPermission(t: Transcript, request: AgentPermissionRequest): Transcript {
  return push(t, { kind: 'permission', request, closed: false })
}

/** Marks a permission request answered (`answer` given) or dropped. */
export function closePermission(
  t: Transcript,
  requestId: string,
  answer?: string | null
): Transcript {
  const index = t.items.findIndex(
    (i) => i.kind === 'permission' && i.request.requestId === requestId
  )
  const item = t.items[index]
  if (item?.kind !== 'permission' || item.closed) return t
  return replaceAt(t, index, {
    ...item,
    closed: true,
    ...(answer === undefined ? {} : { answer })
  })
}

/** The open permission requests, oldest first. */
export function openPermissions(t: Transcript): AgentPermissionRequest[] {
  return t.items.flatMap((i) => (i.kind === 'permission' && !i.closed ? [i.request] : []))
}

export function endTurn(t: Transcript, reason: AgentStopReason): Transcript {
  const done = { ...t, busy: false }
  return reason === 'end_turn' ? done : push(done, { kind: 'stop', reason })
}

export function failTurn(t: Transcript, message: string): Transcript {
  return { ...push(t, { kind: 'error', text: message }), busy: false }
}

/** The agent process went away: no turn is running and nothing can be answered. */
export function abandon(t: Transcript): Transcript {
  const items = t.items.map((i) =>
    i.kind === 'permission' && !i.closed ? { ...i, closed: true } : i
  )
  return { ...t, items, busy: false }
}
