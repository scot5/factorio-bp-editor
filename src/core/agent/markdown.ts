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
// One whitespace character, then the rest; callers trim the captured text.
// (`\s+(.*)` would backtrack super-linearly on long runs of spaces.)
const HEADING = /^(#{1,6})\s(.*)$/
const BULLET = /^\s*[-*+]\s(.*)$/
const NUMBERED = /^\s*\d+[.)]\s(.*)$/
const QUOTE = /^\s*>\s?(.*)$/

/** A block read from `lines` at `start`, and the index of the line after it. */
type BlockRead = { block: Block; next: number }

export function parseMarkdown(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let paragraph: string[] = []
  const flush = (): void => {
    if (paragraph.length > 0)
      blocks.push({ type: 'paragraph', children: parseInline(paragraph.join('\n')) })
    paragraph = []
  }

  let i = 0
  while (i < lines.length) {
    const read = readBlock(lines, i)
    if (read) {
      flush()
      blocks.push(read.block)
      i = read.next
      continue
    }
    const line = lines[i]!
    if (line.trim() === '') flush()
    else paragraph.push(line)
    i++
  }
  flush()
  return blocks
}

function readBlock(lines: string[], start: number): BlockRead | null {
  return (
    readFence(lines, start) ??
    readHeading(lines, start) ??
    readList(lines, start) ??
    readQuote(lines, start)
  )
}

/** A fenced code block; an unclosed fence runs to the end. */
function readFence(lines: string[], start: number): BlockRead | null {
  const fence = FENCE.exec(lines[start]!)
  if (!fence) return null
  let end = start + 1
  while (end < lines.length && !FENCE.test(lines[end]!)) end++
  const block: Block = {
    type: 'code',
    lang: (fence[1] ?? '').trim(),
    text: lines.slice(start + 1, end).join('\n')
  }
  return { block, next: end + 1 }
}

function readHeading(lines: string[], start: number): BlockRead | null {
  const heading = HEADING.exec(lines[start]!)
  if (!heading) return null
  const block: Block = {
    type: 'heading',
    level: heading[1]!.length,
    children: parseInline(heading[2]!.trimStart())
  }
  return { block, next: start + 1 }
}

/** Consecutive bullet or numbered items (a list does not mix the two). */
function readList(lines: string[], start: number): BlockRead | null {
  const line = lines[start]!
  const ordered = NUMBERED.test(line)
  if (!ordered && !BULLET.test(line)) return null
  const run = captureRun(lines, start, ordered ? NUMBERED : BULLET)
  const items = run.captures.map((item) => parseInline(item.trimStart()))
  return { block: { type: 'list', ordered, items }, next: run.next }
}

function readQuote(lines: string[], start: number): BlockRead | null {
  if (!QUOTE.test(lines[start]!)) return null
  const run = captureRun(lines, start, QUOTE)
  return {
    block: { type: 'quote', children: parseInline(run.captures.join('\n')) },
    next: run.next
  }
}

/** The first capture of each consecutive line from `start` that matches `pattern`. */
function captureRun(
  lines: string[],
  start: number,
  pattern: RegExp
): { captures: string[]; next: number } {
  const captures: string[] = []
  let next = start
  while (next < lines.length) {
    const match = pattern.exec(lines[next]!)
    if (!match) break
    captures.push(match[1]!)
    next++
  }
  return { captures, next }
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
