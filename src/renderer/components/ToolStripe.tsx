import clsx from 'clsx'
import type { ReactNode } from 'react'
import { STRIPE_WIDTH, type PanelSide } from '@core/panels'

export interface StripeTool<T extends string> {
  id: T
  label: string
  icon: ReactNode
}

/**
 * The icon stripe on a side's outer edge (docs/spec/04-visualization.md § Side
 * panels), as in IntelliJ: one button per tool window. Clicking a tool opens
 * it; clicking the open one collapses the side to the stripe.
 */
export function ToolStripe<T extends string>({
  side,
  tools,
  open,
  onToggle
}: Readonly<{
  side: PanelSide
  tools: readonly StripeTool<T>[]
  open: T | null
  onToggle(tool: T): void
}>): React.JSX.Element {
  return (
    <nav
      className={clsx(
        'flex shrink-0 flex-col items-center gap-1 bg-panel-2 py-1',
        side === 'left' ? 'border-r border-edge' : 'border-l border-edge'
      )}
      style={{ width: STRIPE_WIDTH }}
      aria-label={side === 'left' ? 'Left tool windows' : 'Right tool windows'}
      data-testid={`stripe-${side}`}
    >
      {tools.map((tool) => {
        const active = tool.id === open
        return (
          <button
            key={tool.id}
            type="button"
            aria-label={tool.label}
            aria-pressed={active}
            title={active ? `${tool.label} (click to hide)` : tool.label}
            className={clsx(
              'grid size-7 place-content-center rounded',
              active
                ? 'bg-accent/20 text-accent'
                : 'text-ink-muted hover:bg-white/10 hover:text-ink'
            )}
            onClick={() => onToggle(tool.id)}
            data-testid={`tab-${tool.id}`}
          >
            {tool.icon}
          </button>
        )
      })}
    </nav>
  )
}
