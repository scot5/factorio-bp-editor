import { useMemo } from 'react'
import type { JsonObject, JsonValue } from '@core/codec'
import {
  addParameter,
  heldEntries,
  moveParameter,
  parameterValueChoices,
  parameterValueKey,
  parameterValueOfKey,
  removeParameter,
  setParameter,
  type Choice,
  type ParameterChange
} from '@core/edit'
import type { PrototypeDb } from '@core/prototypes'
import { entryKey, type Instance } from '@core/subbp'
import {
  isPlaceholder,
  parameterTitle,
  parameterWarnings,
  relationTargets,
  relationText,
  settingSignals,
  wholeNumber,
  type BaseParameter
} from '@core/variants'
import { EditableText } from '../components/EditableText'
import { textKeys } from '../components/keys'
import { NumberField } from '../components/NumberField'
import { useAssets } from '../store/assets'
import { useDocuments, type CommandResult } from '../store/documents'
import { Check, NameField, RemoveButton } from './FormParts'
import { INT32_MAX, INT32_MIN, SELECT, SMALL_BUTTON } from './form-styles'
import { RelationField } from './RelationField'

/**
 * The parameters of an ordinary blueprint (docs/spec/05-editing.md
 * § Parameters): one row per entry to change it, remove it or move it, and a
 * list of what else in the settings can be a parameter. An entry that a
 * sub-blueprint holds is shown only: its source decides it.
 */
