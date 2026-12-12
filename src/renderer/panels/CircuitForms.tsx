import { isJsonObject, type JsonObject, type JsonValue } from '@core/codec'
import {
  circuitForm,
  deciderParameters,
  modeKeyValue,
  modeValue,
  newDeciderCondition,
  newSection,
  OPERATIONS,
  sectionsOf,
  signalId,
  signalValue,
  withArithmetic,
  withCondition,
  withItem,
  withOperand,
  withOutput,
  withSections,
  type ConditionSpec,
  type ModeOption,
  type ModeSpec,
  type SignalSpec,
  type ToggleSpec
} from '@core/edit'
import { NumberField } from '../components/NumberField'
import { ConditionEditor } from './ConditionEditor'
import { DisplayPanelMessages } from './DisplayPanelForm'
import { AddButton, Check, RemoveButton, SignalField, type FormContext } from './FormParts'
import { SectionEditor } from './SectionEditor'
import { SelectorRows } from './SelectorForm'
import { GROUP, SELECT } from './form-styles'

/**
 * The inspector's circuit network section (docs/spec/05-editing.md § Inspector
 * editing): conditions and switches from the per-type table in core, and
 * forms of their own for combinators and display panel messages.
 */

type Settings = Readonly<Record<string, JsonValue | undefined>>

/** Forms with their own component, by prototype type. */
const OWN_FORMS: Readonly<
  Record<string, (props: { ctx: FormContext; cb: Settings }) => React.JSX.Element>
> = {
  'decider-combinator': DeciderRows,
  'arithmetic-combinator': ArithmeticRows,
  'constant-combinator': ConstantRows,
  'selector-combinator': SelectorRows,
  'display-panel': DisplayPanelMessages
}

export function CircuitSection({ ctx }: Readonly<{ ctx: FormContext }>): React.JSX.Element | null {
  const type = ctx.type ?? ''
  const raw = ctx.entity['control_behavior']
  const cb: Settings = isJsonObject(raw) ? raw : {}
  const spec = circuitForm(type)
  const Own = Object.hasOwn(OWN_FORMS, type) ? OWN_FORMS[type] : undefined
  let body: React.JSX.Element | null = null
  if (Own) body = <Own ctx={ctx} cb={cb} />
  else if (spec)
    body = (
      <SpecRows
        ctx={ctx}
        cb={cb}
        conditions={spec.conditions}
        modes={spec.modes ?? []}
        toggles={spec.toggles}
      />
    )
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

const testKey = (key: string): string => key.replaceAll('_', '-')

/** Switches and conditions from the per-type table (`circuitForm`). */
function SpecRows({
  ctx,
  cb,
  conditions,
  modes,
  toggles
}: Readonly<{
  ctx: FormContext
  cb: Settings
  conditions: readonly ConditionSpec[]
  modes: readonly ModeSpec[]
  toggles: readonly ToggleSpec[]
}>): React.JSX.Element {
  return (
    <>
      {conditions.map((spec) => (
        <ConditionRows key={spec.flag ?? spec.label} ctx={ctx} cb={cb} spec={spec} />
      ))}
      {modes.map((spec) => (
        <ModeRows key={spec.key} ctx={ctx} cb={cb} spec={spec} indent={false} />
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
          db={ctx.db}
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
    const mode = spec.mode
    const signals = [
      ...(spec.signals ?? []),
      ...(mode ? (optionOf(mode, cb[mode.key])?.signals ?? []) : [])
    ]
    ctx.setCb(
      values,
      `Set ${spec.label.toLowerCase()}`,
      checked ? defaultSignals(ctx, signals) : undefined
    )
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
      {on && spec.mode && <ModeRows ctx={ctx} cb={cb} spec={spec.mode} indent />}
    </>
  )
}

/** The option an enum setting's value picks (its default when the value is none of them). */
function optionOf(spec: ModeSpec, value: unknown): ModeOption | undefined {
  const chosen = modeValue(spec, value)
  return spec.options.find((o) => o.value === chosen)
}

/**
 * The prototype's default (`default_<key>`) for each signal, for `setCb`'s
 * `fill`: set on each selected entity that has no signal there yet.
 */
function defaultSignals(
  ctx: FormContext,
  signals: readonly SignalSpec[]
): Record<string, JsonValue> {
  const defaults = ctx.db?.entities[ctx.entity.name]?.stats?.defaultSignals
  const fill: Record<string, JsonValue> = {}
  for (const s of signals) {
    const signal = defaults?.[s.default ?? s.key]
    if (signal) fill[s.key] = signalId(signal)
  }
  return fill
}

/** An enum setting (a read mode) and the signals its value uses. */
function ModeRows({
  ctx,
  cb,
  spec,
  indent
}: Readonly<{
  ctx: FormContext
  cb: Settings
  spec: ModeSpec
  indent: boolean
}>): React.JSX.Element {
  const value = modeValue(spec, cb[spec.key])
  const chosen = optionOf(spec, value)
  const choose = (next: number): void => {
    ctx.setCb(
      { [spec.key]: modeKeyValue(spec, next) },
      `Set ${spec.label.toLowerCase()}`,
      defaultSignals(ctx, optionOf(spec, next)?.signals ?? [])
    )
  }
  return (
    <>
      <dt className={indent ? 'pl-5' : undefined}>{spec.label}</dt>
      <dd>
        <select
          className={SELECT}
          value={value}
          onChange={(event) => choose(Number(event.target.value))}
          aria-label={spec.label}
          data-testid={`form-cb-${testKey(spec.key)}`}
        >
          {spec.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </dd>
      {chosen?.signals?.map((s) => (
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
          db={ctx.db}
          value={signalValue(cb[keyName])}
          onPick={(s) => ctx.setCb({ [keyName]: s ? signalId(s) : undefined }, 'Set signal')}
          testId={`form-cb-${testKey(keyName)}`}
        />
      </dd>
    </>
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
            className={GROUP}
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
              db={ctx.db}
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
                db={ctx.db}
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
            db={ctx.db}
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
          db={ctx.db}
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
          db={ctx.db}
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
            db={ctx.db}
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
