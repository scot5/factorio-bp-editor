import { describe, expect, it } from 'vitest'
import { textKeys } from './keys'

describe('textKeys', () => {
  it('keys repeated texts apart', () => {
    expect(textKeys(['a', 'b', 'a', 'a']).map((k) => k.key)).toEqual(['a', 'b', 'a#1', 'a#2'])
  })
})
