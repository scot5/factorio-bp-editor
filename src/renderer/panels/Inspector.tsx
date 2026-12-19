import { useMemo } from 'react'
import { formatVersion, unpackVersion } from '@core/codec'
import {
  formatIssuePath,
  type BlueprintLayout,
  type EntityLayout,
  type EnvelopeNode
} from '@core/model'
import { setDescription, setLabel } from '@core/edit'
import { displayName } from '@core/prototypes'
import { CATEGORY_LABELS } from '../canvas/colors'
import { EditableText } from '../components/EditableText'
import { Icon } from '../components/Icon'
import { kindLabel } from '../components/kinds'
import { useAssets } from '../store/assets'
import { useDebug } from '../store/debug'
import { DebugFormButtons } from './DebugFormButtons'
import { DebugProbe } from './DebugProbe'
import { useDocuments, type CommandResult, type OpenDocument } from '../store/documents'
import { EntityForms } from './EntityForms'
import { IconsEditor, SnappingEditor } from './ItemForms'
import { ParametersSection } from './ParametersSection'
import { PlannerSettings } from './PlannerForms'
import { RawJsonEditor } from './RawJsonEditor'
import { InstanceInspector } from './InstanceInspector'
import { EntityOwnSettings } from './VariantEntities'
import { ExcludedPicked, ExcludeFromVariant } from './VariantExcluded'
import { noteFor, selectionParts, useSelectionNote } from '../store/subbp'

const DIRECTION_NAMES = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW'
]

interface Props {
  doc: OpenDocument
  node: EnvelopeNode | undefined
  layout: BlueprintLayout | null
  selection: readonly number[]
  /** Shows a rejected edit or its warnings. */
  onResult(result: CommandResult): void
}

/** Inspector (docs/spec/04-visualization.md § Interaction, 05 § Inspector editing). */
export function Inspector({
  doc,
  node,
  layout,
  selection,
  onResult
}: Readonly<Props>): React.JSX.Element {
  const selected = useMemo(
    () =>
      selection.map((i) => layout?.entities[i]).filter((e): e is EntityLayout => e !== undefined),
    [selection, layout]
  )

  const picked = useDocuments((s) => s.excludedPick)
  const rawNote = useSelectionNote()
  const note = noteFor(rawNote, selection)
  const parts = useMemo(() => selectionParts(doc, selection, note.ids), [doc, selection, note.ids])

  // Whole sub-blueprint instances get their own inspector (11 § Canvas and UI).
  // An Alt+click member is inspected as an entity (read-only), even when it is the whole instance.
  if (!note.member && parts.whole.length > 0 && parts.partial.length === 0 && parts.loose === 0)
    return <InstanceInspector doc={doc} instances={parts.whole} onResult={onResult} />
  // A sub-blueprint's entities come from its source (11 § Locking): their forms are
  // read-only. In a variant they set the variant's own settings (10 § Entity settings).
  const readOnly =
    parts.whole.length + parts.partial.length > 0 &&
    'Part of a sub-blueprint: edit the source, or detach it.'
  // A variant leaves entities out (10 § Excluded entities).
  const exclude = doc.base && selected.length > 0 && (
    <ExcludeFromVariant count={selected.length} onResult={onResult} />
  )
  if (selected.length === 1)
    return (
      <>
        {exclude}
        <EntityDetails entity={selected[0]!} doc={doc} readOnly={readOnly} onResult={onResult} />
      </>
    )
  if (selected.length > 1)
    return (
      <>
        {exclude}
        <SelectionSummary entities={selected} readOnly={readOnly} onResult={onResult} />
      </>
    )
  if (doc.base && picked.length > 0)
    return <ExcludedPicked doc={doc} picked={picked} onResult={onResult} />
  if (!node) return <p className="p-3 text-ink-muted">Nothing selected.</p>
  return <NodeDetails doc={doc} node={node} layout={layout} onResult={onResult} />
}

/**
 * Forms that edit entities or the blueprint; disabled (inputs, pickers and
 * buttons alike) with the reason when they are read-only.
 */
function Editable({
  readOnly,
  children
}: Readonly<{ readOnly: ReadOnly; children: React.ReactNode }>): React.JSX.Element {
  return (
    <fieldset
      disabled={readOnly !== false}
      className="m-0 min-w-0 border-0 p-0"
      title={readOnly === false ? undefined : readOnly}
      data-testid={readOnly === false ? undefined : 'inspector-read-only'}
    >
      {children}
    </fieldset>
  )
}

/** Why the forms are read-only, or false when they can be edited. */
type ReadOnly = string | false

