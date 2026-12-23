import { describe, expect, it } from 'vitest'
import { AGENT_INSTRUCTIONS } from './context'
import { GUIDE_TOPICS, GUIDES, guideIndex } from './guides'
import { PARAMETER_OPS } from './parameter-ops'
import { runTool, TOOL_DESCRIPTIONS } from './tools'
import { VARIANT_OPS } from './variant-ops'

/** Topic guides (docs/spec/07-agent-acp.md § Guides). */

/** Keeps each guide cheap to read: a guide that grows past this should be split. */
const MAX_GUIDE = 6 * 1024

describe('guides', () => {
  it('are listed in the instructions, one line each', () => {
    for (const topic of GUIDE_TOPICS) {
      expect(AGENT_INSTRUCTIONS).toContain(`- ${topic}: ${GUIDES[topic].summary}`)
    }
    expect(guideIndex().split('\n')).toHaveLength(GUIDE_TOPICS.length)
  })

  it('are short markdown with a heading', () => {
    for (const topic of GUIDE_TOPICS) {
      const { body, summary } = GUIDES[topic]
      expect(body.length).toBeLessThanOrEqual(MAX_GUIDE)
      expect(body).toMatch(/^# \S/)
      expect(summary.length).toBeLessThanOrEqual(100)
      expect(summary).not.toContain('\n')
    }
  })

  it('write no game numbers: facts come from lookup_prototype (03)', () => {
    for (const topic of GUIDE_TOPICS) {
      const body = GUIDES[topic].body
      expect(body).not.toMatch(/\d\s*(items?\s*\/\s*s\b|items? per second|\/s\b)/i)
      expect(body).not.toMatch(/max_distance (is|of) \d/i)
      expect(body).not.toMatch(/\d+\s*(kW|MW|GW|kJ|MJ)\b/)
    }
  })

  it('only name tools that exist', () => {
    const names = new Set(Object.keys(TOOL_DESCRIPTIONS))
    for (const topic of GUIDE_TOPICS) {
      for (const [, tool] of GUIDES[topic].body.matchAll(
        /\b((?:get|query|lookup|propose|sim)_[a-z_]+)/g
      )) {
        expect(names, `${topic} names ${tool}`).toContain(tool)
      }
    }
  })

  it('parameters explains every parameter op and how to check the result', () => {
    const { body } = GUIDES.parameters
    for (const { shape } of PARAMETER_OPS) expect(body).toContain(`${shape.op.value} {`)
    expect(body).toContain('propose_edits')
    expect(body).toContain('get_parameters draft: true')
  })

  it('variants explains every variant op, what needs the base, and the numbering', () => {
    const { body } = GUIDES.variants
    for (const { shape } of VARIANT_OPS) expect(body).toContain(`${shape.op.value} {`)
    for (const op of ['set_parameter {', 'clear_parameter {', 'delete {', 'set_property'])
      expect(body).toContain(op)
    expect(body).toContain('propose_edits')
    expect(body).toContain('Open base')
    expect(body).toContain('from before that call')
    expect(body).not.toMatch(/write tools are refused/i)
  })

  it('name only guide topics that exist', () => {
    const texts = GUIDE_TOPICS.map((t) => GUIDES[t].body)
    for (const text of texts) {
      for (const [, topic] of text.matchAll(/get_guide ([a-z-]+)/g)) {
        expect(GUIDE_TOPICS).toContain(topic)
      }
    }
  })
})

describe('get_guide', () => {
  it('returns the guide of a topic, without a document', async () => {
    const result = await runTool('get_guide', { topic: 'belts' }, {} as never)
    expect(result).toEqual({
      ok: true,
      data: { topic: 'belts', title: 'Belts', guide: GUIDES.belts.body }
    })
  })

  it('refuses an unknown topic', async () => {
    const result = await runTool('get_guide', { topic: 'spaghetti' }, {} as never)
    expect(result).toMatchObject({ ok: false, code: 'invalid-input' })
  })
})
