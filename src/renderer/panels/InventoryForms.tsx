import { useMemo } from 'react'
import type { JsonObject, JsonValue } from '@core/codec'
import {
  freeSlot,
  INFINITY_MODES,
  INFINITY_PIPE_MODES,
  infinityFiltersOf,
  inventoryOf,
  itemChoices,
  withFilter,
  withInfinityFilter,
  withInfinityPipe,
  withInventory,
  withRemoveUnfiltered,
  type InfinityFilterPatch,
  type InfinityPipePatch
} from '@core/edit'
import { NumberField } from '../components/NumberField'
import {
  Check,
  NameField,
  QualitySelect,
  RemoveButton,
  SignalField,
  type FormContext
} from './FormParts'
import { GROUP, SELECT } from './form-styles'

/**
 * Inventory settings (docs/spec/05-editing.md § Inspector editing): wagon
 * slot filters and limit, infinity chest filters, the infinity pipe's fluid.
 */

const MODE_LABELS: Readonly<Record<string, string>> = {
  'at-least': 'At least',
  'at-most': 'At most',
  exactly: 'Exactly',
  add: 'Add',
  remove: 'Remove'
}

function ModeSelect({
  value,
  modes,
  onChange,
  testId
}: Readonly<{
  value: string
  modes: readonly string[]
  onChange(mode: string): void
  testId: string
}>): React.JSX.Element {
  return (
    <select
      className={SELECT}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      aria-label="Mode"
      data-testid={testId}
    >
      {!modes.includes(value) && <option value={value}>{value}</option>}
      {modes.map((m) => (
        <option key={m} value={m}>
          {MODE_LABELS[m] ?? m}
        </option>
      ))}
    </select>
  )
}

/** A cargo wagon's slot filters and limit (`inventory`). */
export function WagonRows({ ctx }: Readonly<{ ctx: FormContext }>): React.JSX.Element | null {
  const { db, entity } = ctx
  const choices = useMemo(() => (db ? itemChoices(db) : []), [db])
  const raw = entity['inventory'] as JsonValue | undefined
  if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw)))
    return null
  const size = db?.entities[entity.name]?.stats?.inventorySize
  const { filters, bar } = inventoryOf(raw)
  const sorted = filters.toSorted((a, b) => a.index - b.index)
  const setFilter = (index: number, item: { name: string; quality?: string } | null): void =>
    ctx.set(
      'inventory',
      withInventory(raw, { filters: withFilter(filters, index, item) }),
      item ? 'Set slot filter' : 'Remove slot filter'
    )
  const next = freeSlot(filters, size)
  return (
    <>
      <dt>Slot limit</dt>
      <dd className="flex items-center gap-1.5">
        <NumberField
          value={bar}
          min={0}
          max={size}
          placeholder="none"
          onCommit={(n) => ctx.set('inventory', withInventory(raw, { bar: n }), 'Set slot limit')}
          testId="form-wagon-bar"
        />
        {size !== undefined && <span className="text-ink-muted">of {size}</span>}
      </dd>
      <dt className="col-span-2">Slot filters</dt>
      <dd className="col-span-2 space-y-1" data-testid="form-wagon-filters">
        {sorted.map((f) => (
          <div key={f.index} className="flex min-w-0 items-center gap-1">
            <span className="w-6 shrink-0 text-right text-ink-muted tabular-nums">{f.index}</span>
            <NameField
              db={db}
              value={f.name}
              quality={f.quality}
              choices={choices}
              onPick={(name) => setFilter(f.index, name ? { name } : null)}
              testId={`form-wagon-filter-${f.index}`}
            />
            {f.name && db && (
              <QualitySelect
                db={db}
                value={f.quality}
                onChange={(quality) => setFilter(f.index, { name: f.name!, quality })}
                testId={`form-wagon-filter-${f.index}-quality`}
              />
            )}
            <RemoveButton
              label="Remove filter"
              onClick={() => setFilter(f.index, null)}
              testId={`form-wagon-filter-${f.index}-remove`}
            />
          </div>
        ))}
        {db && next !== undefined && (
          <NameField
            db={db}
            value={undefined}
            choices={choices}
            onPick={(name) => name && setFilter(next, { name })}
            placeholder={`Filter slot ${next}`}
            testId="form-wagon-filter-add"
          />
        )}
      </dd>
    </>
  )
}

