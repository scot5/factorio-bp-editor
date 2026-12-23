import { describe, expect, it } from 'vitest'
import {
  AGENT_INSTRUCTIONS,
  buildPrompt,
  contextBlock,
  nameCounts,
  withInstructions
} from './context'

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

  it('says what the editor knows: variant, instances, parameters', () => {
    const block = contextBlock({
      title: 'Grid',
      kind: 'blueprint',
      selection: [],
      variantOf: 'Unloader',
      instances: ['Iron unloader', 'Coal loader', 'Iron unloader'],
      parameters: { id: 2, number: 1 }
    })
    expect(block.split('\n').slice(2, 5)).toEqual([
      'Variant of "Unloader": the layout comes from the base; you can propose its parameters, entity settings, exclusions, label, description and icons (get_guide variants).',
      'Sub-blueprints: 3 instances ("Iron unloader" ×2, "Coal loader" ×1); their entities are locked; move, turn, update or delete whole instances with the instance ops (get_guide sub-blueprints).',
      'Parameters: 3 (2 id, 1 number) (get_guide parameters).'
    ])
    const plain = contextBlock({
      title: 't',
      kind: 'blueprint',
      selection: [],
      instances: [],
      parameters: { id: 0, number: 0 }
    })
    expect(plain).not.toMatch(/Variant|Sub-blueprints|Parameters/)
    expect(
      contextBlock({ title: 't', kind: 'blueprint', selection: [], instances: ['A'] })
    ).toContain('Sub-blueprints: 1 instance ("A" ×1)')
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

  it('puts the context block before the text, without the instructions', () => {
    const prompt = buildPrompt('Explain', ctx)
    expect(prompt.startsWith('Document: "t"')).toBe(true)
    expect(prompt.endsWith('\n\nExplain')).toBe(true)
    expect(prompt).not.toContain(AGENT_INSTRUCTIONS)
  })

  it('puts the instructions first for an agent without a system prompt', () => {
    const first = withInstructions(buildPrompt('Explain', ctx))
    expect(first.startsWith(`${AGENT_INSTRUCTIONS}\n\nDocument: "t"`)).toBe(true)
  })

  it('explains coordinates and directions', () => {
    expect(AGENT_INSTRUCTIONS).toMatch(/0 north, 4 east, 8 south, 12 west/)
    expect(AGENT_INSTRUCTIONS).toMatch(/proposals/)
    expect(AGENT_INSTRUCTIONS).toMatch(/no shell, files or code execution/)
    expect(AGENT_INSTRUCTIONS).toMatch(/detail "full"/)
    expect(AGENT_INSTRUCTIONS).toMatch(/get_guide/)
    expect(AGENT_INSTRUCTIONS).toMatch(/- belts: /)
  })
})
