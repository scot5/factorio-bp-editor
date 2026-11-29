import { existsSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import {
  agentCommand,
  claudeAdapterEntry,
  sanitizeAgentSettings,
  unpackedClaudeCli
} from './command'

describe('agentCommand', () => {
  it('runs the bundled adapter with Electron as Node by default', () => {
    expect(
      agentCommand(
        {},
        '/app/electron',
        () => '/x/index.js',
        () => undefined
      )
    ).toEqual({
      command: '/app/electron',
      args: ['/x/index.js'],
      env: { ELECTRON_RUN_AS_NODE: '1' }
    })
  })

  it('passes the unpacked Claude Code binary when packaged', () => {
    expect(
      agentCommand(
        {},
        '/e',
        () => '/x',
        () => '/r/claude.exe'
      ).env
    ).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      CLAUDE_CODE_EXECUTABLE: '/r/claude.exe'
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

describe('unpackedClaudeCli', () => {
  const resources = join('C:', 'App', 'resources')
  const binary = process.platform === 'win32' ? 'claude.exe' : 'claude'
  const expected = join(
    resources,
    'app.asar.unpacked',
    'node_modules',
    '@anthropic-ai',
    `claude-agent-sdk-${process.platform}-${process.arch}`,
    binary
  )

  it('finds the binary in app.asar.unpacked when running from app.asar', () => {
    const appDir = join(resources, 'app.asar', 'out', 'main')
    expect(unpackedClaudeCli(appDir, resources, (p) => p === expected)).toBe(expected)
  })

  it('returns undefined when not packaged or not unpacked', () => {
    expect(unpackedClaudeCli(join('C:', 'dev', 'out', 'main'), resources, () => true)).toBe(
      undefined
    )
    expect(unpackedClaudeCli(join(resources, 'app.asar'), undefined, () => true)).toBe(undefined)
    expect(unpackedClaudeCli(join(resources, 'app.asar'), resources, () => false)).toBe(undefined)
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
