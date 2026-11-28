import { useMemo } from 'react'
import { MODULE_INVENTORY } from '@core/analysis'
import {
  itemChoices,
  moduleChoices,
  modulesBySlot,
  qualityChoices,
  recipeChoices,
  setEntityProperty,
  setModules,
  setQuality,
  setRecipe,
  withFilter,
  type Choice,
  type Command,
  type EntitiesArgs,
  type ItemFilter,
  type ModuleRef
} from '@core/edit'
import type { JsonValue } from '@core/codec'
import type { BlueprintEntity, BookPath, EntityLayout } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import { EditableText } from '../components/EditableText'
import { Icon } from '../components/Icon'
import { NumberField } from '../components/NumberField'
import { Picker } from '../components/Picker'
import { useAssets } from '../store/assets'
import { useDocuments, type CommandResult } from '../store/documents'

/**
 * Inspector forms per prototype type (docs/spec/05-editing.md § Inspector
 * editing). They edit every selected entity at once (the selection shares one
 * prototype) and show the first one's values. Pickers need game data; without
 * it, values that name prototypes are shown read-only.
 */

interface Props {
  entities: readonly EntityLayout[]
  path: BookPath
  onResult(result: CommandResult): void
}

interface FormContext {
  entity: BlueprintEntity
  type: string | undefined
  db: PrototypeDb | null
  run<A extends EntitiesArgs>(command: Command<A>, extra: Omit<A, keyof EntitiesArgs>): void
  set(key: string, value: JsonValue | undefined, label: string): void
}

const SPLITTER_TYPES: ReadonlySet<string> = new Set(['splitter', 'lane-splitter'])
const CHEST_TYPES: ReadonlySet<string> = new Set(['container', 'logistic-container'])

export function EntityForms({ entities, path, onResult }: Readonly<Props>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const lookup = useAssets((s) => s.lookup)
  const runCommand = useDocuments((s) => s.runCommand)
  const entity = entities[0]!.entity
  const indexes = entities.map((e) => e.index)
  const run: FormContext['run'] = (command, extra) =>
    onResult(
      runCommand(command, { path, indexes, lookup, ...extra } as unknown as Parameters<
        typeof command.run
      >[1])
    )
  const ctx: FormContext = {
    entity,
    type: lookup(entity.name)?.type,
    db,
    run,
    set: (key, value, label) => run(setEntityProperty, { key, value, label })
  }
  const type = ctx.type ?? ''

  return (
    <dl className="kv" data-testid="entity-forms">
      <QualityRow ctx={ctx} />
      {type === 'assembling-machine' && <RecipeRows ctx={ctx} />}
      {MODULE_INVENTORY[type] !== undefined && <ModuleRows ctx={ctx} />}
      {type === 'inserter' && <InserterRows ctx={ctx} />}
      {SPLITTER_TYPES.has(type) && <SplitterRows ctx={ctx} />}
      {CHEST_TYPES.has(type) && <ChestRows ctx={ctx} />}
      {type === 'train-stop' && <TrainStopRows ctx={ctx} />}
    </dl>
  )
}

/** A quality dropdown; read-only text without game data. */
function QualitySelect({
  db,
  value,
  onChange,
  testId
}: Readonly<{
  db: PrototypeDb | null
  value: string | undefined
  onChange(quality: string): void
  testId: string
}>): React.JSX.Element {
  const choices = useMemo(() => (db ? qualityChoices(db) : []), [db])
  const current = value ?? 'normal'
  if (!db) return <span data-testid={testId}>{current}</span>
  return (
    <select
      className="w-24 shrink-0 self-start rounded border border-edge bg-panel-2 px-1 py-0.5"
      value={current}
      onChange={(event) => onChange(event.target.value)}
      aria-label="Quality"
      data-testid={testId}
    >
      {!choices.some((c) => c.name === current) && <option value={current}>{current}</option>}
      {choices.map((c) => (
        <option key={c.name} value={c.name}>
          {c.label}
        </option>
      ))}
    </select>
  )
}

/** A prototype name: a picker with game data, else the name and its icon. */
function NameField({
  db,
  value,
  quality,
  choices,
  onPick,
  testId
}: Readonly<{
  db: PrototypeDb | null
  value: string | undefined
  quality?: string | undefined
  choices: readonly Choice[]
  onPick(name: string | undefined): void
  testId: string
}>): React.JSX.Element {
  if (db)
    return (
      <Picker value={value} quality={quality} choices={choices} onPick={onPick} testId={testId} />
    )
  if (!value) return <span className="text-ink-muted">None</span>
  return (
    <span className="flex items-center gap-1.5" data-testid={testId}>
      <Icon name={value} quality={quality} size={16} fallback="none" />
      {value}
    </span>
  )
}

function QualityRow({ ctx }: Readonly<{ ctx: FormContext }>): React.JSX.Element {
  return (
    <>
      <dt>Quality</dt>
      <dd>
        <QualitySelect
          db={ctx.db}
          value={ctx.entity.quality}
          onChange={(quality) => ctx.run(setQuality, { quality, db: ctx.db })}
          testId="form-quality"
        />
      </dd>
    </>
  )
}

