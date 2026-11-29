import { describe, expect, it } from 'vitest'
import type { AgentToolCall } from '@core/agent'
import { ToolBridge, isToolResult } from './tool-bridge'

describe('ToolBridge', () => {
  it('sends the call and resolves with the renderer’s answer', async () => {
    const sent: AgentToolCall[] = []
    const bridge = new ToolBridge((call) => sent.push(call) > 0)
    const pending = bridge.call('doc-1', 'get_selection', {})
    expect(sent).toEqual([{ callId: 'tool-1', docId: 'doc-1', tool: 'get_selection', args: {} }])
    expect(bridge.resolve('tool-1', { ok: true, data: [1] })).toBe(true)
    await expect(pending).resolves.toEqual({ ok: true, data: [1] })
    expect(bridge.resolve('tool-1', { ok: true, data: [2] })).toBe(false) // already answered
  })

  it('fails at once when no window can take the call', async () => {
    const bridge = new ToolBridge(() => false)
    await expect(bridge.call('doc', 'x', {})).resolves.toMatchObject({
      ok: false,
      code: 'no-document'
    })
  })

  it('times out', async () => {
    const bridge = new ToolBridge(() => true, 20)
    await expect(bridge.call('doc', 'x', {})).resolves.toMatchObject({ ok: false, code: 'timeout' })
    expect(bridge.resolve('tool-1', { ok: true, data: 1 })).toBe(false) // too late
  })

  it('replaces malformed answers with an internal error', async () => {
    const bridge = new ToolBridge(() => true)
    const pending = bridge.call('doc', 'x', {})
    bridge.resolve('tool-1', { ok: 'yes' })
    await expect(pending).resolves.toMatchObject({ ok: false, code: 'internal' })
  })
})

describe('isToolResult', () => {
  it('checks the shape', () => {
    expect(isToolResult({ ok: true, data: null })).toBe(true)
    expect(isToolResult({ ok: true })).toBe(false)
    expect(isToolResult({ ok: true, data: 1, image: { data: 'AA', mimeType: 'image/png' } })).toBe(
      true
    )
    expect(isToolResult({ ok: true, data: 1, image: { data: 'AA', mimeType: 'text/html' } })).toBe(
      false
    )
    expect(isToolResult({ ok: false, code: 'x', message: 'y' })).toBe(true)
    expect(isToolResult({ ok: false, code: 1, message: 'y' })).toBe(false)
    expect(isToolResult(null)).toBe(false)
    expect(isToolResult('ok')).toBe(false)
  })
})
