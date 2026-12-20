import { describe, expect, it } from 'vitest'
import { BASE_ACTIONS, quickActions } from './quick-actions'

/** Quick actions (docs/spec/07-agent-acp.md § UI). */

describe('quickActions', () => {
  it('keeps the four base actions first, in order', () => {
    expect(quickActions([])).toEqual(BASE_ACTIONS)
    expect(quickActions(['inserter']).map((a) => a.label)).toEqual([
      'Explain this blueprint',
      'Find bottlenecks',
      'Suggest improvements',
      'Explain selection'
    ])
  })

  it('adds actions that fit the selection, each with a prompt that names its tool', () => {
    const extra = quickActions([
      'decider-combinator',
      'splitter',
      'train-stop',
      'transport-belt'
    ]).slice(4)
    expect(extra.map((a) => a.label)).toEqual([
      'Explain this circuit',
      'Check this balancer',
      'Check this station'
    ])
    expect(extra[0]!.prompt).toContain('sim_run')
    expect(extra[1]!.prompt).toContain('check_balancer')
  })
})
