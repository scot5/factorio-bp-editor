import { isJsonObject, type JsonValue } from '@core/codec'
import {
  COMPARATORS,
  comparatorOf,
  SELECTOR_OPERATIONS,
  selectorOperation,
  signalId,
  signalValue,
  type SelectorField
} from '@core/edit'
import { NumberField } from '../components/NumberField'
import { QualitySelect, SignalField, type FormContext } from './FormParts'
import { SELECT } from './form-styles'

/**
 * The selector combinator (docs/spec/05-editing.md § Inspector editing): an
 * operation and its settings, from `SELECTOR_OPERATIONS` in core.
 */

type Settings = Readonly<Record<string, JsonValue | undefined>>

const testKey = (key: string): string => key.replaceAll('_', '-')

export function SelectorRows({
  ctx,
  cb
}: Readonly<{ ctx: FormContext; cb: Settings }>): React.JSX.Element {
  const value = selectorOperation(cb)
  const operation = SELECTOR_OPERATIONS.find((o) => o.value === value)
  return (
    <>
      <dt>Mode</dt>
      <dd>
        <select
          className={SELECT}
          value={value}
          onChange={(event) => ctx.setCb({ operation: event.target.value }, 'Set selector mode')}
          aria-label="Mode"
          data-testid="form-selector-operation"
        >
          {!operation && <option value={value}>{value}</option>}
          {SELECTOR_OPERATIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </dd>
      {operation?.fields.map((field) => (
        <FieldRow key={'key' in field ? field.key : field.kind} ctx={ctx} cb={cb} field={field} />
      ))}
    </>
  )
}

function FieldRow({
  ctx,
  cb,
  field
}: Readonly<{ ctx: FormContext; cb: Settings; field: SelectorField }>): React.JSX.Element {
  return (
    <>
      <dt>{field.label}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-1">
        <FieldInput ctx={ctx} cb={cb} field={field} />
      </dd>
    </>
  )
}

function FieldInput({
  ctx,
  cb,
  field
}: Readonly<{ ctx: FormContext; cb: Settings; field: SelectorField }>): React.JSX.Element {
  switch (field.kind) {
    case 'signal':
      return (
        <SignalField
          db={ctx.db}
          value={signalValue(cb[field.key])}
          onPick={(s) => {
            const id = s && signalId(field.quality === false ? { ...s, quality: undefined } : s)
            ctx.setCb({ [field.key]: id }, 'Set signal')
          }}
          testId={`form-selector-${testKey(field.key)}`}
        />
      )
    case 'bool': {
      const v = cb[field.key]
      const on = typeof v === 'boolean' ? v : field.default
      return (
        <select
          className={SELECT}
          value={on ? 'on' : 'off'}
          onChange={(event) => {
            const next = event.target.value === 'on'
            ctx.setCb(
              { [field.key]: next === field.default ? undefined : next },
              `Set ${field.label.toLowerCase()}`
            )
          }}
          aria-label={field.label}
          data-testid={`form-selector-${testKey(field.key)}`}
        >
          <option value="on">{field.labels[0]}</option>
          <option value="off">{field.labels[1]}</option>
        </select>
      )
    }
    case 'number': {
      const v = cb[field.key]
      return (
        <NumberField
          value={typeof v === 'number' ? v : undefined}
          min={field.min}
          placeholder={String(field.default)}
          onCommit={(n) =>
            ctx.setCb(
              { [field.key]: n === field.default ? undefined : n },
              `Set ${field.label.toLowerCase()}`
            )
          }
          testId={`form-selector-${testKey(field.key)}`}
        />
      )
    }
    case 'index':
      return <IndexInput ctx={ctx} cb={cb} />
    case 'quality-filter':
      return <QualityFilterInput ctx={ctx} cb={cb} />
    case 'quality-source':
      return <QualitySourceInput ctx={ctx} cb={cb} />
  }
}

/** `index_signal`, else `index_constant` (0 is the default and removed). */
function IndexInput({ ctx, cb }: Readonly<{ ctx: FormContext; cb: Settings }>): React.JSX.Element {
  const signal = signalValue(cb['index_signal'])
  const constant = cb['index_constant']
  return (
    <>
      {(ctx.db || signal) && (
        <SignalField
          db={ctx.db}
          value={signal}
          onPick={(s) =>
            ctx.setCb(
              s
                ? { index_signal: signalId(s), index_constant: undefined }
                : { index_signal: undefined },
              'Set index'
            )
          }
          placeholder="Constant"
          testId="form-selector-index-signal"
        />
      )}
      {!signal && (
        <NumberField
          value={typeof constant === 'number' ? constant : undefined}
          placeholder="0"
          onCommit={(n) => ctx.setCb({ index_constant: n || undefined }, 'Set index')}
          testId="form-selector-index-constant"
        />
      )}
    </>
  )
}

/** `quality_filter: { quality, comparator }`. */
function QualityFilterInput({
  ctx,
  cb
}: Readonly<{ ctx: FormContext; cb: Settings }>): React.JSX.Element {
  const raw = cb['quality_filter']
  const filter = isJsonObject(raw) ? raw : {}
  const quality = typeof filter['quality'] === 'string' ? filter['quality'] : undefined
  const save = (q: string | undefined, comparator: string): void =>
    ctx.setCb(
      { quality_filter: { ...(q ? { quality: q } : {}), comparator } },
      'Set quality filter'
    )
  const comparator = comparatorOf(raw)
  return (
    <>
      <select
        className={SELECT}
        value={comparator}
        onChange={(event) => save(quality, event.target.value)}
        aria-label="Comparator"
        data-testid="form-selector-quality-comparator"
      >
        {COMPARATORS.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
      <QualitySelect
        db={ctx.db}
        value={quality}
        onChange={(q) => save(q, comparator)}
        testId="form-selector-quality"
      />
    </>
  )
}

/** A fixed quality (`quality_source_static`) or one read from a signal (`quality_source_signal`). */
function QualitySourceInput({
  ctx,
  cb
}: Readonly<{ ctx: FormContext; cb: Settings }>): React.JSX.Element {
  const fromSignal = cb['select_quality_from_signal'] === true
  const fixed = cb['quality_source_static']
  const fixedName =
    isJsonObject(fixed) && typeof fixed['name'] === 'string' ? fixed['name'] : undefined
  return (
    <>
      <select
        className={SELECT}
        value={fromSignal ? 'signal' : 'fixed'}
        onChange={(event) =>
          ctx.setCb(
            { select_quality_from_signal: event.target.value === 'signal' || undefined },
            'Set quality source'
          )
        }
        aria-label="Quality source"
        data-testid="form-selector-quality-source"
      >
        <option value="fixed">Fixed</option>
        <option value="signal">Signal</option>
      </select>
      {fromSignal ? (
        <SignalField
          db={ctx.db}
          value={signalValue(cb['quality_source_signal'])}
          onPick={(s) =>
            ctx.setCb(
              { quality_source_signal: s ? signalId({ ...s, quality: undefined }) : undefined },
              'Set quality source'
            )
          }
          testId="form-selector-quality-source-signal"
        />
      ) : (
        <QualitySelect
          db={ctx.db}
          value={fixedName}
          onChange={(q) =>
            ctx.setCb(
              { quality_source_static: q === 'normal' ? undefined : { name: q } },
              'Set quality source'
            )
          }
          testId="form-selector-quality-source-static"
        />
      )}
    </>
  )
}