interface EditProps {
  readOnly: ReadOnly
  onResult(result: CommandResult): void
}

function EntityDetails({
  entity: e,
  doc,
  readOnly,
  onResult
}: Readonly<{ entity: EntityLayout; doc: OpenDocument } & EditProps>): React.JSX.Element {
  const docId = doc.id
  const debugging = useDebug((s) => s.sessions[docId] !== undefined)
  // Assembling machines show the recipe in the recipe form; others read-only here.
  const recipeForm = useAssets((s) => s.lookup(e.entity.name)?.type === 'assembling-machine')
  const db = useAssets((s) => s.db)
  const name = displayName(db, 'entity', e.entity.name)
  return (
    <div data-testid="inspector-entity">
      <div className="panel-title">Entity</div>
      <dl className="kv">
        <dt>Name</dt>
        <dd className="flex items-center gap-1.5 font-medium">
          <Icon
            kind="entity"
            name={e.entity.name}
            quality={e.entity.quality}
            size={24}
            fallback="none"
          />
          <span data-testid="inspector-entity-name">{name}</span>
          {name !== e.entity.name && (
            <span className="truncate font-mono text-[11px] font-normal text-ink-muted">
              {e.entity.name}
            </span>
          )}
        </dd>
        <dt>Number</dt>
        <dd>{e.entity.entity_number}</dd>
        <dt>Position</dt>
        <dd className="font-mono">
          {e.entity.position.x}, {e.entity.position.y}
        </dd>
        <dt>Size</dt>
        <dd>
          {e.size.width}×{e.size.height}
          {!e.known && <span className="ml-1 text-danger">(unknown prototype)</span>}
        </dd>
        <dt>Category</dt>
        <dd>{CATEGORY_LABELS[e.category]}</dd>
        {e.directional && (
          <>
            <dt>Direction</dt>
            <dd>
              {DIRECTION_NAMES[e.direction]} ({e.direction})
            </dd>
          </>
        )}
        {e.entity.mirror && (
          <>
            <dt>Mirrored</dt>
            <dd>yes</dd>
          </>
        )}
        {e.entity.recipe && !recipeForm && (
          <>
            <dt>Recipe</dt>
            <dd className="flex items-center gap-1.5">
              <Icon kind="recipe" name={e.entity.recipe} size={16} fallback="none" />
              <span title={e.entity.recipe}>{displayName(db, 'recipe', e.entity.recipe)}</span>
            </dd>
          </>
        )}
      </dl>
      {debugging && (
        <>
          <div className="panel-title mt-2">Debug</div>
          <div className="px-3 text-[12px]" data-testid="inspector-debug">
            <DebugProbe docId={docId} entity={e.entity.entity_number} />
            <DebugFormButtons docId={docId} entity={e.entity.entity_number} />
          </div>
        </>
      )}
      <div className="panel-title mt-2">Settings</div>
      <EntityOwnSettings doc={doc} index={e.index} onResult={onResult} />
      <Editable readOnly={readOnly}>
        <EntityForms entities={[e]} onResult={onResult} />
        <RawJsonEditor key={e.index} entity={e} onResult={onResult} />
      </Editable>
    </div>
  )
}

function SelectionSummary({
  entities,
  readOnly,
  onResult
}: Readonly<{ entities: EntityLayout[] } & EditProps>): React.JSX.Element {
  const counts = useMemo(() => countBy(entities.map((e) => e.entity.name)), [entities])
  return (
    <div data-testid="inspector-selection">
      <div className="panel-title">{entities.length} entities selected</div>
      <CountList counts={counts} />
      {counts.length === 1 && (
        <>
          <div className="panel-title mt-2">Settings (all {entities.length})</div>
          <Editable readOnly={readOnly}>
            <EntityForms entities={entities} onResult={onResult} />
          </Editable>
        </>
      )}
    </div>
  )
}

