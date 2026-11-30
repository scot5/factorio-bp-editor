import { describe, expect, it } from 'vitest'
import {
  addPermission,
  addUserMessage,
  applyUpdate,
  EMPTY_TRANSCRIPT,
  type Transcript
} from './transcript'
import { CHAT_FILE_VERSION, chatFile, readChatFile, MAX_ARCHIVED_CHATS } from './chat-file'

/** A chat with a message, a reply, a tool call and an open permission request, mid-turn. */
function chat(): Transcript {
  let t = addUserMessage(EMPTY_TRANSCRIPT, 'Find bottlenecks')
  t = applyUpdate(t, { kind: 'message', text: 'Looking.' })
  t = applyUpdate(t, { kind: 'tool-call', id: 't1', title: 'get_summary', status: 'completed' })
  return addPermission(t, {
    requestId: 'r1',
    docId: 'doc-1',
    title: 'Write file',
    options: [{ id: 'yes', name: 'Allow', kind: 'allow_once' }]
  })
}

const throughDisk = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

describe('chat files', () => {
  it('store a finished-looking chat: no running turn, nothing answerable', () => {
    const file = chatFile(chat(), [], 'sess-1')
    expect(file.sessionId).toBe('sess-1')
    expect(file.transcript.busy).toBe(false)
    const permission = file.transcript.items.find((i) => i.kind === 'permission')
    expect(permission).toMatchObject({ closed: true })
  })

  it('survive a save and reload, with the archived chats', () => {
    const archived = { id: 1, title: 'Older', endedAt: 5, transcript: chat() }
    const file = chatFile(chat(), [archived], undefined)
    const back = readChatFile(throughDisk(file))!
    expect(back).toEqual(file)
    expect(back).not.toHaveProperty('sessionId')
  })

  it('keep at most the newest archived chats', () => {
    const many = Array.from({ length: MAX_ARCHIVED_CHATS + 5 }, (_, i) => ({
      id: i,
      title: String(i),
      endedAt: i,
      transcript: EMPTY_TRANSCRIPT
    }))
    expect(chatFile(EMPTY_TRANSCRIPT, many, undefined).history).toHaveLength(MAX_ARCHIVED_CHATS)
  })

  it('refuse anything malformed, and never restore a running turn', () => {
    const good = throughDisk(chatFile(chat(), [], 'sess')) as { transcript: Transcript }
    expect(readChatFile({ ...good, version: 2 })).toBeNull()
    const evil = structuredClone(good)
    ;(evil.transcript.items as unknown[]).push({ kind: 'html', id: 9, text: '<script>' })
    expect(readChatFile(evil)).toBeNull()
    const busy = { ...good, transcript: { ...good.transcript, busy: true } }
    expect(readChatFile(busy)?.transcript.busy).toBe(false)
    expect(readChatFile(null)).toBeNull()
    expect(CHAT_FILE_VERSION).toBe(1)
  })
})