/** Infinity chest (and wagon) filters (`infinity_settings`). */
export function InfinityRows({ ctx }: Readonly<{ ctx: FormContext }>): React.JSX.Element {
  const { db, entity } = ctx
  const choices = useMemo(() => (db ? itemChoices(db) : []), [db])
  const raw = entity['infinity_settings'] as JsonValue | undefined
  const filters = infinityFiltersOf(raw)
  const set = (value: JsonObject | undefined, label: string): void =>
    ctx.set('infinity_settings', value, label)
  const setFilter = (i: number, patch: InfinityFilterPatch | null, label: string): void => {
    const name = patch?.item?.name
    set(
      withInfinityFilter(raw, i, patch, { count: (name && db?.items[name]?.stackSize) || 1 }),
      label
    )
  }
  return (
    <>
      <dd className="col-span-2">
        <Check
          checked={
            typeof raw === 'object' &&
            raw !== null &&
            !Array.isArray(raw) &&
            raw['remove_unfiltered_items'] === true
          }
          label="Remove unfiltered items"
          onChange={(on) => set(withRemoveUnfiltered(raw, on), 'Set remove unfiltered items')}
          testId="form-infinity-remove-unfiltered"
        />
      </dd>
      <dt className="col-span-2">Infinity filters</dt>
      <dd className="col-span-2 space-y-1" data-testid="form-infinity-filters">
        {filters.map((f, i) => {
          const name = typeof f['name'] === 'string' ? f['name'] : undefined
          const quality = typeof f['quality'] === 'string' ? f['quality'] : undefined
          const count = f['count']
          return (
            <div key={typeof f['index'] === 'number' ? f['index'] : `at-${i}`} className={GROUP}>
              <div className="flex min-w-0 items-center gap-1">
                <NameField
                  db={db}
                  value={name}
                  quality={quality}
                  choices={choices}
                  onPick={(n) =>
                    setFilter(
                      i,
                      n ? { item: { name: n, quality } } : null,
                      n ? 'Set filter' : 'Remove filter'
                    )
                  }
                  testId={`form-infinity-filter-${i}`}
                />
                <span className="ml-auto" />
                <RemoveButton
                  label="Remove filter"
                  onClick={() => setFilter(i, null, 'Remove filter')}
                  testId={`form-infinity-filter-${i}-remove`}
                />
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                {name && db && (
                  <QualitySelect
                    db={db}
                    value={quality}
                    onChange={(q) => setFilter(i, { item: { name, quality: q } }, 'Set quality')}
                    testId={`form-infinity-filter-${i}-quality`}
                  />
                )}
                <ModeSelect
                  value={typeof f['mode'] === 'string' ? f['mode'] : 'at-least'}
                  modes={INFINITY_MODES}
                  onChange={(mode) => setFilter(i, { mode }, 'Set filter mode')}
                  testId={`form-infinity-filter-${i}-mode`}
                />
                <NumberField
                  value={typeof count === 'number' ? count : undefined}
                  min={0}
                  placeholder="0"
                  onCommit={(n) => setFilter(i, { count: n ?? 0 }, 'Set filter count')}
                  testId={`form-infinity-filter-${i}-count`}
                />
              </div>
            </div>
          )
        })}
        {db && (
          <NameField
            db={db}
            value={undefined}
            choices={choices}
            onPick={(n) => n && setFilter(filters.length, { item: { name: n } }, 'Add filter')}
            placeholder="Add filter"
            testId="form-infinity-filter-add"
          />
        )}
      </dd>
    </>
  )
}

/** The infinity pipe's fluid, fill, temperature and mode (`infinity_settings`). */
export function InfinityPipeRows({ ctx }: Readonly<{ ctx: FormContext }>): React.JSX.Element {
  const raw = ctx.entity['infinity_settings'] as JsonValue | undefined
  const s = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}
  const fluid = typeof s['name'] === 'string' ? s['name'] : undefined
  const update = (patch: InfinityPipePatch, label: string): void =>
    ctx.set('infinity_settings', withInfinityPipe(raw, patch), label)
  const percentage = s['percentage']
  const temperature = s['temperature']
  return (
    <>
      <dt>Fluid</dt>
      <dd className="flex">
        <SignalField
          db={ctx.db}
          value={fluid ? { type: 'fluid', name: fluid } : undefined}
          only="fluid"
          onPick={(f) => update({ fluid: f ? f.name : null }, f ? 'Set fluid' : 'Remove fluid')}
          placeholder="None"
          testId="form-infinity-pipe-fluid"
        />
      </dd>
      {fluid && (
        <>
          <dt>Mode</dt>
          <dd>
            <ModeSelect
              value={typeof s['mode'] === 'string' ? s['mode'] : 'at-least'}
              modes={INFINITY_PIPE_MODES}
              onChange={(mode) => update({ mode }, 'Set fluid mode')}
              testId="form-infinity-pipe-mode"
            />
          </dd>
          <dt>Fill (%)</dt>
          <dd>
            <NumberField
              value={typeof percentage === 'number' ? percentage * 100 : undefined}
              fraction
              min={0}
              placeholder="100"
              onCommit={(n) => update({ percentage: (n ?? 100) / 100 }, 'Set fluid fill')}
              testId="form-infinity-pipe-percentage"
            />
          </dd>
          <dt>Temperature</dt>
          <dd>
            <NumberField
              value={typeof temperature === 'number' ? temperature : undefined}
              fraction
              placeholder="default"
              onCommit={(n) => update({ temperature: n }, 'Set fluid temperature')}
              testId="form-infinity-pipe-temperature"
            />
          </dd>
        </>
      )}
    </>
  )
}