function NodeDetails({
  doc,
  node,
  layout,
  onResult
}: Readonly<{
  doc: OpenDocument
  node: EnvelopeNode
  layout: BlueprintLayout | null
  onResult(result: CommandResult): void
}>): React.JSX.Element {
  const p = node.payload
  const label = typeof p['label'] === 'string' ? p['label'] : ''
  const description = typeof p['description'] === 'string' ? p['description'] : ''
  const version =
    typeof p['version'] === 'number' ? formatVersion(unpackVersion(p['version'])) : '–'
  const counts = useMemo(
    () => (layout ? countBy(layout.entities.map((e) => e.entity.name)) : []),
    [layout]
  )
  const issues = doc.issues
  const wires = Array.isArray(p['wires']) ? p['wires'].length : 0
  const bounds = layout?.bounds
  const runCommand = useDocuments((s) => s.runCommand)
  // A variant's own label, description and icons are in the Parameters section.
  const readOnly = doc.base !== undefined && 'This is a variant: edit the base to change this.'

  return (
    <div data-testid="inspector-node">
      <div className="panel-title">{kindLabel(node.kind)}</div>
      <Editable readOnly={readOnly}>
        <dl className="kv">
          <dt>Label</dt>
          <dd>
            <EditableText
              value={label}
              onCommit={(text) => runCommand(setLabel, { text })}
              testId="node-label"
            />
          </dd>
          <dt>Game version</dt>
          <dd>{version}</dd>
          {layout && (
            <>
              <dt>Entities</dt>
              <dd>{layout.entities.length}</dd>
              <dt>Tiles</dt>
              <dd>{layout.tiles.length}</dd>
              <dt>Wires</dt>
              <dd>{wires}</dd>
              {bounds && (
                <>
                  <dt>Size</dt>
                  <dd>
                    {Math.ceil(bounds.right - bounds.left)}×{Math.ceil(bounds.bottom - bounds.top)}{' '}
                    tiles
                  </dd>
                </>
              )}
            </>
          )}
        </dl>
        <div className="panel-title mt-2">Description</div>
        <div className="mx-3 my-0 text-[12px]">
          <EditableText
            value={description}
            multiline
            placeholder="No description. Click to add one."
            onCommit={(text) => runCommand(setDescription, { text })}
            testId="node-description"
          />
        </div>
        <div className="panel-title mt-2">Icons</div>
        <IconsEditor key="icons" node={node} onResult={onResult} />
        {node.kind === 'blueprint' && (
          <>
            <div className="panel-title mt-2">Grid</div>
            <SnappingEditor key="snap" node={node} onResult={onResult} />
          </>
        )}
        {(node.kind === 'upgrade_planner' || node.kind === 'deconstruction_planner') && (
          <>
            <div className="panel-title mt-2">
              {node.kind === 'upgrade_planner' ? 'Upgrades' : 'Filters'}
            </div>
            <PlannerSettings key="planner" node={node} onResult={onResult} />
          </>
        )}
      </Editable>
      {node.kind === 'blueprint' && <ParametersSection doc={doc} node={node} onResult={onResult} />}

      {doc.migration && (
        <>
          <div className="panel-title mt-2">
            Migrated from {formatVersion(unpackVersion(doc.migration.fromVersion))}
          </div>
          <ul className="mx-3 my-0 list-disc pl-4 text-[12px] text-ink-muted">
            <li>{doc.migration.renamedCount} renamed prototypes</li>
            {doc.migration.notes.map((n, i) => (
              <li key={i}>{n.message}</li>
            ))}
          </ul>
        </>
      )}

      {layout && layout.unknownNames.length > 0 && (
        <>
          <div className="panel-title mt-2 text-danger">
            Unknown prototypes ({layout.unknownNames.length})
          </div>
          <p className="mx-3 my-0 text-[11px] break-words text-ink-muted">
            {layout.unknownNames.join(', ')}
          </p>
        </>
      )}

      {issues.length > 0 && (
        <>
          <div className="panel-title mt-2 text-danger">Problems ({issues.length})</div>
          <ul className="mx-3 my-0 space-y-1 pl-0 text-[11px]">
            {issues.slice(0, 50).map((issue, i) => (
              <li key={i} className="list-none">
                <span className={issue.severity === 'error' ? 'text-danger' : 'text-accent'}>
                  {issue.message}
                </span>
                <div className="font-mono text-[10px] break-all text-ink-muted">
                  {formatIssuePath(issue.path)}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      {counts.length > 0 && (
        <>
          <div className="panel-title mt-2">Entities by name</div>
          <CountList counts={counts} />
        </>
      )}
    </div>
  )
}

function CountList({ counts }: Readonly<{ counts: [string, number][] }>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  return (
    <ul className="m-0 px-3 pb-3 text-[12px]">
      {counts.map(([name, count]) => (
        <li key={name} className="flex list-none justify-between gap-2 py-px">
          <span className="flex min-w-0 items-center gap-1.5">
            <Icon kind="entity" name={name} size={16} fallback="none" />
            <span className="truncate" title={name}>
              {displayName(db, 'entity', name)}
            </span>
          </span>
          <span className="font-mono text-ink-muted">{count}</span>
        </li>
      ))}
    </ul>
  )
}

function countBy(names: string[]): [string, number][] {
  const counts = new Map<string, number>()
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}
