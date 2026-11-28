import { isJsonObject, type JsonObject, type JsonValue } from '@core/codec'
import {
  circuitForm,
  COMPARATORS,
  comparatorOf,
  deciderParameters,
  newDeciderCondition,
  newSection,
  OPERATIONS,
  sectionsOf,
  signalChoices,
  signalId,
  signalKey,
  signalOfKey,
  signalValue,
  withArithmetic,
  withCondition,
  withItem,
  withOperand,
  withOutput,
  withSectionActive,
  withSectionFilter,
  withSections,
  type Choice,
  type ConditionSpec,
  type SignalValue,
  type ToggleSpec
} from '@core/edit'
import type { PrototypeDb } from '@core/prototypes'
import { NumberField } from '../components/NumberField'
import { NameField, QualitySelect, type FormContext } from './FormParts'

/**
 * The inspector's circuit network section (docs/spec/05-editing.md § Inspector
 * editing): conditions and switches from the per-type table in core, and
 * forms of their own for decider, arithmetic and constant combinators.
 */

type Settings = Readonly<Record<string, JsonValue | undefined>>

const SELECT = 'rounded border border-edge bg-panel-2 px-1 py-0.5'
const SMALL_BUTTON =
  'rounded border border-edge px-1.5 text-ink-muted hover:border-accent/60 hover:text-ink'

const choiceCache = new WeakMap<PrototypeDb, Choice[]>()

function signalChoicesOf(db: PrototypeDb | null): Choice[] {
  if (!db) return []
  let choices = choiceCache.get(db)
  if (!choices) {
    choices = signalChoices(db)
    choiceCache.set(db, choices)
  }
  return choices
}

const ICON_KIND: Readonly<Record<string, string>> = { virtual: 'virtual-signal' }

export function CircuitSection({ ctx }: Readonly<{ ctx: FormContext }>): React.JSX.Element | null {
  const type = ctx.type ?? ''
  const raw = ctx.entity['control_behavior']
  const cb: Settings = isJsonObject(raw) ? raw : {}
  const spec = circuitForm(type)
  let body: React.JSX.Element | null = null
  if (type === 'decider-combinator') body = <DeciderRows ctx={ctx} cb={cb} />
  else if (type === 'arithmetic-combinator') body = <ArithmeticRows ctx={ctx} cb={cb} />
  else if (type === 'constant-combinator') body = <ConstantRows ctx={ctx} cb={cb} />
  else if (spec)
    body = <SpecRows ctx={ctx} cb={cb} conditions={spec.conditions} toggles={spec.toggles} />
  if (!body) return null
  return (
    <>
      <div className="panel-title mt-2">Circuit network</div>
      <dl className="kv" data-testid="circuit-forms">
        {body}
      </dl>
    </>
  )
}

/** A signal picker; read-only without game data. */
function SignalField({
  ctx,
  value,
  onPick,
  placeholder,
  testId
}: Readonly<{
  ctx: FormContext
  value: SignalValue | undefined
  onPick(signal: SignalValue | undefined): void
  placeholder?: string
  testId: string
}>): React.JSX.Element {
  const type = value?.type ?? 'item'
  return (
    <NameField
      db={ctx.db}
      value={value ? signalKey(value.type, value.name) : undefined}
      kind={ICON_KIND[type] ?? type}
      quality={value?.quality}
      choices={signalChoicesOf(ctx.db)}
      onPick={(key) => onPick(key === undefined ? undefined : signalOfKey(key))}
      placeholder={placeholder}
      testId={testId}
    />
  )
}

function Check({
  checked,
  label,
  onChange,
  testId
}: Readonly<{
  checked: boolean
  label: string
  onChange(checked: boolean): void
  testId: string
}>): React.JSX.Element {
  return (
    <label className="flex items-center gap-1.5">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        data-testid={testId}
      />
      <span>{label}</span>
    </label>
  )
}

const testKey = (key: string): string => key.replaceAll('_', '-')