export function BlueprintParameters({
  blueprint,
  instances,
  parameters,
  addable,
  onResult
}: Readonly<{
  blueprint: JsonObject
  instances: readonly Instance[] | undefined
  parameters: readonly BaseParameter[]
  /** The signals and amounts in the settings that are no parameter. */
  addable: readonly BaseParameter[]
  onResult(result: CommandResult): void
}>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const runCommand = useDocuments((s) => s.runCommand)
  const choices = useMemo(() => (db ? parameterValueChoices(db) : []), [db])
  const types = useMemo(() => settingSignals(blueprint), [blueprint])
  const warnings = useMemo(() => parameterWarnings(blueprint), [blueprint])
  const held = useMemo(() => heldEntries(instances), [instances])
  const entries = blueprint['parameters'] as JsonValue[] | undefined
  const rows = parameters.map((parameter) => ({ parameter, title: parameterTitle(parameter) }))

  return (
    <>
      {rows.map(({ parameter: p, title }, i) => {
        const holder = held.get(entryKey(entries![p.index]!) ?? '')
        // Entries of another kind are not shown, so the next row is not always the next entry.
        const [up, down] = [parameters[i - 1]?.index, parameters[i + 1]?.index]
        const move = (to: number | undefined): void => {
          if (to !== undefined) onResult(runCommand(moveParameter, { index: p.index, to, title }))
        }
        return (
          <div key={p.index} data-testid="parameter-row" data-index={p.index}>
            {holder ? (
              <HeldParameter parameter={p} title={title} holder={holder.title} />
            ) : (
              <ParameterEditor
                parameter={p}
                title={title}
                type={p.id === undefined ? undefined : types.get(p.id)}
                targets={relationTargets(rows, p.index)}
                db={db}
                choices={choices}
                onChange={(change) =>
                  onResult(runCommand(setParameter, { index: p.index, change, title, db }))
                }
                buttons={
                  <>
                    <MoveButton
                      text="↑"
                      label={`Move ${title} up`}
                      onClick={up === undefined ? undefined : () => move(up)}
                      testId={`parameter-up-${p.index}`}
                    />
                    <MoveButton
                      text="↓"
                      label={`Move ${title} down`}
                      onClick={down === undefined ? undefined : () => move(down)}
                      testId={`parameter-down-${p.index}`}
                    />
                    <RemoveButton
                      label={`Remove ${title} from the parameters`}
                      onClick={() =>
                        onResult(runCommand(removeParameter, { index: p.index, title }))
                      }
                      testId={`parameter-remove-${p.index}`}
                    />
                  </>
                }
              />
            )}
          </div>
        )
      })}
      {addable.length > 0 && (
        <AddParameter
          addable={addable}
          onAdd={(p) =>
            onResult(runCommand(addParameter, { index: p.index, title: parameterTitle(p) }))
          }
        />
      )}
      {warnings.length > 0 && (
        <ul className="m-0 space-y-1 pl-0 text-[11px]" data-testid="parameter-warnings">
          {textKeys(warnings).map(({ key, text }) => (
            <li key={key} className="list-none text-accent">
              {text}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

/** One entry's name, value, and how the game works it out. */
function ParameterEditor({
  parameter: p,
  title,
  type,
  targets,
  db,
  choices,
  onChange,
  buttons
}: Readonly<{
  parameter: BaseParameter
  title: string
  /** The kind of signal its id is in the settings. */
  type: string | undefined
  targets: ReturnType<typeof relationTargets>
  db: PrototypeDb | null
  choices: readonly Choice[]
  onChange(change: ParameterChange): void
  buttons: React.ReactNode
}>): React.JSX.Element {
  return (
    <>
      <div className="flex items-center justify-between gap-1">
        <div className="min-w-0 flex-1 font-medium">
          <EditableText
            value={p.name ?? ''}
            onCommit={(name) => onChange({ name })}
            placeholder={title}
            testId={`parameter-name-${p.index}`}
          />
        </div>
        {buttons}
      </div>
      <div className="mt-0.5 flex items-center gap-2">
        {p.type === 'number' ? (
          <NumberField
            value={wholeNumber(p.number)}
            onCommit={(number) => number !== undefined && onChange({ number })}
            min={INT32_MIN}
            max={INT32_MAX}
            width="w-24"
            placeholder={p.number ?? ''}
            testId={`parameter-value-${p.index}`}
          />
        ) : (
          <div className="min-w-0 flex-1">
            <NameField
              db={db}
              value={p.id && parameterValueKey(valueOf(p.id, type))}
              choices={choices}
              onPick={(key) => key !== undefined && onChange({ value: parameterValueOfKey(key) })}
              testId={`parameter-value-${p.index}`}
            />
          </div>
        )}
        <AskedField parameter={p} onChange={onChange} />
      </div>
      {p.type === 'number' ? (
        <div className="mt-0.5 flex items-baseline gap-1 font-mono text-[11px] text-ink-muted">
          <span className="shrink-0">var</span>
          <div className="min-w-0 flex-1" title="The name other formulas read this number by">
            <EditableText
              value={p.variable ?? ''}
              onCommit={(variable) => onChange({ variable })}
              placeholder="none"
              testId={`parameter-variable-${p.index}`}
            />
          </div>
          <span className="shrink-0">=</span>
          <div
            className="min-w-0 flex-[2] break-words"
            title="A formula the game works the number out from, e.g. 8*p0_s"
          >
            <EditableText
              value={p.formula ?? ''}
              onCommit={(formula) => onChange({ formula })}
              placeholder="no formula"
              testId={`parameter-formula-text-${p.index}`}
            />
          </div>
        </div>
      ) : (
        isPlaceholder(p.id) &&
        (p.relation || targets.length > 0) && (
          <RelationField
            relation={p.relation}
            targets={targets}
            title={title}
            onChange={(relation) => onChange({ relation })}
            testId={`parameter-relation-${p.index}`}
          />
        )
      )}
    </>
  )
}

/** Whether the game asks for a parameter. It always does for a placeholder, until a value is picked. */
function AskedField({
  parameter: p,
  onChange
}: Readonly<{
  parameter: BaseParameter
  onChange(change: ParameterChange): void
}>): React.JSX.Element {
  if (p.asked && isPlaceholder(p.id))
    return (
      <span className="shrink-0 text-[10px] text-ink-muted" title="Pick a value to fill it in">
        asked in game
      </span>
    )
  return (
    <Check
      checked={p.asked}
      label="Ask in game"
      onChange={(asked) => onChange({ asked })}
      testId={`parameter-asked-${p.index}`}
    />
  )
}

/** Signals and amounts in the settings, to make one a parameter. */
function AddParameter({
  addable,
  onAdd
}: Readonly<{
  addable: readonly BaseParameter[]
  onAdd(parameter: BaseParameter): void
}>): React.JSX.Element {
  const group = (label: string, type: BaseParameter['type']): React.JSX.Element | false => {
    const list = addable.filter((p) => p.type === type)
    return (
      list.length > 0 && (
        <optgroup label={label}>
          {list.map((p) => (
            <option key={p.index} value={p.index}>
              {type === 'id' ? p.id : p.number}
            </option>
          ))}
        </optgroup>
      )
    )
  }
  return (
    <select
      className={`${SELECT} w-full`}
      value=""
      onChange={(event) => {
        const found = addable.find((p) => p.index === Number(event.target.value))
        if (found) onAdd(found)
      }}
      aria-label="Add a parameter"
      title="Make a signal or an amount in the settings a parameter, wherever it is used"
      data-testid="parameter-add"
    >
      <option value="" disabled>
        Add a parameter…
      </option>
      {group('Signals, items and recipes', 'id')}
      {group('Amounts', 'number')}
    </select>
  )
}

function MoveButton({
  text,
  label,
  onClick,
  testId
}: Readonly<{
  text: string
  label: string
  /** Absent at the end of the list. */
  onClick: (() => void) | undefined
  testId: string
}>): React.JSX.Element {
  return (
    <button
      type="button"
      className={`${SMALL_BUTTON} disabled:opacity-40`}
      onClick={onClick}
      disabled={!onClick}
      aria-label={label}
      title={label}
      data-testid={testId}
    >
      {text}
    </button>
  )
}

/** An entry of a sub-blueprint, which is changed there. */
function HeldParameter({
  parameter: p,
  title,
  holder
}: Readonly<{ parameter: BaseParameter; title: string; holder: string }>): React.JSX.Element {
  const text = heldText(p)
  return (
    <div
      className="flex items-baseline justify-between gap-2"
      title={`From sub-blueprint ${holder}: change it in its own parameters, or in its source`}
    >
      <span className="truncate">{title}</span>
      <span className="truncate font-mono text-[11px] text-ink-muted">{text}</span>
    </div>
  )
}

function heldText(p: BaseParameter): string {
  if (p.type === 'number') {
    const text = p.formula ? `${p.number ?? ''} = ${p.formula}` : (p.number ?? '')
    return p.variable ? `${p.variable}: ${text}` : text
  }
  if (p.relation) return relationText(p.relation)
  return p.id === undefined || isPlaceholder(p.id) ? 'asked in game' : p.id
}

/** An entry's id as a picker value: placeholders are offered as items. */
const valueOf = (id: string, type: string | undefined): { name: string; type?: string } =>
  isPlaceholder(id) || type === undefined || type === 'item' ? { name: id } : { type, name: id }
