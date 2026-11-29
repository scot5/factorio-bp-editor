import { z } from 'zod'
import { abandon, type Transcript } from './transcript'

/**
 * The agent chat of a library entry on disk (docs/spec/08-library.md § Agent
 * chat): the current transcript, the archived chats and the ACP session id to
 * resume. Read back with Zod, since the file is untrusted.
 */

export const CHAT_FILE_VERSION = 1
/** Items kept per transcript and chats kept in the history (the oldest go first). */
export const MAX_CHAT_ITEMS = 5_000
export const MAX_ARCHIVED_CHATS = 50
const MAX_TEXT = 1_000_000

export interface SavedChat {
  id: number
  title: string
  endedAt: number
  transcript: Transcript
}

export interface ChatFile {
  version: typeof CHAT_FILE_VERSION
  /** The ACP session of the current chat, to resume with `session/resume`. */
  sessionId?: string
  transcript: Transcript
  history: SavedChat[]
}

const id = z.int().nonnegative()
const text = z.string().max(MAX_TEXT)
const short = z.string().max(10_000)

const ItemSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), id, text }),
  z.object({ kind: z.literal('agent'), id, text }),
  z.object({ kind: z.literal('thought'), id, text }),
  z.object({
    kind: z.literal('tool'),
    id,
    toolId: short,
    title: short,
    status: z.enum(['pending', 'in_progress', 'completed', 'failed']),
    toolKind: short.optional(),
    input: text.optional(),
    output: text.optional()
  }),
  z.object({
    kind: z.literal('plan'),
    id,
    entries: z
      .array(
        z.object({
          content: short,
          status: z.enum(['pending', 'in_progress', 'completed']),
          priority: z.enum(['high', 'medium', 'low'])
        })
      )
      .max(200)
  }),
  z.object({
    kind: z.literal('permission'),
    id,
    request: z.object({
      requestId: short,
      docId: short,
      title: short,
      toolKind: short.optional(),
      input: text.optional(),
      options: z
        .array(
          z.object({
            id: short,
            name: short,
            kind: z.enum(['allow_once', 'allow_always', 'reject_once', 'reject_always'])
          })
        )
        .max(20)
    }),
    answer: short.nullable().optional(),
    closed: z.boolean()
  }),
  z.object({ kind: z.literal('error'), id, text }),
  z.object({
    kind: z.literal('stop'),
    id,
    reason: z.enum(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled'])
  })
])

const TranscriptSchema = z.object({
  items: z.array(ItemSchema).max(MAX_CHAT_ITEMS),
  busy: z.boolean(),
  nextId: z.int().positive()
})

const FileSchema = z.object({
  version: z.literal(CHAT_FILE_VERSION),
  sessionId: z.string().min(1).max(200).optional(),
  transcript: TranscriptSchema,
  history: z
    .array(z.object({ id, title: short, endedAt: z.number(), transcript: TranscriptSchema }))
    .max(MAX_ARCHIVED_CHATS)
})

/** A transcript as stored: no turn running, nothing answerable, the newest items only. */
function stored(t: Transcript): Transcript {
  const done = abandon(t)
  return { ...done, items: done.items.slice(-MAX_CHAT_ITEMS) }
}

/** The file for a document's chat. */
export function chatFile(
  transcript: Transcript,
  history: readonly SavedChat[],
  sessionId: string | undefined
): ChatFile {
  return {
    version: CHAT_FILE_VERSION,
    ...(sessionId ? { sessionId } : {}),
    transcript: stored(transcript),
    history: history
      .slice(0, MAX_ARCHIVED_CHATS)
      .map((chat) => ({ ...chat, transcript: stored(chat.transcript) }))
  }
}

/** The chat in a file read from disk, or null when it does not parse. */
export function readChatFile(value: unknown): ChatFile | null {
  const parsed = FileSchema.safeParse(value)
  if (!parsed.success) return null
  const file = parsed.data as ChatFile
  // Restored transcripts never claim a running turn.
  return {
    ...file,
    transcript: { ...file.transcript, busy: false },
    history: file.history.map((c) => ({ ...c, transcript: { ...c.transcript, busy: false } }))
  }
}