function RecipeRows({ ctx }: Readonly<{ ctx: FormContext }>): React.JSX.Element {
  const { db, entity } = ctx
  const choices = useMemo(() => (db ? recipeChoices(db, entity.name) : []), [db, entity.name])
  const recipe = entity.recipe
  return (
    <>
      <dt>Recipe</dt>
      <dd className="flex">
        <NameField
          db={db}
          value={recipe}
          quality={entity.recipe_quality}
          choices={choices}
          onPick={(name) => ctx.run(setRecipe, { recipe: name, db })}
          testId="form-recipe"
        />
      </dd>
      {recipe && (
        <>
          <dt>Recipe quality</dt>
          <dd>
            <QualitySelect
              db={db}
              value={entity.recipe_quality}
              onChange={(quality) => ctx.run(setRecipe, { recipe, quality, db })}
              testId="form-recipe-quality"
            />
          </dd>
        </>
      )}
    </>
  )
}

function ModuleRows({ ctx }: Readonly<{ ctx: FormContext }>): React.JSX.Element | null {
  const { db, entity, type } = ctx
  const proto = db?.entities[entity.name]
  const recipe = proto?.stats?.fixedRecipe ?? entity.recipe
  const choices = useMemo(
    () => (db ? moduleChoices(db, entity.name, recipe) : []),
    [db, entity.name, recipe]
  )
  const inventory = MODULE_INVENTORY[type ?? '']!
  const slots = proto?.stats?.moduleSlots ?? 0
  if (!db || slots === 0) return null
  const modules = modulesBySlot(entity.items, inventory, slots)
  const update = (slot: number, module: ModuleRef | null): void => {
    const next = modules.slice()
    next[slot] = module
    ctx.run(setModules, { modules: next, db })
  }
  return (
    <>
      <dt className="col-span-2">Modules</dt>
      <dd className="col-span-2 space-y-1" data-testid="form-modules">
        {modules.map((m, slot) => (
          <div key={slot} className="flex items-center gap-1">
            <Picker
              value={m?.name}
              quality={m?.quality}
              choices={choices}
              placeholder="Empty"
              onPick={(name) =>
                update(slot, name ? { name, ...(m?.quality ? { quality: m.quality } : {}) } : null)
              }
              testId={`form-module-${slot}`}
            />
            {m && (
              <QualitySelect
                db={db}
                value={m.quality}
                onChange={(quality) => update(slot, { name: m.name, quality })}
                testId={`form-module-${slot}-quality`}
              />
            )}
          </div>
        ))}
      </dd>
    </>
  )
}

function InserterRows({ ctx }: Readonly<{ ctx: FormContext }>): React.JSX.Element {
  const { db, entity } = ctx
  const raw = entity as Record<string, JsonValue | undefined>
  const useFilters = raw['use_filters'] === true
  const stack =
    typeof raw['override_stack_size'] === 'number' ? raw['override_stack_size'] : undefined
  return (
    <>
      <dt>Stack size</dt>
      <dd>
        <NumberField
          value={stack}
          min={1}
          placeholder="auto"
          onCommit={(n) => ctx.set('override_stack_size', n, 'Set stack size')}
          testId="form-stack-size"
        />
      </dd>
      <dt>Filters</dt>
      <dd>
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={useFilters}
            onChange={(event) =>
              ctx.set('use_filters', event.target.checked || undefined, 'Set use filters')
            }
            data-testid="form-use-filters"
          />
          <span>Use filters</span>
        </label>
      </dd>
      {useFilters && (
        <>
          <dt>Mode</dt>
          <dd>
            <select
              className="rounded border border-edge bg-panel-2 px-1 py-0.5"
              value={raw['filter_mode'] === 'blacklist' ? 'blacklist' : 'whitelist'}
              onChange={(event) =>
                ctx.set(
                  'filter_mode',
                  event.target.value === 'blacklist' ? 'blacklist' : undefined,
                  'Set filter mode'
                )
              }
              data-testid="form-filter-mode"
            >
              <option value="whitelist">Whitelist</option>
              <option value="blacklist">Blacklist</option>
            </select>
          </dd>
          <FilterSlots ctx={ctx} count={db?.entities[entity.name]?.stats?.filterCount ?? 0} />
        </>
      )}
    </>
  )
}

