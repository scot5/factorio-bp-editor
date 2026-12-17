import { describe, expect, it } from 'vitest'
import {
  FALLBACK_CHOICES,
  choicesFor,
  configChange,
  currentChoiceName,
  findChoiceOption,
  leavePlanMode
} from './session-config'
import type { AgentConfigOption } from './types'

const model: AgentConfigOption = {
  id: 'model',
  name: 'Model',
  category: 'model',
  currentValue: 'default',
  choices: [
    { value: 'default', name: 'Default (recommended)' },
    { value: 'sonnet', name: 'Sonnet' },
    { value: 'opus', name: 'Opus' }
  ]
}

const effort: AgentConfigOption = {
  id: 'reasoning',
  name: 'Effort',
  category: 'thought_level',
  currentValue: 'medium',
  choices: [
    { value: 'low', name: 'Low' },
    { value: 'medium', name: 'Medium' },
    { value: 'max', name: 'Max' }
  ]
}

describe('findChoiceOption', () => {
  it('finds options by category', () => {
    expect(findChoiceOption([effort, model], 'model')).toBe(model)
    expect(findChoiceOption([effort, model], 'effort')).toBe(effort)
  })

  it('falls back to the Claude Code ids when there is no category', () => {
    const plain: AgentConfigOption = {
      id: 'effort',
      name: 'Effort',
      currentValue: 'low',
      choices: []
    }
    expect(findChoiceOption([plain], 'effort')).toBe(plain)
    expect(findChoiceOption([plain], 'model')).toBeUndefined()
  })
})

describe('choicesFor', () => {
  it('offers the reported values', () => {
    expect(choicesFor([model, effort], 'effort')).toBe(effort.choices)
  })

  it('falls back to the family aliases before a session reports options', () => {
    expect(choicesFor(undefined, 'model')).toBe(FALLBACK_CHOICES.model)
    expect(choicesFor([], 'effort')).toBe(FALLBACK_CHOICES.effort)
    expect(FALLBACK_CHOICES.model.map((c) => c.value)).toEqual(['haiku', 'sonnet', 'opus'])
  })
})

describe('currentChoiceName', () => {
  it('names the current value, or shows the raw value', () => {
    expect(currentChoiceName(model)).toBe('Default (recommended)')
    expect(currentChoiceName({ ...model, currentValue: 'claude-x' })).toBe('claude-x')
  })
})

describe('configChange', () => {
  it('sets a listed value that differs from the current one', () => {
    expect(configChange([model, effort], 'model', 'opus')).toEqual({
      configId: 'model',
      value: 'opus'
    })
    expect(configChange([model, effort], 'effort', 'max')).toEqual({
      configId: 'reasoning',
      value: 'max'
    })
  })

  it('sends nothing for the agent default, the current value or an unlisted one', () => {
    expect(configChange([model], 'model', null)).toBeNull()
    expect(configChange([model], 'model', 'default')).toBeNull()
    expect(configChange([model], 'model', 'haiku')).toBeNull()
    expect(configChange([model], 'effort', 'low')).toBeNull()
  })
})

describe('leavePlanMode', () => {
  const mode = (currentValue: string, values = ['default', 'plan']): AgentConfigOption => ({
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    currentValue,
    choices: values.map((value) => ({ value, name: value }))
  })

  it('switches plan mode to default', () => {
    expect(leavePlanMode([model, mode('plan')])).toEqual({ configId: 'mode', value: 'default' })
  })

  it('leaves other modes, a missing option and a mode list without default alone', () => {
    expect(leavePlanMode([mode('auto', ['default', 'auto', 'plan'])])).toBeNull()
    expect(leavePlanMode([model])).toBeNull()
    expect(leavePlanMode([mode('plan', ['plan', 'auto'])])).toBeNull()
  })
})
