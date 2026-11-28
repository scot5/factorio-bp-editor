import type * as acp from '@agentclientprotocol/sdk'
import { truncatePreview, type AgentPermissionOption, type AgentUpdate } from '@core/agent'

/** Converts an ACP `session/update` into the app's compact shape; `null` for updates the app ignores. */
export function toAgentUpdate(update: acp.SessionUpdate): AgentUpdate | null {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk':
      return { kind: 'message', text: contentText(update.content) }
    case 'user_message_chunk':
      return { kind: 'user-message', text: contentText(update.content) }
    case 'agent_thought_chunk':
      return { kind: 'thought', text: contentText(update.content) }
    case 'tool_call':
      return withoutUndefined({
        kind: 'tool-call' as const,
        id: update.toolCallId,
        title: update.title,
        status: update.status ?? 'pending',
        toolKind: update.kind,
        input: jsonPreview(update.rawInput),
        output: toolOutput(update.content, update.rawOutput)
      })
    case 'tool_call_update':
      return withoutUndefined({
        kind: 'tool-call-update' as const,
        id: update.toolCallId,
        title: update.title ?? undefined,
        status: update.status ?? undefined,
        input: jsonPreview(update.rawInput),
        output: toolOutput(update.content ?? undefined, update.rawOutput)
      })
    case 'plan':
      return {
        kind: 'plan',
        entries: update.entries.map(({ content, status, priority }) => ({
          content,
          status,
          priority
        }))
      }
    default:
      return null
  }
}

/** The permission choices of an ACP request in the app's shape. */
export function toPermissionOptions(options: acp.PermissionOption[]): AgentPermissionOption[] {
  return options.map(({ optionId, name, kind }) => ({ id: optionId, name, kind }))
}

/** Text of one content block; non-text blocks become a short placeholder. */
export function contentText(block: acp.ContentBlock): string {
  switch (block.type) {
    case 'text':
      return block.text
    case 'resource_link':
      return `[${block.name}](${block.uri})`
    case 'resource':
      return 'text' in block.resource ? block.resource.text : `[resource ${block.resource.uri}]`
    default:
      return `[${block.type}]`
  }
}

/** Compact JSON of a tool's raw input or output, truncated; `undefined` when absent. */
export function jsonPreview(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') return truncatePreview(value)
  try {
    return truncatePreview(JSON.stringify(value))
  } catch {
    return undefined // cyclic or otherwise unserialisable
  }
}

function toolOutput(
  content: acp.ToolCallContent[] | undefined,
  rawOutput: unknown
): string | undefined {
  const parts: string[] = []
  for (const item of content ?? []) {
    if (item.type === 'content') parts.push(contentText(item.content))
    else if (item.type === 'diff') parts.push(`[diff ${item.path}]`)
    else parts.push(`[${item.type}]`)
  }
  if (parts.length > 0) return truncatePreview(parts.join('\n'))
  return jsonPreview(rawOutput)
}

function withoutUndefined<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) {
    if (value[key] === undefined) delete value[key]
  }
  return value
}
