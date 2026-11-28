import {
  deconstructionChoices,
  filterModeOf,
  filterModeValue,
  firstFreeIndex,
  isEmptyMapper,
  mapperKey,
  mapperOfKey,
  mapperTargetOf,
  newEntityFilter,
  QUALITY_COMPARATORS,
  qualityFilterOf,
  setPlannerSettings,
  settingsOf,
  slotsOf,
  TILE_SELECTION_MODES,
  tileChoices,
  tileSelectionModeOf,
  upgradeSourceChoices,
  upgradeTargetChoices,
  withDestinationQuality,
  withFilterName,
  withMapperSide,
  withMapperTarget,
  withModuleLimit,
  withQualityFilter,
  withSlot,
  type Choice,
  type FilterMode,
  type QualityFilter
} from '@core/edit'
import { isJsonObject, type JsonObject, type JsonValue } from '@core/codec'
import type { EnvelopeNode } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import { NumberField } from '../components/NumberField'
import { Picker } from '../components/Picker'
import { useAssets } from '../store/assets'
import { useDocuments, type CommandResult } from '../store/documents'
import { Check, NameField, QualitySelect, RemoveButton } from './FormParts'
import { GROUP, SELECT } from './form-styles'

/**
 * Deconstruction and upgrade planner editors (docs/spec/05-editing.md §
 * Planners): filter lists and from → to mappings with pickers. Without game
 * data the values are read-only, but entries can still be removed.
 */

interface Props {
  node: EnvelopeNode
  onResult(result: CommandResult): void
}

type SetSettings = (values: Readonly<Record<string, JsonValue | undefined>>, label: string) => void

function useSet(node: EnvelopeNode, onResult: Props['onResult']): SetSettings {
  const runCommand = useDocuments((s) => s.runCommand)
  return (values, label) =>
    onResult(runCommand(setPlannerSettings, { path: node.path, values, label }))
}

const choiceCache = new WeakMap<PrototypeDb, Map<string, Choice[]>>()

/** Choice lists per DB, built once per key. */
function cachedChoices(
  db: PrototypeDb | null,
  key: string,
  build: (db: PrototypeDb) => Choice[]
): Choice[] {
  if (!db) return []
  let byKey = choiceCache.get(db)
  if (!byKey) {
    byKey = new Map()
    choiceCache.set(db, byKey)
  }
  let list = byKey.get(key)
  if (!list) {
    list = build(db)
    byKey.set(key, list)
  }
  return list
}

export function PlannerSettings({ node, onResult }: Readonly<Props>): React.JSX.Element | null {
  if (node.kind === 'deconstruction_planner')
    return <DeconstructionForm node={node} onResult={onResult} />
  if (node.kind === 'upgrade_planner') return <UpgradeForm node={node} onResult={onResult} />
  return null
}

// ---------------------------------------------------------------------------
// Shared parts

/** A row with a picker: top-aligned, so an open list does not move its neighbours. */
const PICKER_ROW = 'flex items-start gap-1.5'
const SIDE_LABEL = 'w-8 shrink-0 pt-0.5 text-ink-muted'

/** Slot number as the game counts it (1-based). */
function SlotNumber({ index }: Readonly<{ index: number }>): React.JSX.Element {
  return (
    <span className="w-5 shrink-0 pt-1 text-right font-mono text-[10px] text-ink-muted">
      {index + 1}
    </span>
  )
}

function Labelled({
  label,
  children
}: Readonly<{ label: string; children: React.ReactNode }>): React.JSX.Element {
  return (
    <div className="flex items-center gap-1.5">
      <span className="w-16 shrink-0 text-ink-muted">{label}</span>
      {children}
    </div>
  )
}

function ModeSelect({
  value,
  onChange,
  testId
}: Readonly<{
  value: FilterMode
  onChange(mode: FilterMode): void
  testId: string
}>): React.JSX.Element {
  return (
    <select
      className={SELECT}
      value={value}
      onChange={(event) => onChange(event.target.value as FilterMode)}
      aria-label="Filter mode"
      data-testid={testId}
    >
      <option value="whitelist">Whitelist</option>
      <option value="blacklist">Blacklist</option>
    </select>
  )
}

