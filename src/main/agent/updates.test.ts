import { describe, expect, it } from 'vitest'
import { MAX_AGENT_PREVIEW_LENGTH } from '@core/agent'
import {
  contentText,
  jsonPreview,
  toAgentUpdate,
  toConfigOptions,
  toPermissionOptions
} from './updates'

describe('toAgentUpdate', () => {
  it('converts message, user message and thought chunks', () => {
    const content = { type: 'text' as const, text: 'hi' }
    expect(toAgentUpdate({ sessionUpdate: 'agent_message_chunk', content })).toEqual({
      kind: 'message',
      text: 'hi'
    })
    expect(toAgentUpdate({ sessionUpdate: 'user_message_chunk', content })).toEqual({
      kind: 'user-message',
      text: 'hi'
    })
    expect(toAgentUpdate({ sessionUpdate: 'agent_thought_chunk', content })).toEqual({
      kind: 'thought',
      text: 'hi'
    })
  })

  it('defaults a new tool call to pending and drops absent fields', () => {
    expect(toAgentUpdate({ sessionUpdate: 'tool_call', toolCallId: 'a', title: 'T' })).toEqual({
      kind: 'tool-call',
      id: 'a',
      title: 'T',
      status: 'pending'
    })
  })

  it('previews tool output from content, falling back to raw output', () => {
    expect(
      toAgentUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'a',
        content: [
          { type: 'content', content: { type: 'text', text: 'line 1' } },
          { type: 'diff', path: '/x/a.txt', newText: 'new' },
          { type: 'terminal', terminalId: 't' }
        ]
      })
    ).toEqual({ kind: 'tool-call-update', id: 'a', output: 'line 1\n[diff /x/a.txt]\n[terminal]' })
    expect(
      toAgentUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'a', rawOutput: { n: 1 } })
    ).toEqual({ kind: 'tool-call-update', id: 'a', output: '{"n":1}' })
  })

  it('keeps plan entries', () => {
    expect(
      toAgentUpdate({
        sessionUpdate: 'plan',
        entries: [{ content: 'x', status: 'completed', priority: 'low', _meta: { a: 1 } }]
      })
    ).toEqual({ kind: 'plan', entries: [{ content: 'x', status: 'completed', priority: 'low' }] })
  })

  it('ignores updates the app does not show', () => {
    expect(
      toAgentUpdate({ sessionUpdate: 'current_mode_update', currentModeId: 'default' })
    ).toBeNull()
  })
})

describe('contentText', () => {
  it('describes non-text blocks', () => {
    expect(contentText({ type: 'image', data: '', mimeType: 'image/png' })).toBe('[image]')
    expect(contentText({ type: 'resource_link', name: 'a', uri: 'file:///a' })).toBe(
      '[a](file:///a)'
    )
    expect(contentText({ type: 'resource', resource: { uri: 'u', text: 'body' } })).toBe('body')
    expect(contentText({ type: 'resource', resource: { uri: 'u', blob: 'AA==' } })).toBe(
      '[resource u]'
    )
  })
})

describe('jsonPreview', () => {
  it('returns undefined for absent values and keeps strings', () => {
    expect(jsonPreview(undefined)).toBeUndefined()
    expect(jsonPreview(null)).toBeUndefined()
    expect(jsonPreview('plain')).toBe('plain')
  })

  it('truncates long JSON and survives cycles', () => {
    expect(jsonPreview({ a: 'x'.repeat(5000) })).toHaveLength(MAX_AGENT_PREVIEW_LENGTH)
    const cyclic: Record<string, unknown> = {}
    cyclic['self'] = cyclic
    expect(jsonPreview(cyclic)).toBeUndefined()
  })
})

describe('toPermissionOptions', () => {
  it('renames optionId to id', () => {
    expect(
      toPermissionOptions([{ optionId: 'o', name: 'Allow', kind: 'allow_always', _meta: null }])
    ).toEqual([{ id: 'o', name: 'Allow', kind: 'allow_always' }])
  })
})

describe('toConfigOptions', () => {
  it('keeps select options, flattens groups and drops booleans', () => {
    expect(
      toConfigOptions([
        {
          type: 'select',
          id: 'model',
          name: 'Model',
          category: 'model',
          currentValue: 'sonnet',
          options: [
            { value: 'sonnet', name: 'Sonnet', description: 'Fast' },
            { value: 'opus', name: 'Opus', description: null }
          ]
        },
        {
          type: 'select',
          id: 'effort',
          name: 'Effort',
          currentValue: 'low',
          options: [{ group: 'g', name: 'Levels', options: [{ value: 'low', name: 'Low' }] }]
        },
        { type: 'boolean', id: 'fast', name: 'Fast mode', currentValue: false }
      ])
    ).toEqual([
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        currentValue: 'sonnet',
        choices: [
          { value: 'sonnet', name: 'Sonnet', description: 'Fast' },
          { value: 'opus', name: 'Opus' }
        ]
      },
      {
        id: 'effort',
        name: 'Effort',
        currentValue: 'low',
        choices: [{ value: 'low', name: 'Low' }]
      }
    ])
  })

  it('treats missing options as none', () => {
    expect(toConfigOptions(undefined)).toEqual([])
    expect(toConfigOptions(null)).toEqual([])
  })
})
