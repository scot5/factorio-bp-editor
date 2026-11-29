import { describe, expect, it } from 'vitest'
import { isSafeLink, parseInline, parseMarkdown } from './markdown'

const text = (t: string): { type: 'text'; text: string } => ({ type: 'text', text: t })

describe('parseMarkdown', () => {
  it('splits paragraphs on blank lines and keeps line breaks inside', () => {
    expect(parseMarkdown('one\ntwo\n\nthree')).toEqual([
      { type: 'paragraph', children: [text('one\ntwo')] },
      { type: 'paragraph', children: [text('three')] }
    ])
  })

  it('reads headings, lists and quotes', () => {
    expect(parseMarkdown('## Title\n- a\n- b\n1. x\n2) y\n> quoted\n> more')).toEqual([
      { type: 'heading', level: 2, children: [text('Title')] },
      { type: 'list', ordered: false, items: [[text('a')], [text('b')]] },
      { type: 'list', ordered: true, items: [[text('x')], [text('y')]] },
      { type: 'quote', children: [text('quoted\nmore')] }
    ])
  })

  it('reads fenced code verbatim, and an unclosed fence while streaming', () => {
    expect(parseMarkdown('```lua\nlocal **x** = 1\n```\nafter')).toEqual([
      { type: 'code', lang: 'lua', text: 'local **x** = 1' },
      { type: 'paragraph', children: [text('after')] }
    ])
    expect(parseMarkdown('```\npartial')).toEqual([{ type: 'code', lang: '', text: 'partial' }])
  })

  it('trims extra spaces after heading and list markers, and stays fast on long runs', () => {
    expect(parseMarkdown('#   Title\n-    a\n3.\t\tb')).toEqual([
      { type: 'heading', level: 1, children: [text('Title')] },
      { type: 'list', ordered: false, items: [[text('a')]] },
      { type: 'list', ordered: true, items: [[text('b')]] }
    ])
    const spaces = ' '.repeat(50_000)
    const started = performance.now()
    parseMarkdown(`#${spaces}x\n-${spaces}\n1.${spaces}!`)
    expect(performance.now() - started).toBeLessThan(1000)
  })

  it('handles CRLF and empty text', () => {
    expect(parseMarkdown('a\r\nb')).toEqual([{ type: 'paragraph', children: [text('a\nb')] }])
    expect(parseMarkdown('')).toEqual([])
  })
})

describe('parseInline', () => {
  it('reads code, bold, italic and links', () => {
    expect(parseInline('use `x` **now** or *later* _maybe_ [docs](https://a.b)')).toEqual([
      text('use '),
      { type: 'code', text: 'x' },
      text(' '),
      { type: 'bold', children: [text('now')] },
      text(' or '),
      { type: 'italic', children: [text('later')] },
      text(' '),
      { type: 'italic', children: [text('maybe')] },
      text(' '),
      { type: 'link', href: 'https://a.b', children: [text('docs')] }
    ])
  })

  it('leaves unmatched markers and HTML as text', () => {
    expect(parseInline('2 * 3 = 6, **open, <b>x</b>')).toEqual([
      text('2 * 3 = 6, **open, <b>x</b>')
    ])
  })

  it('keeps underscores inside words', () => {
    expect(parseInline('{"entity_number":3,"wires_added":0} snake_case_name')).toEqual([
      text('{"entity_number":3,"wires_added":0} snake_case_name')
    ])
    expect(parseInline('an _emphasised_ word')).toEqual([
      text('an '),
      { type: 'italic', children: [text('emphasised')] },
      text(' word')
    ])
  })

  it('nests inline styles', () => {
    expect(parseInline('**a `b`**')).toEqual([
      { type: 'bold', children: [text('a '), { type: 'code', text: 'b' }] }
    ])
  })
})

describe('isSafeLink', () => {
  it('allows only https links', () => {
    expect(isSafeLink('https://wiki.factorio.com')).toBe(true)
    expect(isSafeLink('javascript:alert(1)')).toBe(false)
    expect(isSafeLink('file:///c:/x')).toBe(false)
    expect(isSafeLink('http://x')).toBe(false)
  })
})