/** One circuit condition: signal, comparator, then a second signal or a constant. */
function ConditionEditor({
  ctx,
  value,
  onChange,
  testId
}: Readonly<{
  ctx: FormContext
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
        ctx={ctx}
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
        {(ctx.db || second) && (
          <SignalField
            ctx={ctx}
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

/** Switches and conditions from the per-type table (`circuitForm`). */
function SpecRows({
  ctx,
  cb,
  conditions,
  toggles
}: Readonly<{
  ctx: FormContext
  cb: Settings
  conditions: readonly ConditionSpec[]
  toggles: readonly ToggleSpec[]
}>): React.JSX.Element {
  return (
    <>
      {conditions.map((spec) => (
        <ConditionRows key={spec.flag ?? spec.label} ctx={ctx} cb={cb} spec={spec} />
      ))}
      {toggles.map((spec) => (
        <ToggleRows key={spec.flag} ctx={ctx} cb={cb} spec={spec} />
      ))}
    </>
  )
}

function ConditionRows({
  ctx,
  cb,
  spec
}: Readonly<{ ctx: FormContext; cb: Settings; spec: ConditionSpec }>): React.JSX.Element {
  const on = spec.flag === undefined || cb[spec.flag] === true
  return (
    <>
      {spec.flag && (
        <dd className="col-span-2">
          <Check
            checked={on}
            label={spec.label}
            onChange={(checked) =>
              ctx.setCb({ [spec.flag!]: checked || undefined }, `Set ${spec.label.toLowerCase()}`)
            }
            testId={`form-cb-${testKey(spec.flag)}`}
          />
        </dd>
      )}
      {on &&
        spec.fields.map((field) => (
          <ConditionField key={field.key} ctx={ctx} cb={cb} field={field} />
        ))}
    </>
  )
}

function ConditionField({
  ctx,
  cb,
  field
}: Readonly<{
  ctx: FormContext
  cb: Settings
  field: { key: string; label: string }
}>): React.JSX.Element {
  return (
    <>
      <dt className="col-span-2 pl-5">{field.label}</dt>
      <dd className="col-span-2 pl-5">
        <ConditionEditor
          ctx={ctx}
          value={cb[field.key]}
          onChange={(condition) => ctx.setCb({ [field.key]: condition }, 'Set condition')}
          testId={`form-cond-${testKey(field.key)}`}
        />
      </dd>
    </>
  )
}

function ToggleRows({
  ctx,
  cb,
  spec
}: Readonly<{ ctx: FormContext; cb: Settings; spec: ToggleSpec }>): React.JSX.Element {
  const fallback = spec.default ?? false
  const value = cb[spec.flag]
  const on = typeof value === 'boolean' ? value : fallback
  const toggle = (checked: boolean): void => {
    const values: Record<string, JsonValue | undefined> = {
      [spec.flag]: checked === fallback ? undefined : checked
    }
    const defaults = ctx.db?.entities[ctx.entity.name]?.stats?.defaultSignals
    for (const s of checked ? (spec.signals ?? []) : []) {
      const signal = defaults?.[s.default ?? s.key]
      if (signal && signalValue(cb[s.key]) === undefined) values[s.key] = signalId(signal)
    }
    ctx.setCb(values, `Set ${spec.label.toLowerCase()}`)
  }
  return (
    <>
      <dd className="col-span-2">
        <Check
          checked={on}
          label={spec.label}
          onChange={toggle}
          testId={`form-cb-${testKey(spec.flag)}`}
        />
      </dd>
      {on &&
        spec.signals?.map((s) => (
          <SignalRow key={s.key} ctx={ctx} cb={cb} keyName={s.key} label={s.label} />
        ))}
    </>
  )
}

function SignalRow({
  ctx,
  cb,
  keyName,
  label
}: Readonly<{
  ctx: FormContext
  cb: Settings
  keyName: string
  label: string
}>): React.JSX.Element {
  return (
    <>
      <dt className="pl-5">{label}</dt>
      <dd className="flex">
        <SignalField
          ctx={ctx}
          value={signalValue(cb[keyName])}
          onPick={(s) => ctx.setCb({ [keyName]: s ? signalId(s) : undefined }, 'Set signal')}
          testId={`form-cb-${testKey(keyName)}`}
        />
      </dd>
    </>
  )
}

function RemoveButton({
  label,
  onClick,
  testId
}: Readonly<{ label: string; onClick(): void; testId: string }>): React.JSX.Element {
  return (
    <button
      type="button"
      className={SMALL_BUTTON}
      onClick={onClick}
      aria-label={label}
      title={label}
      data-testid={testId}
    >
      ×
    </button>
  )
}

function AddButton({
  label,
  onClick,
  testId
}: Readonly<{ label: string; onClick(): void; testId: string }>): React.JSX.Element {
  return (
    <button type="button" className={SMALL_BUTTON} onClick={onClick} data-testid={testId}>
      + {label}
    </button>
  )
}

function DeciderRows({ ctx, cb }: Readonly<{ ctx: FormContext; cb: Settings }>): React.JSX.Element {
  const p = deciderParameters(cb['decider_conditions'])
  const save = (next: JsonObject, label: string): void =>
    ctx.setCb({ decider_conditions: next }, label)
  const setConditions = (conditions: JsonObject[], label: string): void =>
    save({ ...p, conditions }, label)
  return (
    <>
      <dt className="col-span-2">Conditions</dt>
      <dd className="col-span-2 space-y-1" data-testid="form-decider-conditions">
        {p.conditions.map((c, i) => (
          <div
            key={i} // NOSONAR: decider conditions have no id in the blueprint; the position is their identity
            className="space-y-1 rounded border border-edge/60 p-1"
          >
            <div className="flex items-center gap-1">
              {i > 0 ? (
                <select
                  className={SELECT}
                  value={c['compare_type'] === 'and' ? 'and' : 'or'}
                  onChange={(event) =>
                    setConditions(
                      withItem(
                        p.conditions,
                        i,
                        withCondition(c, {
                          compareType: event.target.value === 'and' ? 'and' : 'or'
                        })
                      ),
                      'Set condition'
                    )
                  }
                  aria-label="Join"
                  data-testid={`form-decider-cond-${i}-join`}
                >
                  <option value="and">AND</option>
                  <option value="or">OR</option>
                </select>
              ) : (
                <span className="text-ink-muted">If</span>
              )}
              <span className="ml-auto" />
              <RemoveButton
                label="Remove condition"
                onClick={() => setConditions(withItem(p.conditions, i, null), 'Remove condition')}
                testId={`form-decider-cond-${i}-remove`}
              />
            </div>
            <ConditionEditor
              ctx={ctx}
              value={c}
              onChange={(next) => setConditions(withItem(p.conditions, i, next), 'Set condition')}
              testId={`form-decider-cond-${i}`}
            />
          </div>
        ))}
        <AddButton
          label="Condition"
          onClick={() =>
            setConditions(
              [...p.conditions, newDeciderCondition(p.conditions.length === 0)],
              'Add condition'
            )
          }
          testId="form-decider-add-condition"
        />
      </dd>
      <OutputList
        ctx={ctx}
        title="Outputs"
        list={p.outputs}
        onChange={(outputs, label) => save({ ...p, outputs }, label)}
        testId="form-decider-out"
      />
      <OutputList
        ctx={ctx}
        title="Else outputs"
        list={p.else_outputs}
        onChange={(else_outputs, label) => save({ ...p, else_outputs }, label)}
        testId="form-decider-else"
      />
    </>
  )
}

function OutputList({
  ctx,
  title,
  list,
  onChange,
  testId
}: Readonly<{
  ctx: FormContext
  title: string
  list: JsonObject[]
  onChange(list: JsonObject[], label: string): void
  testId: string
}>): React.JSX.Element {
  const set = (i: number, output: JsonObject | null): void =>
    onChange(withItem(list, i, output), output ? 'Set output' : 'Remove output')
  return (
    <>
      <dt className="col-span-2">{title}</dt>
      <dd className="col-span-2 space-y-1" data-testid={testId}>
        {list.map((o, i) => {
          const copy = o['copy_count_from_input'] !== false
          return (
            <div
              key={i} // NOSONAR: decider outputs have no id in the blueprint; the position is their identity
              className="flex min-w-0 items-center gap-1"
            >
              <SignalField
                ctx={ctx}
                value={signalValue(o['signal'])}
                onPick={(s) => set(i, s ? withOutput(o, { signal: s }) : null)}
                testId={`${testId}-${i}`}
              />
              <select
                className={SELECT}
                value={copy ? 'input' : 'constant'}
                onChange={(event) =>
                  set(i, withOutput(o, { copyCount: event.target.value === 'input' }))
                }
                aria-label="Output value"
                data-testid={`${testId}-${i}-mode`}
              >
                <option value="input">Input count</option>
                <option value="constant">Constant</option>
              </select>
              {!copy && (
                <NumberField
                  value={typeof o['constant'] === 'number' ? o['constant'] : undefined}
                  placeholder="1"
                  onCommit={(n) => set(i, withOutput(o, { constant: n }))}
                  testId={`${testId}-${i}-constant`}
                />
              )}
              <RemoveButton
                label="Remove output"
                onClick={() => set(i, null)}
                testId={`${testId}-${i}-remove`}
              />
            </div>
          )
        })}
        {ctx.db && (
          <SignalField
            ctx={ctx}
            value={undefined}
            onPick={(s) => s && onChange([...list, withOutput({}, { signal: s })], 'Add output')}
            placeholder="Add output"
            testId={`${testId}-add`}
          />
        )}
      </dd>
    </>
  )
}

function Operand({
  ctx,
  params,
  side,
  save
}: Readonly<{
  ctx: FormContext
  params: JsonObject
  side: 'first' | 'second'
  save(next: JsonObject): void
}>): React.JSX.Element {
  const signal = signalValue(params[`${side}_signal`])
  const constant = params[`${side}_constant`]
  return (
    <div className="flex min-w-0 items-center gap-1">
      {(ctx.db || signal) && (
        <SignalField
          ctx={ctx}
          value={signal}
          onPick={(s) => save(withOperand(params, side, { signal: s ?? null }))}
          placeholder="Constant"
          testId={`form-arith-${side}`}
        />
      )}
      {!signal && (
        <NumberField
          value={typeof constant === 'number' ? constant : undefined}
          placeholder="0"
          onCommit={(n) => save(withOperand(params, side, { constant: n }))}
          testId={`form-arith-${side}-constant`}
        />
      )}
    </div>
  )
}

function ArithmeticRows({
  ctx,
  cb
}: Readonly<{ ctx: FormContext; cb: Settings }>): React.JSX.Element {
  const raw = cb['arithmetic_conditions']
  const params: JsonObject = isJsonObject(raw) ? raw : {}
  const save = (next: JsonObject): void =>
    ctx.setCb({ arithmetic_conditions: next }, 'Set arithmetic')
  const operation = typeof params['operation'] === 'string' ? params['operation'] : '*'
  return (
    <>
      <dt>Input</dt>
      <dd>
        <Operand ctx={ctx} params={params} side="first" save={save} />
      </dd>
      <dt>Operation</dt>
      <dd>
        <select
          className={SELECT}
          value={operation}
          onChange={(event) => save(withArithmetic(params, 'operation', event.target.value))}
          aria-label="Operation"
          data-testid="form-arith-operation"
        >
          {!(OPERATIONS as readonly string[]).includes(operation) && (
            <option value={operation}>{operation}</option>
          )}
          {OPERATIONS.map((op) => (
            <option key={op} value={op}>
              {op}
            </option>
          ))}
        </select>
      </dd>
      <dt>Input</dt>
      <dd>
        <Operand ctx={ctx} params={params} side="second" save={save} />
      </dd>
      <dt>Output</dt>
      <dd className="flex">
        <SignalField
          ctx={ctx}
          value={signalValue(params['output_signal'])}
          onPick={(s) => save(withArithmetic(params, 'output_signal', s ? signalId(s) : undefined))}
          testId="form-arith-output"
        />
      </dd>
    </>
  )
}

function ConstantRows({
  ctx,
  cb
}: Readonly<{ ctx: FormContext; cb: Settings }>): React.JSX.Element {
  const sections = sectionsOf(cb['sections'])
  const save = (next: JsonObject[], label: string): void =>
    ctx.setCb({ sections: withSections(cb['sections'], next) }, label)
  return (
    <>
      <dd className="col-span-2">
        <Check
          checked={cb['is_on'] !== false}
          label="On"
          onChange={(on) => ctx.setCb({ is_on: on ? undefined : false }, 'Switch combinator')}
          testId="form-cc-on"
        />
      </dd>
      <dd className="col-span-2 space-y-1" data-testid="form-cc-sections">
        {sections.map((section, si) => (
          <SectionEditor
            key={typeof section['index'] === 'number' ? section['index'] : `at-${si}`}
            ctx={ctx}
            section={section}
            onChange={(next, label) => save(withItem(sections, si, next), label)}
            testId={`form-cc-section-${si}`}
          />
        ))}
        <AddButton
          label="Section"
          onClick={() => save([...sections, newSection(sections)], 'Add section')}
          testId="form-cc-add-section"
        />
      </dd>
    </>
  )
}

function SectionEditor({
  ctx,
  section,
  onChange,
  testId
}: Readonly<{
  ctx: FormContext
  section: JsonObject
  onChange(section: JsonObject | null, label: string): void
  testId: string
}>): React.JSX.Element {
  const filters = Array.isArray(section['filters']) ? section['filters'].filter(isJsonObject) : []
  const group = typeof section['group'] === 'string' ? section['group'] : undefined
  const setFilter = (i: number, f: Parameters<typeof withSectionFilter>[2], label: string): void =>
    onChange(withSectionFilter(section, i, f), label)
  return (
    <div className="space-y-1 rounded border border-edge/60 p-1" data-testid={testId}>
      <div className="flex min-w-0 items-center gap-1">
        <Check
          checked={section['active'] !== false}
          label={group ?? 'Section'}
          onChange={(on) => onChange(withSectionActive(section, on), 'Switch section')}
          testId={`${testId}-active`}
        />
        <span className="ml-auto" />
        <RemoveButton
          label="Remove section"
          onClick={() => onChange(null, 'Remove section')}
          testId={`${testId}-remove`}
        />
      </div>
      {filters.map((f, fi) => {
        const signal = signalValue(f)
        return (
          <div
            key={typeof f['index'] === 'number' ? f['index'] : `at-${fi}`}
            className="flex min-w-0 items-center gap-1"
          >
            <SignalField
              ctx={ctx}
              value={signal}
              onPick={(s) =>
                setFilter(fi, s ? { signal: s } : null, s ? 'Set signal' : 'Remove signal')
              }
              testId={`${testId}-filter-${fi}`}
            />
            {signal && ctx.db && (
              <QualitySelect
                db={ctx.db}
                value={signal.quality}
                onChange={(quality) =>
                  setFilter(fi, { signal: { ...signal, quality } }, 'Set quality')
                }
                testId={`${testId}-filter-${fi}-quality`}
              />
            )}
            <NumberField
              value={typeof f['count'] === 'number' ? f['count'] : undefined}
              placeholder="0"
              onCommit={(n) => setFilter(fi, { count: n ?? 0 }, 'Set signal count')}
              testId={`${testId}-filter-${fi}-count`}
            />
            <RemoveButton
              label="Remove signal"
              onClick={() => setFilter(fi, null, 'Remove signal')}
              testId={`${testId}-filter-${fi}-remove`}
            />
          </div>
        )
      })}
      {ctx.db && (
        <SignalField
          ctx={ctx}
          value={undefined}
          onPick={(s) => s && setFilter(filters.length, { signal: s }, 'Add signal')}
          placeholder="Add signal"
          testId={`${testId}-add`}
        />
      )}
    </div>
  )
}
