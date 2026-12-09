import type { EntityRef } from '@core/sim'
import type { WireHover } from '../canvas/BlueprintCanvas'
import { netRef, useDebug } from '../store/debug'
import { SignalRow } from './DebugProbe'

/**
 * Debug mode: hovering a circuit wire shows its network's signals
 * (docs/spec/09-circuit-debugger.md § Probe).
 */
export function DebugWireTooltip({
  docId,
  hover
}: Readonly<{ docId: string | undefined; hover: WireHover | null }>): React.JSX.Element | null {
  const session = useDebug((s) => (docId ? s.sessions[docId] : undefined))
  if (!hover || session?.hoverNet == null) return null
  const net = session.compiled?.networks[session.hoverNet]
  if (!net) return null
  const ref = netRef(net)
  const values = session.frame?.nets.find(
    (n) => n.ref.connector === ref.connector && sameEntity(n.ref.entity, ref.entity)
  )?.values
  return (
    <div
      className="pointer-events-none absolute z-10 rounded border border-edge bg-panel/95 px-2 py-1 text-[11px] shadow-lg"
      style={{ left: hover.screen.x + 14, top: hover.screen.y + 14 }}
      data-testid="wire-tooltip"
    >
      <div className="font-medium text-ink">
        {net.color === 'red' ? 'Red' : 'Green'} network {net.displayId}
      </div>
      <SignalRow label="Signals" values={values ?? []} testId="wire-tooltip-signals" />
    </div>
  )
}

function sameEntity(a: EntityRef, b: EntityRef): boolean {
  return 'entity' in a && 'entity' in b && a.entity === b.entity
}
