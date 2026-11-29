import { describe, expect, it } from 'vitest'
import { AGENT_INSTRUCTIONS, buildPrompt, contextBlock, nameCounts } from './context'

describe('contextBlock', () => {
  it('matches the spec example', () => {
    expect(
      contextBlock({
        title: 'Green circuits 1.2/s',
        kind: 'blueprint',
        entityCount: 342,
        gameVersion: '2.1.25',
        mods: ['space-age', 'quality', 'elevated-rails'],
        selection: Array(12).fill('assembling-machine-2'),
        warnings: { unpowered: 2, 'invalid-module': 1 }
      })
    ).toBe(
      [
        'Document: "Green circuits 1.2/s" (blueprint, 342 entities, game 2.1.25, mods: space-age, quality, elevated-rails)',
        'Selection: 12 entities (assembling-machine-2 ×12)',
        'Warnings: 3 (2 unpowered, 1 invalid-module)',
        'Use the factorio-blueprint tools to inspect and edit. Do not guess entity data.'
      ].join('\n')
    )
  })

  it('says what is missing', () => {
    expect(
      contextBlock({ title: 'Book', kind: 'blueprint_book', selection: [], warnings: {} })
    ).toBe(
      [
        'Document: "Book" (blueprint book, no game data loaded)',
        'Selection: none',
        'Warnings: none',
        'Use the factorio-blueprint tools to inspect and edit. Do not guess entity data.'
      ].join('\n')
    )
    expect(
      contextBlock({ title: 'x', kind: 'blueprint', entityCount: 1, mods: [], selection: ['a'] })
    ).toContain('(blueprint, 1 entity, no mods)')
  })

  it('adds notes before the closing line', () => {
    const block = contextBlock({
      title: 't',
      kind: 'blueprint',
      selection: [],
      notes: ['Proposal: 3 edits waiting for the user.']
    })
    expect(block.split('\n').slice(-2)).toEqual([
      'Proposal: 3 edits waiting for the user.',
      'Use the factorio-blueprint tools to inspect and edit. Do not guess entity data.'
    ])
  })

  it('quotes titles safely', () => {
    expect(contextBlock({ title: 'say "hi"', kind: 'blueprint', selection: [] })).toMatch(
      /^Document: "say \\"hi\\""/
    )
  })
})

describe('nameCounts', () => {
  it('lists the most frequent names first and cuts long lists', () => {
    expect(nameCounts(['b', 'a', 'b'])).toBe('b ×2, a ×1')
    expect(nameCounts(['a', 'b', 'c'], 2)).toBe('a ×1, b ×1, …')
  })
})

describe('buildPrompt', () => {
  const ctx = { title: 't', kind: 'blueprint' as const, selection: [] }

  it('puts the instructions before the first prompt only', () => {
    const first = buildPrompt('Explain', ctx, true)
    expect(first.startsWith(AGENT_INSTRUCTIONS)).toBe(true)
    expect(first.endsWith('\n\nExplain')).toBe(true)
    const later = buildPrompt('Again', ctx, false)
    expect(later).not.toContain(AGENT_INSTRUCTIONS)
    expect(later.startsWith('Document: "t"')).toBe(true)
  })

  it('explains coordinates and directions', () => {
    expect(AGENT_INSTRUCTIONS).toMatch(/0 north, 4 east, 8 south, 12 west/)
    expect(AGENT_INSTRUCTIONS).toMatch(/proposals/)
  })
})
