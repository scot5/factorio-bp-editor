import { describe, expect, it } from 'vitest'
import { blankScenario, nextScenarioName, sameRun } from './debug'

describe('scenario helpers', () => {
  it('treat a new name or description as the same run, anything else not', () => {
    const a = blankScenario('A')
    expect(sameRun(a, { ...a, name: 'B', description: 'x' })).toBe(true)
    expect(sameRun(a, { ...a, seed: 1 })).toBe(false)
    expect(sameRun(a, { ...blankScenario('A') })).toBe(false)
  })

  it('name new scenarios after the first free number', () => {
    const list = [blankScenario('Scenario 2')]
    expect(nextScenarioName(list)).toBe('Scenario 3')
    expect(nextScenarioName([])).toBe('Scenario 1')
  })
})
