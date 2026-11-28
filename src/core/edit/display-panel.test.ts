import { describe, expect, it } from 'vitest'
import type { JsonObject } from '../codec'
import { messagesOf, newMessage, withCondition, withMessage } from '.'

// The display panel of provider_station.txt.
const cb = {
  parameters: [
    {
      condition: {
        first_signal: { type: 'virtual', name: 'signal-V' },
        constant: 2,
        comparator: '>'
      },
      icon: { type: 'virtual', name: 'signal-red' },
      text: 'Outdated'
    }
  ]
}

describe('display panel messages', () => {
  it('reads messages, ignoring anything that is not one', () => {
    expect(messagesOf(cb)).toHaveLength(1)
    expect(messagesOf({ parameters: [1, null, {}] })).toEqual([{}])
    expect(messagesOf(undefined)).toEqual([])
  })

  it('builds a new message in the game order', () => {
    let m: JsonObject = newMessage()
    m = withMessage(m, { text: 'Low' })
    m = withMessage(m, { icon: { type: 'virtual', name: 'signal-red' } })
    m = withMessage(m, {
      condition: withCondition(m['condition'], {
        first: { type: 'virtual', name: 'signal-V' },
        constant: 2,
        comparator: '>'
      })
    })
    expect(m).toEqual({ ...cb.parameters[0], text: 'Low' })
    expect(Object.keys(m)).toEqual(['condition', 'icon', 'text'])
    expect(Object.keys(m['condition'] as JsonObject)).toEqual([
      'first_signal',
      'constant',
      'comparator'
    ])
  })

  it('removes the icon and an empty text', () => {
    const m = cb.parameters[0]!
    expect(withMessage(m, { icon: null, text: '' })).toEqual({ condition: m.condition })
    expect(withMessage(m, { icon: { name: 'iron-plate', quality: 'normal' } })['icon']).toEqual({
      name: 'iron-plate'
    })
  })
})
