import { isSafeLink, parseMarkdown, type Block, type Inline } from '@core/agent'

/**
 * Renders agent text as a safe Markdown subset (core/agent/markdown.ts): React
 * elements only, never HTML. Only https links open, in the user's browser.
 */
export function Markdown({ text }: Readonly<{ text: string }>): React.JSX.Element {
  return (
    <div className="space-y-1.5 break-words">
      {parseMarkdown(text).map((block, i) => (
        <BlockView key={i} block={block} />
      ))}
    </div>
  )
}

function BlockView({ block }: Readonly<{ block: Block }>): React.JSX.Element {
  switch (block.type) {
    case 'paragraph':
      return (
        <p className="whitespace-pre-wrap">
          <Spans nodes={block.children} />
        </p>
      )
    case 'heading':
      return (
        <p className={block.level <= 2 ? 'font-semibold text-ink' : 'font-medium text-ink'}>
          <Spans nodes={block.children} />
        </p>
      )
    case 'code':
      return (
        <pre className="overflow-x-auto rounded bg-panel-2 p-1.5 font-mono text-[11px] whitespace-pre">
          {block.text}
        </pre>
      )
    case 'list': {
      const items = block.items.map((item, i) => (
        <li key={i}>
          <Spans nodes={item} />
        </li>
      ))
      return block.ordered ? (
        <ol className="list-decimal space-y-0.5 pl-5">{items}</ol>
      ) : (
        <ul className="list-disc space-y-0.5 pl-5">{items}</ul>
      )
    }
    case 'quote':
      return (
        <blockquote className="border-l-2 border-edge pl-2 whitespace-pre-wrap text-ink-muted">
          <Spans nodes={block.children} />
        </blockquote>
      )
  }
}

function Spans({ nodes }: Readonly<{ nodes: Inline[] }>): React.JSX.Element {
  return (
    <>
      {nodes.map((node, i) => (
        <Span key={i} node={node} />
      ))}
    </>
  )
}

function Span({ node }: Readonly<{ node: Inline }>): React.JSX.Element {
  switch (node.type) {
    case 'text':
      return <>{node.text}</>
    case 'code':
      return <code className="rounded bg-panel-2 px-1 font-mono text-[11px]">{node.text}</code>
    case 'bold':
      return (
        <strong className="font-semibold">
          <Spans nodes={node.children} />
        </strong>
      )
    case 'italic':
      return (
        <em>
          <Spans nodes={node.children} />
        </em>
      )
    case 'link':
      return isSafeLink(node.href) ? (
        <a href={node.href} target="_blank" rel="noreferrer" className="text-accent underline">
          <Spans nodes={node.children} />
        </a>
      ) : (
        <Spans nodes={node.children} />
      )
  }
}
