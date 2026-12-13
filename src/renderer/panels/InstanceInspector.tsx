import { useMemo, useState } from 'react'
import type { Instance } from '@core/subbp'
import { RelinkDialog } from '../components/RelinkDialog'
import type { CommandResult, OpenDocument } from '../store/documents'
import { openEntry, useLibrary } from '../store/library'
import { detachShownInstances, sourceEntry, updateInstances, variantChoices } from '../store/subbp'
import { useStaleIds } from '../store/subbp-sources'
import { InstanceParameters } from './InstanceParameters'

/**
 * Inspector for whole sub-blueprint instances (docs/spec/11-sub-blueprints.md
 * § Canvas and UI): the source, the variant picker, the state, and Update,
 * Detach and Relink. For several instances: the counts, and the same buttons.
 */
export function InstanceInspector({
  doc,
  instances,
  onResult
}: Readonly<{
  doc: OpenDocument
  instances: readonly Instance[]
  onResult(result: CommandResult): void
}>): React.JSX.Element {
  const index = useLibrary((s) => s.index)
  const [busy, setBusy] = useState(false)
  const [relinking, setRelinking] = useState(false)
  const choices = useMemo(() => variantChoices(index, instances), [index, instances])
  const ids = useMemo(() => instances.map((i) => i.id), [instances])
  const one = instances.length === 1 ? instances[0] : undefined
  const entry = one ? sourceEntry(index, one) : undefined
  const missing = instances.filter((i) => !sourceEntry(index, i)).length
  const staleIds = useStaleIds(doc)
  const stale = instances.filter((i) => staleIds.has(i.id)).length

  const run = async (action: () => Promise<CommandResult> | CommandResult): Promise<void> => {
    setBusy(true)
    try {
      onResult(await action())
    } catch (error) {
      // A failed library read: report it rather than leave an unhandled rejection.
      onResult({ ok: false, message: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }
  // The picker shows the shared source, or nothing when the instances differ.
  const current = new Set(instances.map((i) => i.source))
  const picked = current.size === 1 ? [...current][0]! : ''

  return (
    <div data-testid="subbp-inspector">
      <div className="panel-title">
        {one ? 'Sub-blueprint' : `${instances.length} sub-blueprints selected`}
      </div>
      {one ? (
        <dl className="kv">
          <dt>Source</dt>
          <dd className="flex min-w-0 items-center gap-2">
            <span className="truncate font-medium" data-testid="subbp-source">
              {entry?.title ?? one.title}
            </span>
            {entry && (
              <button
                className="btn shrink-0 px-1.5 py-0 text-[11px]"
                onClick={() => void openEntry(entry.id).then(reportOutcome(onResult))}
                data-testid="subbp-open-source"
              >
                Open source
              </button>
            )}
          </dd>
          <dt>State</dt>
          <InstanceState found={entry !== undefined} stale={stale > 0} />
          <dt>Entities</dt>
          <dd>{one.members.length}</dd>
          <dt>Placement</dt>
          <dd className="font-mono">{placementText(one)}</dd>
        </dl>
      ) : (
        <SourceCounts instances={instances} />
      )}
      {!one && stale > 0 && (
        <p className="mx-3 my-1 text-[12px] text-accent" data-testid="subbp-state">
          {stale === 1 ? '1 is' : `${stale} are`} out of date.
        </p>
      )}
      {!one && missing > 0 && (
        <p className="mx-3 my-1 text-[12px] text-danger">
          {missing === 1 ? '1 source is' : `${missing} sources are`} missing from the library.
        </p>
      )}
      {choices.length > 1 && (
        <label className="mx-3 mt-2 flex flex-col gap-1 text-[12px]">
          <span className="text-ink-muted">Variant</span>
          <select
            value={picked}
            disabled={busy}
            onChange={(e) => {
              if (e.target.value) void run(() => updateInstances(ids, e.target.value))
            }}
            className="rounded border border-edge bg-panel-2 px-1 py-0.5"
            data-testid="subbp-variant-picker"
          >
            {picked === '' && <option value="">Mixed</option>}
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.kind === 'variant' ? c.title : `${c.title} (base)`}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="mx-3 mt-3 flex flex-wrap gap-2">
        <button
          className="btn"
          disabled={busy || missing > 0}
          title="Rebuild from the source as it is saved in the library"
          onClick={() => void run(() => updateInstances(ids))}
          data-testid="subbp-update"
        >
          Update
        </button>
        <button
          className="btn"
          disabled={busy}
          title="Turn into ordinary entities, without a link to the source"
          onClick={() => void run(() => detachShownInstances(ids))}
          data-testid="subbp-detach"
        >
          Detach
        </button>
        <button
          className="btn"
          disabled={busy}
          title="Link to another blueprint or variant from the library"
          onClick={() => setRelinking(true)}
          data-testid="subbp-relink"
        >
          Relink…
        </button>
      </div>
      {one && entry && (
        // Another instance or source starts afresh, so nothing typed goes to the wrong one.
        <InstanceParameters
          key={`${one.id} ${one.source}`}
          instance={one}
          stale={stale > 0}
          onResult={onResult}
        />
      )}
      <p className="mx-3 mt-3 text-[11px] text-ink-muted">
        Sub-blueprints are locked: edit the source, or detach. Alt+click inspects one entity.
      </p>
      {relinking && (
        <RelinkDialog
          doc={doc}
          onPick={(source) => {
            setRelinking(false)
            void run(() => updateInstances(ids, source))
          }}
          onClose={() => setRelinking(false)}
        />
      )}
    </div>
  )
}

/** Turns, mirror and offset in words. */
function placementText({ placement }: Instance): string {
  const parts = [`at ${placement.offset.x}, ${placement.offset.y}`]
  if (placement.turns) parts.push(`turned ${placement.turns * 90}°`)
  if (placement.mirror) parts.push('mirrored')
  return parts.join(', ')
}

/** Several instances: how many of each source. */
function SourceCounts({
  instances
}: Readonly<{ instances: readonly Instance[] }>): React.JSX.Element {
  const index = useLibrary((s) => s.index)
  const counts = useMemo(() => {
    const out = new Map<string, { title: string; count: number }>()
    for (const i of instances) {
      const title = sourceEntry(index, i)?.title ?? i.title
      const row = out.get(i.source) ?? { title, count: 0 }
      row.count++
      out.set(i.source, row)
    }
    return [...out.entries()].sort((a, b) => b[1].count - a[1].count)
  }, [index, instances])
  return (
    <ul className="m-0 px-3 text-[12px]">
      {counts.map(([id, { title, count }]) => (
        <li key={id} className="flex list-none justify-between gap-2 py-px">
          <span className="truncate">{title}</span>
          <span className="font-mono text-ink-muted">{count}</span>
        </li>
      ))}
    </ul>
  )
}

/** A library outcome shown like a command result. */
function reportOutcome(
  onResult: (result: CommandResult) => void
): (outcome: { ok: true; warning?: string } | { ok: false; message: string }) => void {
  return (outcome) =>
    onResult(
      outcome.ok ? { ok: true, warnings: outcome.warning ? [outcome.warning] : [] } : outcome
    )
}

/** The state of one instance (11 § Out of date): missing, out of date, or linked. */
function InstanceState({
  found,
  stale
}: Readonly<{ found: boolean; stale: boolean }>): React.JSX.Element {
  if (!found)
    return (
      <dd className="text-danger" data-testid="subbp-state">
        Source missing from the library
      </dd>
    )
  return stale ? (
    <dd className="text-accent" data-testid="subbp-state">
      Out of date: Update takes the source’s changes
    </dd>
  ) : (
    <dd data-testid="subbp-state">Linked to the library</dd>
  )
}
