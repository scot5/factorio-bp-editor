import { useAssets } from '../store/assets'
import type { Draft, Place } from '../sim/breakpoint-draft'
import { SignalField } from './FormParts'
import { SELECT } from './form-styles'

/**
 * Where a breakpoint or watch reads (docs/spec/09-circuit-debugger.md
 * § Breakpoints, § Watches): a place of the entity and a signal, or all of
 * them.
 */

export type SignalMode = readonly [Draft['signalMode'], string]

/** Places of an entity; combinators have separate output networks on connectors 3 and 4. */
function placesOf(combinator: boolean): [Place, string][] {
  const nets: [Place, string][] = combinator
    ? [
        ['net-1', 'red input network'],
        ['net-2', 'green input network'],
        ['net-3', 'red output network'],
        ['net-4', 'green output network']
      ]
    : [
        ['net-1', 'red network'],
        ['net-2', 'green network']
      ]
  return [
    ['output', 'output'],
    ['input', 'input (red + green)'],
    ['input-red', 'red input'],
    ['input-green', 'green input'],
    ...nets
  ]
}

export function SignalAtFields({
  draft: d,
  set,
  combinator,
  modes,
  testId
}: Readonly<{
  draft: Draft
  set(change: Partial<Draft>): void
  combinator: boolean
  modes: readonly SignalMode[]
  testId: string
}>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  return (
    <>
      <label className="flex items-center gap-1.5">
        <span className="w-14 text-ink-muted">On</span>
        <select
          className={SELECT}
          value={d.place}
          onChange={(e) => set({ place: e.target.value as Place })}
          data-testid={`${testId}-place`}
        >
          {placesOf(combinator).map(([p, label]) => (
            <option key={p} value={p}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="w-14 text-ink-muted">Signal</span>
        {modes.length > 1 && (
          <select
            className={SELECT}
            value={d.signalMode}
            onChange={(e) => set({ signalMode: e.target.value as Draft['signalMode'] })}
            data-testid={`${testId}-signal-mode`}
          >
            {modes.map(([mode, label]) => (
              <option key={mode} value={mode}>
                {label}
              </option>
            ))}
          </select>
        )}
        {d.signalMode === 'signal' && (
          <SignalField
            db={db}
            value={d.signal}
            onPick={(s) => set({ signal: s ? { ...s, type: s.type ?? 'item' } : undefined })}
            placeholder="Pick a signal"
            testId={`${testId}-signal`}
          />
        )}
      </div>
    </>
  )
}