/** Quality comparator ("any quality" or one of `QUALITY_COMPARATORS`) and quality. */
function QualityFilterFields({
  db,
  filter,
  onChange,
  testId
}: Readonly<{
  db: PrototypeDb | null
  filter: QualityFilter
  onChange(filter: QualityFilter): void
  testId: string
}>): React.JSX.Element {
  const comparator = filter.quality ? (filter.comparator ?? '=') : 'any'
  return (
    <div className="flex items-center gap-1 pl-6">
      <select
        className={SELECT}
        value={comparator}
        onChange={(event) => {
          const value = event.target.value
          onChange(
            value === 'any' ? {} : { quality: filter.quality ?? 'normal', comparator: value }
          )
        }}
        aria-label="Quality comparator"
        data-testid={`${testId}-comparator`}
      >
        <option value="any">any quality</option>
        {QUALITY_COMPARATORS.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
      {filter.quality && (
        <QualitySelect
          db={db}
          value={filter.quality}
          onChange={(quality) => onChange({ quality, comparator })}
          testId={`${testId}-quality`}
        />
      )}
    </div>
  )
}

/** A picker that adds an entry: no value, picking one calls `onPick`. */
function AddPicker({
  db,
  choices,
  placeholder,
  onPick,
  testId
}: Readonly<{
  db: PrototypeDb | null
  choices: readonly Choice[]
  placeholder: string
  onPick(key: string): void
  testId: string
}>): React.JSX.Element | null {
  if (!db) return null
  return (
    <div className={PICKER_ROW}>
      <span className="w-5 shrink-0" />
      <Picker
        value={undefined}
        choices={choices}
        clearable={false}
        placeholder={placeholder}
        onPick={(key) => key !== undefined && onPick(key)}
        testId={testId}
      />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Deconstruction planner

function DeconstructionForm({ node, onResult }: Readonly<Props>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const set = useSet(node, onResult)
  const settings = settingsOf(node)
  const entityList = settings['entity_filters']
  const tileList = settings['tile_filters']
  const entities = cachedChoices(db, 'deconstruction', deconstructionChoices)
  const tiles = cachedChoices(db, 'tiles', tileChoices)
  const setEntity = (index: number, filter: JsonObject | undefined, label: string): void =>
    set({ entity_filters: withSlot(entityList, index, filter) }, label)
  const setTile = (index: number, filter: JsonObject | undefined, label: string): void =>
    set({ tile_filters: withSlot(tileList, index, filter) }, label)

  return (
    <div className="space-y-1 px-3 text-[12px]" data-testid="planner-deconstruction">
      <Labelled label="Entities">
        <ModeSelect
          value={filterModeOf(settings['entity_filter_mode'])}
          onChange={(mode) =>
            set({ entity_filter_mode: filterModeValue(mode) }, 'Set entity filter mode')
          }
          testId="planner-entity-mode"
        />
      </Labelled>
      <Check
        checked={settings['trees_and_rocks_only'] === true}
        label="Trees and rocks only"
        onChange={(on) =>
          set({ trees_and_rocks_only: on ? true : undefined }, 'Set trees and rocks only')
        }
        testId="planner-trees-rocks"
      />
      {slotsOf(entityList).map((filter) => {
        const index = filter['index'] as number
        const name = typeof filter['name'] === 'string' ? filter['name'] : undefined
        const quality = qualityFilterOf(filter)
        const id = `planner-entity-${index}`
        return (
          <div key={index} className={GROUP} data-testid={id}>
            <div className={PICKER_ROW}>
              <SlotNumber index={index} />
              <NameField
                db={db}
                value={name}
                kind="entity"
                quality={quality.quality}
                choices={entities}
                onPick={(picked) =>
                  picked
                    ? setEntity(index, withFilterName(filter, picked), 'Set entity filter')
                    : setEntity(index, undefined, 'Remove entity filter')
                }
                testId={`${id}-name`}
              />
              <RemoveButton
                label={`Remove filter ${index + 1}`}
                onClick={() => setEntity(index, undefined, 'Remove entity filter')}
                testId={`${id}-remove`}
              />
            </div>
            <QualityFilterFields
              db={db}
              filter={quality}
              onChange={(q) => setEntity(index, withQualityFilter(filter, q), 'Set filter quality')}
              testId={id}
            />
          </div>
        )
      })}
      <AddPicker
        db={db}
        choices={entities}
        placeholder="Add entity filter…"
        onPick={(name) =>
          setEntity(firstFreeIndex(entityList), newEntityFilter(name), 'Add entity filter')
        }
        testId="planner-entity-add"
      />

      <div className="pt-2" />
      <Labelled label="Tiles">
        <select
          className={SELECT}
          value={tileSelectionModeOf(settings['tile_selection_mode'])}
          onChange={(event) => {
            const mode = Number(event.target.value)
            set({ tile_selection_mode: mode === 0 ? undefined : mode }, 'Set tile selection')
          }}
          aria-label="Tile selection"
          data-testid="planner-tile-selection"
        >
          {TILE_SELECTION_MODES.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
      </Labelled>
      <Labelled label="Tile filters">
        <ModeSelect
          value={filterModeOf(settings['tile_filter_mode'])}
          onChange={(mode) =>
            set({ tile_filter_mode: filterModeValue(mode) }, 'Set tile filter mode')
          }
          testId="planner-tile-mode"
        />
      </Labelled>
      {slotsOf(tileList).map((filter) => {
        const index = filter['index'] as number
        const name = typeof filter['name'] === 'string' ? filter['name'] : undefined
        const id = `planner-tile-${index}`
        return (
          <div key={index} className={PICKER_ROW} data-testid={id}>
            <SlotNumber index={index} />
            <NameField
              db={db}
              value={name}
              kind="tile"
              choices={tiles}
              onPick={(picked) =>
                picked
                  ? setTile(index, withFilterName(filter, picked), 'Set tile filter')
                  : setTile(index, undefined, 'Remove tile filter')
              }
              testId={`${id}-name`}
            />
            <RemoveButton
              label={`Remove tile filter ${index + 1}`}
              onClick={() => setTile(index, undefined, 'Remove tile filter')}
              testId={`${id}-remove`}
            />
          </div>
        )
      })}
      <AddPicker
        db={db}
        choices={tiles}
        placeholder="Add tile filter…"
        onPick={(name) => setTile(firstFreeIndex(tileList), { name }, 'Add tile filter')}
        testId="planner-tile-add"
      />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Upgrade planner

function UpgradeForm({ node, onResult }: Readonly<Props>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const set = useSet(node, onResult)
  const list = settingsOf(node)['mappers']
  const sources = cachedChoices(db, 'upgrade-sources', upgradeSourceChoices)
  const setMapper = (index: number, mapper: JsonObject | undefined, label: string): void =>
    set(
      { mappers: withSlot(list, index, mapper && !isEmptyMapper(mapper) ? mapper : undefined) },
      label
    )
  return (
    <div className="space-y-1 px-3 text-[12px]" data-testid="planner-upgrade">
      {slotsOf(list).map((mapper) => (
        <MapperRow
          key={mapper['index'] as number}
          db={db}
          mapper={mapper}
          sources={sources}
          onSet={(next, label) => setMapper(mapper['index'] as number, next, label)}
        />
      ))}
      <AddPicker
        db={db}
        choices={sources}
        placeholder="Add upgrade…"
        onPick={(key) =>
          setMapper(
            firstFreeIndex(list),
            withMapperSide(
              undefined,
              'from',
              withMapperTarget(undefined, mapperOfKey(key), 'from')
            ),
            'Add upgrade'
          )
        }
        testId="planner-map-add"
      />
    </div>
  )
}

function MapperRow({
  db,
  mapper,
  sources,
  onSet
}: Readonly<{
  db: PrototypeDb | null
  mapper: JsonObject
  sources: readonly Choice[]
  onSet(mapper: JsonObject | undefined, label: string): void
}>): React.JSX.Element {
  const index = mapper['index'] as number
  const id = `planner-map-${index}`
  const from = mapper['from']
  const to = mapper['to']
  const source = mapperTargetOf(from)
  const target = mapperTargetOf(to)
  const targets = cachedChoices(db, `upgrade-targets:${source ? mapperKey(source) : ''}`, (d) =>
    upgradeTargetChoices(d, source)
  )
  const toObject = target && isJsonObject(to) ? to : undefined
  const fromObject = source && isJsonObject(from) ? from : undefined
  const sourceQuality = qualityFilterOf(from)
  const pickSide = (role: 'from' | 'to', key: string | undefined): void => {
    const side = role === 'from' ? from : to
    const next = key ? withMapperTarget(side, mapperOfKey(key), role) : undefined
    onSet(withMapperSide(mapper, role, next), key ? 'Set upgrade' : 'Clear upgrade')
  }
  const modules =
    toObject && Array.isArray(toObject['module_slots']) ? toObject['module_slots'] : []
  return (
    <div className={GROUP} data-testid={id}>
      <div className={PICKER_ROW}>
        <SlotNumber index={index} />
        <span className={SIDE_LABEL}>From</span>
        <NameField
          db={db}
          value={source ? mapperKey(source) : undefined}
          kind={source?.type}
          quality={sourceQuality.quality}
          choices={sources}
          onPick={(key) => pickSide('from', key)}
          placeholder="Nothing"
          testId={`${id}-from`}
        />
        <RemoveButton
          label={`Remove upgrade ${index + 1}`}
          onClick={() => onSet(undefined, 'Remove upgrade')}
          testId={`${id}-remove`}
        />
      </div>
      {fromObject && (
        <QualityFilterFields
          db={db}
          filter={sourceQuality}
          onChange={(q) =>
            onSet(
              withMapperSide(mapper, 'from', withQualityFilter(fromObject, q)),
              'Set upgrade quality'
            )
          }
          testId={`${id}-from`}
        />
      )}
      <div className={PICKER_ROW}>
        <span className="w-5 shrink-0" />
        <span className={SIDE_LABEL}>To</span>
        <NameField
          db={db}
          value={target ? mapperKey(target) : undefined}
          kind={target?.type}
          quality={typeof toObject?.['quality'] === 'string' ? toObject['quality'] : undefined}
          choices={targets}
          onPick={(key) => pickSide('to', key)}
          placeholder="Nothing"
          testId={`${id}-to`}
        />
      </div>
      {toObject && (
        <div className="flex items-center gap-1 pl-6">
          <QualitySelect
            db={db}
            value={typeof toObject['quality'] === 'string' ? toObject['quality'] : undefined}
            onChange={(quality) =>
              onSet(
                withMapperSide(mapper, 'to', withDestinationQuality(toObject, quality)),
                'Set upgrade quality'
              )
            }
            testId={`${id}-to-quality`}
          />
          {target?.type === 'item' && (
            <>
              <span className="text-ink-muted">limit</span>
              <NumberField
                value={
                  typeof toObject['module_limit'] === 'number'
                    ? toObject['module_limit']
                    : undefined
                }
                min={0}
                width="w-12"
                placeholder="none"
                onCommit={(limit) =>
                  onSet(
                    withMapperSide(mapper, 'to', withModuleLimit(toObject, limit)),
                    'Set module limit'
                  )
                }
                testId={`${id}-limit`}
              />
            </>
          )}
        </div>
      )}
      {modules.length > 0 && (
        <p className="m-0 pl-6 text-[11px] text-ink-muted" data-testid={`${id}-modules`}>
          With {modules.length} module slot{modules.length === 1 ? '' : 's'} set
        </p>
      )}
    </div>
  )
}
