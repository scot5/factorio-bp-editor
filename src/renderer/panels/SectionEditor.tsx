import { isJsonObject, type JsonObject } from '@core/codec'
import {
  signalValue,
  withSectionActive,
  withSectionFilter,
  withSectionKey,
  type NewFilterDefaults,
  type SectionFilterPatch
} from '@core/edit'
import { displayName, type PrototypeDb } from '@core/prototypes'
import { EditableText } from '../components/EditableText'
import { NumberField } from '../components/NumberField'
import { QualitySelect, RemoveButton, SignalField } from './FormParts'
import { GROUP, SELECT } from './form-styles'

/**
 * One `LogisticSection` (docs/spec/05-editing.md § Inspector editing): a
 * constant combinator's signals, or logistic requests when `requests` is set
 * (items only, with a maximum and, on space platform hubs, a planet).
 */

export interface RequestOptions {
  /** Planets to import from (space platform hubs), else undefined. */
  planets?: readonly string[]
  /** What a new request gets besides its item. */
  defaults(item: string): NewFilterDefaults
}

export function SectionEditor({
  db,
  section,
  onChange,
  requests,
  testId
}: Readonly<{
  db: PrototypeDb | null
  section: JsonObject
  onChange(section: JsonObject | null, label: string): void
  requests?: RequestOptions
  testId: string
}>): React.JSX.Element {
  const filters = Array.isArray(section['filters']) ? section['filters'].filter(isJsonObject) : []
  const group = typeof section['group'] === 'string' ? section['group'] : ''
  const multiplier = section['multiplier']
  const setFilter = (i: number, f: SectionFilterPatch | null, label: string): void =>
    onChange(
      withSectionFilter(section, i, f, f?.signal ? requests?.defaults(f.signal.name) : undefined),
      label
    )
  return (
    <div className={GROUP} data-testid={testId}>
      <div className="flex min-w-0 items-center gap-1">
        <input
          type="checkbox"
          checked={section['active'] !== false}
          onChange={(event) =>
            onChange(withSectionActive(section, event.target.checked), 'Switch section')
          }
          aria-label="Active"
          title="Active"
          data-testid={`${testId}-active`}
        />
        <div className="min-w-0 flex-1">
          <EditableText
            value={group}
            placeholder="No group"
            onCommit={(text) => onChange(withSectionKey(section, 'group', text), 'Set group')}
            testId={`${testId}-group`}
          />
        </div>
        <span className="text-ink-muted">×</span>
        <NumberField
          value={typeof multiplier === 'number' ? multiplier : undefined}
          fraction
          min={0}
          width="w-12"
          placeholder="1"
          onCommit={(n) => onChange(withSectionKey(section, 'multiplier', n), 'Set multiplier')}
          testId={`${testId}-multiplier`}
        />
        <RemoveButton
          label="Remove section"
          onClick={() => onChange(null, 'Remove section')}
          testId={`${testId}-remove`}
        />
      </div>
      {filters.map((f, fi) => (
        <FilterRow
          key={typeof f['index'] === 'number' ? f['index'] : `at-${fi}`}
          db={db}
          filter={f}
          requests={requests}
          onChange={(patch, label) => setFilter(fi, patch, label)}
          testId={`${testId}-filter-${fi}`}
        />
      ))}
      {db && (
        <SignalField
          db={db}
          value={undefined}
          only={requests ? 'item' : undefined}
          onPick={(s) =>
            s && setFilter(filters.length, { signal: s }, requests ? 'Add request' : 'Add signal')
          }
          placeholder={requests ? 'Add request' : 'Add signal'}
          testId={`${testId}-add`}
        />
      )}
    </div>
  )
}

function FilterRow({
  db,
  filter,
  requests,
  onChange,
  testId
}: Readonly<{
  db: PrototypeDb | null
  filter: JsonObject
  requests: RequestOptions | undefined
  onChange(patch: SectionFilterPatch | null, label: string): void
  testId: string
}>): React.JSX.Element {
  const signal = signalValue(filter)
  const what = requests ? 'request' : 'signal'
  const count = filter['count']
  const quality = signal && db && (
    <QualitySelect
      db={db}
      value={signal.quality}
      onChange={(q) => onChange({ signal: { ...signal, quality: q } }, 'Set quality')}
      testId={`${testId}-quality`}
    />
  )
  const remove = (
    <RemoveButton
      label={`Remove ${what}`}
      onClick={() => onChange(null, `Remove ${what}`)}
      testId={`${testId}-remove`}
    />
  )
  const picker = (
    <SignalField
      db={db}
      value={signal}
      only={requests ? 'item' : undefined}
      onPick={(s) => onChange(s ? { signal: s } : null, s ? `Set ${what}` : `Remove ${what}`)}
      testId={testId}
    />
  )
  const countField = (
    <NumberField
      value={typeof count === 'number' ? count : undefined}
      min={requests ? 0 : undefined}
      width={requests ? 'w-14' : undefined}
      placeholder="0"
      onCommit={(n) => onChange({ count: n ?? 0 }, `Set ${what} count`)}
      testId={`${testId}-count`}
    />
  )
  if (!requests)
    return (
      <div className="flex min-w-0 items-center gap-1">
        {picker}
        {quality}
        {countField}
        {remove}
      </div>
    )
  const max = filter['max_count']
  const from = typeof filter['import_from'] === 'string' ? filter['import_from'] : ''
  return (
    <div className="space-y-1 border-t border-edge/40 pt-1">
      <div className="flex min-w-0 items-center gap-1">
        {picker}
        {requests.planets && (
          <select
            className={`${SELECT} w-24 shrink-0`}
            value={from}
            onChange={(event) => onChange({ importFrom: event.target.value }, 'Set import planet')}
            aria-label="Import from"
            title="Import from"
            data-testid={`${testId}-import`}
          >
            {!requests.planets.includes(from) && <option value={from}>{from || 'Any'}</option>}
            {requests.planets.map((p) => (
              <option key={p} value={p}>
                {displayName(db, 'space-location', p)}
              </option>
            ))}
          </select>
        )}
        {remove}
      </div>
      <div className="flex min-w-0 items-center gap-1">
        {signal && db && (
          <QualitySelect
            db={db}
            value={signal.quality}
            onChange={(q) => onChange({ signal: { ...signal, quality: q } }, 'Set quality')}
            testId={`${testId}-quality`}
          />
        )}
        {countField}
        <span className="text-ink-muted" title="Minimum to maximum">
          –
        </span>
        <NumberField
          value={typeof max === 'number' ? max : undefined}
          min={0}
          width="w-14"
          placeholder="∞"
          onCommit={(n) => onChange({ maxCount: n }, 'Set request maximum')}
          testId={`${testId}-max`}
        />
      </div>
    </div>
  )
}