function FilterSlots({
  ctx,
  count
}: Readonly<{ ctx: FormContext; count: number }>): React.JSX.Element {
  const { db, entity } = ctx
  const choices = useMemo(() => (db ? itemChoices(db) : []), [db])
  const filters = (Array.isArray(entity['filters']) ? entity['filters'] : []) as ItemFilter[]
  const slots = Math.max(count, ...filters.map((f) => f.index))
  const update = (index: number, name: string | undefined, quality?: string): void =>
    ctx.set(
      'filters',
      withFilter(filters, index, name ? { name, ...(quality ? { quality } : {}) } : null) as
        JsonValue | undefined,
      'Set filter'
    )
  return (
    <>
      <dt className="col-span-2">Filter items</dt>
      <dd className="col-span-2 space-y-1" data-testid="form-filters">
        {Array.from({ length: slots }, (_, i) => {
          const f = filters.find((x) => x.index === i + 1)
          return (
            <div key={i} className="flex items-center gap-1">
              <NameField
                db={db}
                value={f?.name}
                quality={f?.quality}
                choices={choices}
                onPick={(name) => update(i + 1, name)}
                testId={`form-filter-${i + 1}`}
              />
              {f?.name && db && (
                <QualitySelect
                  db={db}
                  value={f.quality}
                  onChange={(quality) => update(i + 1, f.name, quality)}
                  testId={`form-filter-${i + 1}-quality`}
                />
              )}
            </div>
          )
        })}
      </dd>
    </>
  )
}

const PRIORITIES = [
  ['', 'None'],
  ['left', 'Left'],
  ['right', 'Right']
] as const

function PrioritySelect({
  ctx,
  keyName,
  label
}: Readonly<{ ctx: FormContext; keyName: string; label: string }>): React.JSX.Element {
  const value = ctx.entity[keyName]
  return (
    <select
      className="rounded border border-edge bg-panel-2 px-1 py-0.5"
      value={value === 'left' || value === 'right' ? value : ''}
      onChange={(event) =>
        ctx.set(keyName, event.target.value || undefined, `Set ${label.toLowerCase()}`)
      }
      aria-label={label}
      data-testid={`form-${keyName.replaceAll('_', '-')}`}
    >
      {PRIORITIES.map(([v, text]) => (
        <option key={v} value={v}>
          {text}
        </option>
      ))}
    </select>
  )
}

function SplitterRows({ ctx }: Readonly<{ ctx: FormContext }>): React.JSX.Element {
  const { db, entity } = ctx
  const choices = useMemo(() => (db ? itemChoices(db) : []), [db])
  const filter = entity['filter'] as ItemFilter | undefined
  const update = (name: string | undefined, quality?: string): void =>
    ctx.set(
      'filter',
      name
        ? {
            name,
            quality: quality ?? filter?.quality ?? 'normal',
            comparator: filter?.comparator ?? '='
          }
        : undefined,
      'Set splitter filter'
    )
  return (
    <>
      <dt>Input priority</dt>
      <dd>
        <PrioritySelect ctx={ctx} keyName="input_priority" label="Input priority" />
      </dd>
      <dt>Output priority</dt>
      <dd>
        <PrioritySelect ctx={ctx} keyName="output_priority" label="Output priority" />
      </dd>
      <dt className="col-span-2">Filter</dt>
      <dd className="col-span-2 flex items-center gap-1">
        <NameField
          db={db}
          value={filter?.name}
          quality={filter?.quality}
          choices={choices}
          onPick={(name) => update(name)}
          testId="form-splitter-filter"
        />
        {filter?.name && db && (
          <QualitySelect
            db={db}
            value={filter.quality}
            onChange={(quality) => update(filter.name, quality)}
            testId="form-splitter-filter-quality"
          />
        )}
      </dd>
    </>
  )
}

function ChestRows({ ctx }: Readonly<{ ctx: FormContext }>): React.JSX.Element {
  const size = ctx.db?.entities[ctx.entity.name]?.stats?.inventorySize
  const bar = ctx.entity['bar']
  return (
    <>
      <dt>Slot limit</dt>
      <dd className="flex items-center gap-1.5">
        <NumberField
          value={typeof bar === 'number' ? bar : undefined}
          min={0}
          max={size}
          placeholder="none"
          onCommit={(n) => ctx.set('bar', n, 'Set slot limit')}
          testId="form-bar"
        />
        {size !== undefined && <span className="text-ink-muted">of {size}</span>}
      </dd>
    </>
  )
}

function TrainStopRows({ ctx }: Readonly<{ ctx: FormContext }>): React.JSX.Element {
  const raw = ctx.entity as Record<string, JsonValue | undefined>
  const num = (key: string): number | undefined =>
    typeof raw[key] === 'number' ? (raw[key] as number) : undefined
  return (
    <>
      <dt>Station</dt>
      <dd>
        <EditableText
          value={typeof raw['station'] === 'string' ? raw['station'] : ''}
          onCommit={(text) => ctx.set('station', text || undefined, 'Set station name')}
          testId="form-station"
        />
      </dd>
      <dt>Train limit</dt>
      <dd>
        <NumberField
          value={num('manual_trains_limit')}
          min={0}
          placeholder="none"
          onCommit={(n) => ctx.set('manual_trains_limit', n, 'Set train limit')}
          testId="form-train-limit"
        />
      </dd>
      <dt>Priority</dt>
      <dd>
        <NumberField
          value={num('priority')}
          min={0}
          max={255}
          placeholder="50"
          onCommit={(n) => ctx.set('priority', n, 'Set station priority')}
          testId="form-station-priority"
        />
      </dd>
    </>
  )
}
