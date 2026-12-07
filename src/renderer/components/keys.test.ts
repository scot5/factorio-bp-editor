import { describe, expect, it } from 'vitest'
import { textKeys } from './keys'

describe('textKeys', () => {
  it('keys repeated texts apart, even texts that look like a suffixed key', () => {
    const keys = textKeys(['a', 'b', 'a', 'a', 'a#1', '["a",1]']).map((k) => k.key)
    expect(new Set(keys).size).toBe(keys.length)
  })
})
