import { describe, expect, it } from 'vitest'
import {
  claudeSessionMeta,
  DEFAULT_AGENT_PREFERENCES,
  MAX_AGENT_CHOICE_LENGTH,
  MAX_AGENT_DOC_ID_LENGTH,
  sanitizeAgentPreferences,
  MAX_AGENT_PROMPT_LENGTH,
  isAgentDocId,
  isAgentPromptText,
  truncatePreview
} from './types'

describe('truncatePreview', () => {
  it('keeps short text', () => {
    expect(truncatePreview('abc', 5)).toBe('abc')
    expect(truncatePreview('abcde', 5)).toBe('abcde')
  })

  it('cuts long text to the limit with an ellipsis', () => {
    const out = truncatePreview('abcdefgh', 5)
    expect(out).toBe('abcd…')
    expect(out).toHaveLength(5)
  })
})

describe('renderer input checks', () => {
  it('accepts document ids within the limit', () => {
    expect(isAgentDocId('doc-1')).toBe(true)
    expect(isAgentDocId('x'.repeat(MAX_AGENT_DOC_ID_LENGTH))).toBe(true)
  })

  it('rejects empty, long and non-string ids', () => {
    expect(isAgentDocId('')).toBe(false)
    expect(isAgentDocId('x'.repeat(MAX_AGENT_DOC_ID_LENGTH + 1))).toBe(false)
    expect(isAgentDocId(3)).toBe(false)
    expect(isAgentDocId(undefined)).toBe(false)
  })

  it('checks prompt text', () => {
    expect(isAgentPromptText('hi')).toBe(true)
    expect(isAgentPromptText('')).toBe(false)
    expect(isAgentPromptText('x'.repeat(MAX_AGENT_PROMPT_LENGTH + 1))).toBe(false)
    expect(isAgentPromptText({ text: 'hi' })).toBe(false)
  })
})

describe('agent preferences', () => {
  it('default to off', () => {
    expect(DEFAULT_AGENT_PREFERENCES).toEqual({
      allowScreenshots: false,
      allowWebSearch: false,
      noticeAccepted: false,
      model: null,
      effort: null
    })
  })

  it('keep only boolean fields', () => {
    expect(sanitizeAgentPreferences(null)).toEqual({})
    expect(
      sanitizeAgentPreferences({ allowScreenshots: true, allowWebSearch: 'yes', command: 'x' })
    ).toEqual({ allowScreenshots: true })
  })

  it('keep model and effort as short strings or null', () => {
    expect(sanitizeAgentPreferences({ model: 'opus', effort: null })).toEqual({
      model: 'opus',
      effort: null
    })
    expect(
      sanitizeAgentPreferences({
        model: '',
        effort: 'x'.repeat(MAX_AGENT_CHOICE_LENGTH + 1)
      })
    ).toEqual({})
    expect(sanitizeAgentPreferences({ model: 3, effort: true })).toEqual({})
    expect(sanitizeAgentPreferences({ effort: 'x'.repeat(MAX_AGENT_CHOICE_LENGTH) })).toEqual({
      effort: 'x'.repeat(MAX_AGENT_CHOICE_LENGTH)
    })
  })
})

describe('claudeSessionMeta', () => {
  it('gives Claude Code no built-in tools and none of the user settings', () => {
    expect(claudeSessionMeta(false)).toEqual({
      claudeCode: {
        options: {
          tools: [],
          allowedTools: ['mcp__factorio-blueprint__*'],
          settingSources: [],
          strictMcpConfig: true
        }
      }
    })
  })

  it('adds only the web tools when web search is allowed', () => {
    expect(claudeSessionMeta(true)).toEqual({
      claudeCode: {
        options: {
          tools: ['WebSearch', 'WebFetch'],
          allowedTools: ['mcp__factorio-blueprint__*'],
          settingSources: [],
          strictMcpConfig: true
        }
      }
    })
  })
})
