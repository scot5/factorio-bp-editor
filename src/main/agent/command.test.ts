import { existsSync } from 'fs'
import { describe, expect, it } from 'vitest'
import { agentCommand, claudeAdapterEntry, sanitizeAgentSettings } from './command'

describe('agentCommand', () => {
  it('runs the bundled adapter with Electron as Node by default', () => {
    expect(agentCommand({}, '/app/electron', () => '/x/index.js')).toEqual({
      command: '/app/electron',
      args: ['/x/index.js'],
      env: { ELECTRON_RUN_AS_NODE: '1' }
    })
  })

  it('uses a custom command from settings', () => {
    expect(
      agentCommand({ agent: { command: 'my-agent', args: ['--acp'] } }, '/e', () => '/x')
    ).toEqual({ command: 'my-agent', args: ['--acp'] })
  })

  it('finds the installed adapter entry script', () => {
    const entry = claudeAdapterEntry()
    expect(entry).toMatch(/claude-agent-acp[\\/]dist[\\/]index\.js$/)
    expect(existsSync(entry)).toBe(true)
  })
})

describe('sanitizeAgentSettings', () => {
  it('drops malformed values', () => {
    expect(sanitizeAgentSettings(undefined)).toEqual({})
    expect(sanitizeAgentSettings('x')).toEqual({})
    expect(sanitizeAgentSettings({ command: '' })).toEqual({})
    expect(sanitizeAgentSettings({ command: 3 })).toEqual({})
    expect(sanitizeAgentSettings({ command: 'a', args: ['b', 4, 'c'] })).toEqual({
      command: 'a',
      args: ['b', 'c']
    })
    expect(sanitizeAgentSettings({ command: 'a', args: 'b' })).toEqual({ command: 'a', args: [] })
  })
})
