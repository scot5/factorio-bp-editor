import { isJsonObject, type JsonObject, type JsonValue } from '@core/codec'
import { COMPARATORS, comparatorOf, signalValue, withCondition } from '@core/edit'
import type { PrototypeDb } from '@core/prototypes'
import { NumberField } from '../components/NumberField'
import { SignalField } from './FormParts'
import { SELECT } from './form-styles'

/** One circuit condition: signal, comparator, then a second signal or a constant. */
export function ConditionEditor({
  db,
  value,
  onChange,
  testId
}: Readonly<{
  db: PrototypeDb | null
  value: JsonValue | undefined
  onChange(condition: JsonObject): void
  testId: string
}>): React.JSX.Element {
  const c = isJsonObject(value) ? value : {}
  const second = signalValue(c['second_signal'])
  const constant = typeof c['constant'] === 'number' ? c['constant'] : undefined
  return (
    <div className="min-w-0 space-y-1" data-testid={testId}>
      <SignalField
        db={db}
        value={signalValue(c['first_signal'])}
        onPick={(s) => onChange(withCondition(value, { first: s ?? null }))}
        placeholder="Signal"
        testId={`${testId}-first`}
      />
      <div className="flex min-w-0 items-center gap-1">
        <select
          className={SELECT}
          value={comparatorOf(value)}
          onChange={(event) => onChange(withCondition(value, { comparator: event.target.value }))}
          aria-label="Comparator"
          data-testid={`${testId}-comparator`}
        >
          {COMPARATORS.map((cmp) => (
            <option key={cmp} value={cmp}>
              {cmp}
            </option>
          ))}
        </select>
        {(db || second) && (
          <SignalField
            db={db}
            value={second}
            onPick={(s) => onChange(withCondition(value, { second: s ?? null }))}
            placeholder="Constant"
            testId={`${testId}-second`}
          />
        )}
        {!second && (
          <NumberField
            value={constant}
            placeholder="0"
            onCommit={(n) => onChange(withCondition(value, { constant: n }))}
            testId={`${testId}-constant`}
          />
        )}
      </div>
    </div>
  )
}
