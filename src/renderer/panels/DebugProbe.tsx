import type { SignalId, SignalValue } from '@core/sim'
import { Icon } from '../components/Icon'
import type { EntityStateView } from '../sim/protocol'
import { useDebug } from '../store/debug'

/** Signals shown per row before "+N". */
const MAX_SIGNALS = 24

const ICON_KIND: Readonly<Record<string, string>> = { virtual: 'virtual-signal' }

function SignalChip({ signal, count }: Readonly<SignalValue>): React.JSX.Element {
  return (
    <span className="inline-flex items-center gap-0.5" data-testid="probe-signal">
      <Icon
        kind={ICON_KIND[signal.type] ?? signal.type}
        name={signal.name}
        quality={signal.quality}
        size={16}
      />
      <span className="tabular-nums">{count.toLocaleString('en')}</span>
    </span>
  )
}

export function SignalRow({
  label,
  values,
  testId
}: Readonly<{ label: string; values: readonly SignalValue[]; testId: string }>): React.JSX.Element {
  return (
    <div className="flex items-start gap-2" data-testid={testId}>
      <span className="w-12 shrink-0 text-ink-muted">{label}</span>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        {values.length === 0 && <span className="text-ink-muted">–</span>}
        {values.slice(0, MAX_SIGNALS).map((v) => (
          <SignalChip key={`${v.signal.type}:${v.signal.name}:${v.signal.quality ?? ''}`} {...v} />
        ))}
        {values.length > MAX_SIGNALS && (
          <span className="text-ink-muted">+{values.length - MAX_SIGNALS}</span>
        )}
      </span>
    </div>
  )
}

const FLAGS: readonly [keyof EntityStateView, string, string][] = [
  ['enabled', 'enabled', 'disabled'],
  ['logistic', 'logistic condition met', 'logistic condition not met'],
  ['on', 'lit', 'off'],
  ['closed', 'closed', 'open'],
  ['gateOpen', 'opens the gate', 'gate closed'],
  ['playing', 'playing', 'silent'],
  ['harvest', 'harvests', 'does not harvest'],
  ['plant', 'plants', 'does not plant']
]

function StateSignal({
  label,
  signal
}: Readonly<{ label: string; signal: SignalId }>): React.JSX.Element {
  return (
    <span className="inline-flex items-center gap-1">
      {label}
      <Icon kind={ICON_KIND[signal.type] ?? signal.type} name={signal.name} size={16} />
    </span>
  )
}

/** The entity state as short phrases: "enabled", "lit", "recipe [icon]"… */
function StateLine({ state }: Readonly<{ state: EntityStateView }>): React.JSX.Element | null {
  const parts: React.ReactNode[] = []
  for (const [key, yes, no] of FLAGS) {
    const v = state[key]
    if (typeof v === 'boolean') parts.push(<span key={key}>{v ? yes : no}</span>)
  }
  if (state.message !== undefined)
    parts.push(<span key="message">message {state.message + 1}</span>)
  if (state.stackSize !== undefined)
    parts.push(<span key="stack">hand size {state.stackSize}</span>)
  if (state.pitch !== undefined) parts.push(<span key="pitch">pitch {state.pitch}</span>)
  if (state.recipe) parts.push(<StateSignal key="recipe" label="recipe" signal={state.recipe} />)
  if (state.filter) parts.push(<StateSignal key="filter" label="filter" signal={state.filter} />)
  if (state.colorSignal)
    parts.push(<StateSignal key="color" label="colour" signal={state.colorSignal} />)
  if (parts.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-x-2" data-testid="probe-state">
      {parts}
    </div>
  )
}

/**
 * An entity's live signals in debug mode (09 § Canvas in debug mode, Probe):
 * its red input, green input and output, and its state. Subscribes to the
 * debug store itself, so only this updates on each frame.
 */
export function DebugProbe({
  docId,
  entity
}: Readonly<{ docId: string; entity: number }>): React.JSX.Element {
  const frame = useDebug((s) => s.sessions[docId]?.entities.get(entity))
  if (!frame)
    return (
      <p className="m-0 text-ink-muted" data-testid="probe-none">
        Not simulated: no circuit settings or wires.
      </p>
    )
  return (
    <div className="flex flex-col gap-0.5" data-testid="probe">
      <SignalRow label="Red" values={frame.red} testId="probe-red" />
      <SignalRow label="Green" values={frame.green} testId="probe-green" />
      <SignalRow label="Output" values={frame.output} testId="probe-output" />
      {frame.state && <StateLine state={frame.state} />}
    </div>
  )
}
