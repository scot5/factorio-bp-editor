/**
 * Agent types shared by the main process (AgentService) and the renderer (chat UI).
 * See docs/spec/07-agent-acp.md. These are compact, app-owned shapes: the main
 * process converts ACP messages into them, so the renderer never depends on the
 * ACP SDK.
 */

/** Lifecycle of the agent process. */
export type AgentState =
  | 'stopped' // no process (initial state, or after Stop)
  | 'starting' // process spawned, `initialize` in flight
  | 'ready' // initialized; prompts can be sent
  | 'error' // failed to start, exited, or not logged in

export interface AgentStatus {
  state: AgentState
  /** Agent name and version from `initialize`, when it reports them. */
  agent?: { name: string; version?: string; title?: string }
  /** Error text when `state` is `error`. */
  message?: string
  /** The last part of the agent's stderr, shown when the process fails. */
  stderrTail?: string
  /** True when the agent said it is not logged in (ACP `auth_required`). */
  authRequired?: boolean
}

/** Tool call progress, as ACP reports it. */
export type AgentToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

/** One streamed piece of a prompt turn (from ACP `session/update`). */
export type AgentUpdate =
  | { kind: 'message'; text: string }
  | { kind: 'user-message'; text: string }
  | { kind: 'thought'; text: string }
  | {
      kind: 'tool-call'
      id: string
      title: string
      status: AgentToolStatus
      /** ACP tool kind (`read`, `edit`, `fetch`, …). */
      toolKind?: string
      /** The call's input as compact JSON, truncated. */
      input?: string
      /** Text output so far, truncated. */
      output?: string
    }
  | {
      kind: 'tool-call-update'
      id: string
      title?: string
      status?: AgentToolStatus
      input?: string
      output?: string
    }
  | { kind: 'plan'; entries: AgentPlanEntry[] }

export interface AgentPlanEntry {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  priority: 'high' | 'medium' | 'low'
}

/** Why a prompt turn ended (ACP `StopReason`). */
export type AgentStopReason =
  'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled'

/** A choice offered by an ACP permission request. */
export interface AgentPermissionOption {
  id: string
  name: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
}

/** An agent tool call that waits for the user's answer. */
export interface AgentPermissionRequest {
  requestId: string
  docId: string
  title: string
  toolKind?: string
  input?: string
  options: AgentPermissionOption[]
}

/** Events pushed from main to the renderer. */
export type AgentEvent =
  | { type: 'status'; status: AgentStatus }
  | { type: 'update'; docId: string; update: AgentUpdate }
  | { type: 'permission'; request: AgentPermissionRequest }
  /** A permission request was answered or dropped (cancel, stop, process exit). */
  | { type: 'permission-closed'; requestId: string }
  | { type: 'turn-end'; docId: string; stopReason: AgentStopReason }
  /** The prompt failed (agent error, process exit). */
  | { type: 'turn-error'; docId: string; message: string }
  /** The document's session started or its config options changed (model, effort). */
  | { type: 'session'; docId: string; sessionId: string; options: AgentConfigOption[] }

/** A blueprint tool call forwarded from the MCP server to the renderer (07 § Blueprint tools). */
export interface AgentToolCall {
  callId: string
  docId: string
  tool: string
  args: unknown
}

/** The user's agent settings (07 § Permissions, § Privacy), stored in settings.json. */
export interface AgentPreferences {
  /** `render_snapshot` may send a PNG of the canvas to the agent. Off by default. */
  allowScreenshots: boolean
  /** The agent may search and fetch the web. Off by default. */
  allowWebSearch: boolean
  /** The user has read the privacy notice; the chat stays closed until then. */
  noticeAccepted: boolean
  /** The model to use (a value of the agent's model option, or an alias); `null` = the agent's default. */
  model: string | null
  /** The reasoning level (a value of the agent's effort option); `null` = the agent's default. */
  effort: string | null
}

export const DEFAULT_AGENT_PREFERENCES: AgentPreferences = {
  allowScreenshots: false,
  allowWebSearch: false,
  noticeAccepted: false,
  model: null,
  effort: null
}

const BOOLEAN_PREFERENCES = ['allowScreenshots', 'allowWebSearch', 'noticeAccepted'] as const
/** Preferences that name a session config value. */
export const CHOICE_PREFERENCES = ['model', 'effort'] as const
export type AgentChoice = (typeof CHOICE_PREFERENCES)[number]

/** Longest config value id kept from untrusted input. */
export const MAX_AGENT_CHOICE_LENGTH = 200

/** Keeps the well-formed fields of untrusted preferences (settings file or renderer). */
export function sanitizeAgentPreferences(value: unknown): Partial<AgentPreferences> {
  if (!value || typeof value !== 'object') return {}
  const record = value as Record<string, unknown>
  const out: Partial<AgentPreferences> = {}
  for (const key of BOOLEAN_PREFERENCES) {
    const v = record[key]
    if (typeof v === 'boolean') out[key] = v
  }
  for (const key of CHOICE_PREFERENCES) {
    const v = record[key]
    if (v === null) out[key] = null
    else if (typeof v === 'string' && v.length > 0 && v.length <= MAX_AGENT_CHOICE_LENGTH) {
      out[key] = v
    }
  }
  return out
}

/** One value of a session config option. */
export interface AgentConfigChoice {
  value: string
  name: string
  description?: string
}

/**
 * A select-type ACP session config option (`configOptions` of `session/new`),
 * such as the model or the reasoning effort. Groups are flattened; boolean
 * options are left out.
 */
export interface AgentConfigOption {
  id: string
  name: string
  /** ACP category: `model`, `thought_level`, `mode`, … */
  category?: string
  currentValue: string
  choices: AgentConfigChoice[]
}

/** Claude Code tools that reach the web; available only when the user allows web search. */
export const WEB_TOOLS = ['WebSearch', 'WebFetch'] as const

/** Claude Code's name pattern for every tool of the blueprint MCP server. */
export const BLUEPRINT_TOOLS_PATTERN = 'mcp__factorio-blueprint__*'

/**
 * `_meta` for Claude Code's `session/new` (07 § Session setup): no built-in
 * tools (no shell, files or subagents; the web tools only when allowed), none
 * of the user's own Claude Code settings, CLAUDE.md, plugins or MCP servers,
 * and the blueprint tools allowed without asking. The agent works through the
 * blueprint tools only.
 */
export function claudeSessionMeta(allowWebSearch: boolean): Record<string, unknown> {
  return {
    claudeCode: {
      options: {
        tools: allowWebSearch ? [...WEB_TOOLS] : [],
        allowedTools: [BLUEPRINT_TOOLS_PATTERN],
        settingSources: [],
        strictMcpConfig: true
      }
    }
  }
}

/** Limits on renderer input, checked in the main process. */
export const MAX_AGENT_DOC_ID_LENGTH = 64
export const MAX_AGENT_PROMPT_LENGTH = 100_000

/** Longest tool input or output text kept in an update. */
export const MAX_AGENT_PREVIEW_LENGTH = 2_000

/** Shortens text for previews, marking the cut with an ellipsis. */
export function truncatePreview(text: string, max = MAX_AGENT_PREVIEW_LENGTH): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** True for a document id the main process accepts from the renderer. */
export function isAgentDocId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_AGENT_DOC_ID_LENGTH
}

/** True for prompt text the main process accepts from the renderer. */
export function isAgentPromptText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_AGENT_PROMPT_LENGTH
}
