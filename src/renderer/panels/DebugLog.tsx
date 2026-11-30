import { useLayoutEffect, useRef, useState } from 'react'
import type { LogLine } from '@core/sim'
import { RichText } from '../components/RichText'

/**
 * The tracepoint log (docs/spec/09-circuit-debugger.md § Breakpoints): up to
 * 10,000 lines, so only the rows in view are rendered. It follows new lines
 * while scrolled to the bottom.
 */

const ROW = 20 // px
const HEIGHT = 240 // px
const OVERSCAN = 6

export function DebugLog({ lines }: Readonly<{ lines: readonly LogLine[] }>): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(0)
  const follow = useRef(true)

  useLayoutEffect(() => {
    const el = ref.current
    if (el && follow.current) el.scrollTop = el.scrollHeight
  }, [lines])

  if (lines.length === 0)
    return (
      <p className="m-0 px-3 text-[12px] text-ink-muted" data-testid="debug-log-empty">
        Breakpoints with a log message write here instead of pausing.
      </p>
    )
  const first = Math.max(0, Math.floor(top / ROW) - OVERSCAN)
  const last = Math.min(lines.length, Math.ceil((top + HEIGHT) / ROW) + OVERSCAN)
  return (
    <div
      ref={ref}
      className="mx-1.5 overflow-y-auto font-mono text-[12px]"
      style={{ maxHeight: HEIGHT }}
      onScroll={(e) => {
        const el = e.currentTarget
        setTop(el.scrollTop)
        follow.current = el.scrollTop + el.clientHeight >= el.scrollHeight - ROW
      }}
      data-testid="debug-log"
    >
      <div className="relative" style={{ height: lines.length * ROW }}>
        {lines.slice(first, last).map((line, i) => (
          <div
            key={first + i}
            className="absolute flex w-full items-center gap-2 px-1.5 whitespace-nowrap"
            style={{ top: (first + i) * ROW, height: ROW }}
            data-testid="debug-log-line"
          >
            <span className="w-14 shrink-0 text-right text-ink-muted tabular-nums">
              {line.tick}
            </span>
            <RichText text={line.text} className="min-w-0 truncate font-sans" />
          </div>
        ))}
      </div>
    </div>
  )
}
