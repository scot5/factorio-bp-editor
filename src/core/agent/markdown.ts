/**
 * A small Markdown subset for agent messages (docs/spec/07-agent-acp.md § UI).
 * It produces a plain tree that the renderer turns into React elements, so
 * agent text is never inserted as HTML. Works on partial text while a message
 * streams: an unclosed code fence runs to the end.
 *
 * Blocks: paragraphs, ATX headings, fenced code, bullet and numbered lists,
 * block quotes. Inline: `code`, **bold**, *italic* / _italic_, [links](url).
 */

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold'; children: Inline[] }
  | { type: 'italic'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] }

export type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'heading'; level: number; children: Inline[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'list'; ordered: boolean; items: Inline[][] }
  | { type: 'quote'; children: Inline[] }

const FENCE = /^\s*```(.*)$/
const HEADING = /^(#{1,6})\s+(.*)$/
const BULLET = /^\s*[-*+]\s+(.*)$/
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/
const QUOTE = /^\s*>\s?(.*)$/

export function parseMarkdown(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let paragraph: string[] = []
  const flush = (): void => {
    if (paragraph.length > 0)
      blocks.push({ type: 'paragraph', children: parseInline(paragraph.join('\n')) })
    paragraph = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fence = FENCE.exec(line)
    if (fence) {
      flush()
      const body: string[] = []
      while (++i < lines.length && !FENCE.test(lines[i]!)) body.push(lines[i]!)
      blocks.push({ type: 'code', lang: (fence[1] ?? '').trim(), text: body.join('\n') })
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      flush()
      blocks.push({
        type: 'heading',
        level: heading[1]!.length,
        children: parseInline(heading[2]!)
      })
      continue
    }
    const listStart = BULLET.exec(line) ?? NUMBERED.exec(line)
    if (listStart) {
      flush()
      const ordered = NUMBERED.test(line)
      const pattern = ordered ? NUMBERED : BULLET
      const items: Inline[][] = []
      for (; i < lines.length; i++) {
        const item = pattern.exec(lines[i]!)
        if (!item) break
        items.push(parseInline(item[1]!))
      }
      i--
      blocks.push({ type: 'list', ordered, items })
      continue
    }
    const quote = QUOTE.exec(line)
    if (quote) {
      flush()
      const body: string[] = []
      for (; i < lines.length; i++) {
        const q = QUOTE.exec(lines[i]!)
        if (!q) break
        body.push(q[1]!)
      }
      i--
      blocks.push({ type: 'quote', children: parseInline(body.join('\n')) })
      continue
    }
    if (line.trim() === '') flush()
    else paragraph.push(line)
  }
  flush()
  return blocks
}

/** Inline spans; unmatched markers stay text. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = []
  let plain = ''
  const emit = (node: Inline): void => {
    if (plain) out.push({ type: 'text', text: plain })
    plain = ''
    out.push(node)
  }
  let i = 0
  while (i < text.length) {
    const rest = text.slice(i)
    const code = /^`([^`]+)`/.exec(rest)
    if (code) {
      emit({ type: 'code', text: code[1]! })
      i += code[0].length
      continue
    }
    const bold = /^\*\*(.+?)\*\*/s.exec(rest)
    if (bold) {
      emit({ type: 'bold', children: parseInline(bold[1]!) })
      i += bold[0].length
      continue
    }
    // `_` never emphasises inside a word (CommonMark), so snake_case names stay intact.
    const italic =
      /^\*(?!\s)(.+?)(?<!\s)\*/s.exec(rest) ??
      (/\w/.test(text[i - 1] ?? '') ? null : /^_(?!\s)(.+?)(?<!\s)_(?!\w)/s.exec(rest))
    if (italic) {
      emit({ type: 'italic', children: parseInline(italic[1]!) })
      i += italic[0].length
      continue
    }
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest)
    if (link) {
      emit({ type: 'link', href: link[2]!, children: parseInline(link[1]!) })
      i += link[0].length
      continue
    }
    plain += text[i]
    i++
  }
  if (plain) out.push({ type: 'text', text: plain })
  return out
}

/** Only web links are clickable; anything else renders as text. */
export function isSafeLink(href: string): boolean {
  return /^https:\/\//i.test(href)
}
