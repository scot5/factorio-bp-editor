import { describe, expect, it } from 'vitest'
import {
  EMPTY_TRANSCRIPT,
  abandon,
  addPermission,
  addUserMessage,
  applyUpdate,
  closePermission,
  endTurn,
  failTurn,
  openPermissions,
  type Transcript
} from './transcript'
import type { AgentPermissionRequest } from './types'

const request: AgentPermissionRequest = {
  requestId: 'p1',
  docId: 'doc',
  title: 'Fetch',
  options: [{ id: 'allow', name: 'Allow', kind: 'allow_once' }]
}

function kinds(t: Transcript): string[] {
  return t.items.map((i) => i.kind)
}

describe('transcript', () => {
  it('starts a turn on a user message and counts prompts', () => {
    const t = addUserMessage(EMPTY_TRANSCRIPT, 'hi')
    expect(t.items).toEqual([{ kind: 'user', id: 1, text: 'hi' }])
    expect(t.busy).toBe(true)
    expect(t.prompts).toBe(1)
    expect(EMPTY_TRANSCRIPT.items).toEqual([]) // immutable
  })

  it('joins consecutive message and thought chunks', () => {
    let t = addUserMessage(EMPTY_TRANSCRIPT, 'hi')
    t = applyUpdate(t, { kind: 'thought', text: 'hm' })
    t = applyUpdate(t, { kind: 'thought', text: 'm' })
    t = applyUpdate(t, { kind: 'message', text: 'Hel' })
    t = applyUpdate(t, { kind: 'message', text: 'lo' })
    t = applyUpdate(t, { kind: 'user-message', text: 'ignored' })
    expect(t.items.slice(1)).toEqual([
      { kind: 'thought', id: 2, text: 'hmm' },
      { kind: 'agent', id: 3, text: 'Hello' }
    ])
  })

  it('starts a new message after a tool call', () => {
    let t = applyUpdate(EMPTY_TRANSCRIPT, { kind: 'message', text: 'a' })
    t = applyUpdate(t, { kind: 'tool-call', id: 't', title: 'Read', status: 'pending' })
    t = applyUpdate(t, { kind: 'message', text: 'b' })
    expect(kinds(t)).toEqual(['agent', 'tool', 'agent'])
  })

  it('updates tool cards in place', () => {
    let t = applyUpdate(EMPTY_TRANSCRIPT, {
      kind: 'tool-call',
      id: 't',
      title: 'Query',
      status: 'pending',
      input: '{}'
    })
    t = applyUpdate(t, { kind: 'message', text: 'meanwhile' })
    t = applyUpdate(t, { kind: 'tool-call-update', id: 't', status: 'completed', output: 'ok' })
    expect(t.items[0]).toEqual({
      kind: 'tool',
      id: 1,
      toolId: 't',
      title: 'Query',
      status: 'completed',
      input: '{}',
      output: 'ok'
    })
  })

  it('creates a card for an update without a call', () => {
    const t = applyUpdate(EMPTY_TRANSCRIPT, { kind: 'tool-call-update', id: 'x', status: 'failed' })
    expect(t.items).toEqual([{ kind: 'tool', id: 1, toolId: 'x', title: 'x', status: 'failed' }])
  })

  it('keeps one plan and replaces it', () => {
    let t = applyUpdate(EMPTY_TRANSCRIPT, {
      kind: 'plan',
      entries: [{ content: 'a', status: 'pending', priority: 'low' }]
    })
    t = applyUpdate(t, { kind: 'message', text: 'x' })
    t = applyUpdate(t, {
      kind: 'plan',
      entries: [{ content: 'a', status: 'completed', priority: 'low' }]
    })
    expect(kinds(t)).toEqual(['plan', 'agent'])
    expect(t.items[0]).toMatchObject({ entries: [{ status: 'completed' }] })
  })

  it('tracks permission requests until they close', () => {
    let t = addPermission(EMPTY_TRANSCRIPT, request)
    expect(openPermissions(t)).toEqual([request])
    t = closePermission(t, 'p1', 'allow')
    expect(t.items[0]).toMatchObject({ closed: true, answer: 'allow' })
    expect(openPermissions(t)).toEqual([])
    expect(closePermission(t, 'p1', null)).toBe(t) // already closed
    expect(closePermission(t, 'nope')).toBe(t)
  })

  it('closes a dropped request without an answer', () => {
    const t = closePermission(addPermission(EMPTY_TRANSCRIPT, request), 'p1')
    expect(t.items[0]).toMatchObject({ closed: true })
    expect(t.items[0]).not.toHaveProperty('answer')
  })

  it('ends turns, showing only unusual stop reasons', () => {
    const busy = addUserMessage(EMPTY_TRANSCRIPT, 'hi')
    expect(endTurn(busy, 'end_turn')).toMatchObject({ busy: false, items: busy.items })
    expect(kinds(endTurn(busy, 'cancelled'))).toEqual(['user', 'stop'])
    const failed = failTurn(busy, 'boom')
    expect(failed.busy).toBe(false)
    expect(failed.items.at(-1)).toEqual({ kind: 'error', id: 2, text: 'boom' })
  })

  it('abandons a turn when the agent goes away', () => {
    const t = abandon(addPermission(addUserMessage(EMPTY_TRANSCRIPT, 'hi'), request))
    expect(t.busy).toBe(false)
    expect(openPermissions(t)).toEqual([])
  })
})
