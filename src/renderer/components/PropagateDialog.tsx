import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  checkPropagation,
  runPropagation,
  type ChangeCounts,
  type PropagateRow,
  type RowCheck,
  type RowOutcome
} from '../store/subbp-propagate'
import { textKeys } from './keys'

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

const instances = (n: number): string => plural(n, 'sub-blueprint', 'sub-blueprints')

/** What a row will do, as worked out when the dialog opened. */
function checkText(check: RowCheck | undefined): string {
  if (!check) return 'Checking…'
  switch (check.kind) {
    case 'ready':
      return check.unsaved
        ? `${instances(check.count)} to update. It has unsaved changes, so it is updated but not saved.`
        : `${instances(check.count)} to update`
    case 'current':
      return 'Up to date'
    default:
      return check.message
  }
}

/** What Update and save did with a row. */
function outcomeText(outcome: RowOutcome): string {
  switch (outcome.kind) {
    case 'saved':
      return `Updated ${instances(outcome.count)} and saved`
    case 'unsaved':
      return `Updated ${instances(outcome.count)}, not saved: it has unsaved changes`
    case 'current':
      return 'Up to date'
    case 'unticked':
      return 'Not updated'
    default:
      return outcome.message
  }
}

const failed = (outcome: RowOutcome | undefined, check: RowCheck | undefined): boolean =>
  outcome ? outcome.kind === 'failed' : check?.kind === 'error'

/** The entity, wire and tile changes of a row's update, from the blueprint diff. */
function changesText(c: ChangeCounts): string {
  const entities = [
    c.added && `${c.added} added`,
    c.changed && `${c.changed} changed`,
    c.removed && `${c.removed} removed`
  ].filter(Boolean)
  const parts = [
    entities.length ? `Entities: ${entities.join(', ')}` : '',
    c.wires ? `${plural(c.wires, 'wire', 'wires')} added or removed` : '',
    c.tiles ? `${plural(c.tiles, 'tile', 'tiles')} changed` : ''
  ].filter(Boolean)
  return parts.length ? `${parts.join('. ')}.` : 'No entity, wire or tile changes.'
}

type Phase = 'ask' | 'running' | 'done'

/**
 * Update blueprints that use … (docs/spec/11-sub-blueprints.md § Propagation
 * on save), shown after a blueprint or variant entry that others use is
 * saved. The rows are in update order, all ticked; each says what it will
 * update, worked out when the dialog opens, and Show changes lists what the
 * update changes. Update and save goes down the ticked rows; Skip leaves them
 * out of date (the source is already saved).
 */
export function PropagateDialog({
  savedId,
  title,
  rows,
  onClose
}: Readonly<{
  savedId: string
  /** The saved entry's title. */
  title: string
  rows: readonly PropagateRow[]
  onClose(): void
}>): React.JSX.Element {
  const [checks, setChecks] = useState<Readonly<Record<string, RowCheck>>>({})
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, RowOutcome>>>({})
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(rows.map((r) => r.id)))
  const [shown, setShown] = useState<string | null>(null)
  const [phase, setPhase] = useState<Phase>('ask')

  useEffect(() => {
    let live = true
    void checkPropagation(savedId, rows, (id, check) => {
      if (live) setChecks((c) => ({ ...c, [id]: check }))
    })
    return () => {
      live = false
    }
  }, [savedId, rows])

  const toggle = (id: string): void =>
    setTicked((t) => {
      const next = new Set(t)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const submit = (): void => {
    setPhase('running')
    setShown(null)
    void runPropagation(savedId, rows, ticked, (id, outcome) =>
      setOutcomes((o) => ({ ...o, [id]: outcome }))
    ).finally(() => setPhase('done'))
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && phase !== 'running' && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60" />
        <Dialog.Content
          className="fixed top-1/2 left-1/2 flex max-h-[85vh] w-[min(560px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-md border border-edge bg-panel p-4 shadow-2xl"
          data-testid="propagate-dialog"
        >
          <Dialog.Title className="m-0 text-[15px] font-semibold">
            Update blueprints that use {title}
          </Dialog.Title>
          <Dialog.Description className="m-0 text-ink-muted">
            These blueprints use {title}, directly or inside other sub-blueprints. Each update is an
            undo step in that blueprint, so it can be undone after opening it.
          </Dialog.Description>
          <ul className="m-0 flex min-h-0 list-none flex-col gap-1 overflow-y-auto p-0">
            {rows.map((row) => {
              const check = checks[row.id]
              const outcome = outcomes[row.id]
              return (
                <li
                  key={row.id}
                  className="rounded border border-edge px-2 py-1.5"
                  data-testid="propagate-row"
                  data-entry={row.id}
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={ticked.has(row.id)}
                      disabled={phase !== 'ask'}
                      onChange={() => toggle(row.id)}
                      aria-label={`Update ${row.title}`}
                      data-testid="propagate-tick"
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">{row.title}</span>
                    {check?.kind === 'ready' && !outcome && (
                      <button
                        type="button"
                        className="btn"
                        aria-expanded={shown === row.id}
                        onClick={() => setShown(shown === row.id ? null : row.id)}
                        data-testid="propagate-show-changes"
                      >
                        {shown === row.id ? 'Hide changes' : 'Show changes'}
                      </button>
                    )}
                  </div>
                  <p
                    className={`m-0 text-[12px] ${failed(outcome, check) ? 'text-danger' : 'text-ink-muted'}`}
                    data-testid="propagate-state"
                  >
                    {outcome ? outcomeText(outcome) : checkText(check)}
                  </p>
                  {shown === row.id && check?.kind === 'ready' && (
                    <div className="mt-1 text-[12px]" data-testid="propagate-changes">
                      <p className="m-0">{changesText(check.changes)}</p>
                      {check.warnings.length > 0 && (
                        <ul className="m-0 space-y-0.5 pl-4 text-ink-muted">
                          {textKeys(check.warnings).map(({ key, text }) => (
                            <li key={key}>{text}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
          <div className="flex justify-end gap-2">
            {phase === 'done' ? (
              <Dialog.Close className="btn btn-primary" data-testid="propagate-close">
                Close
              </Dialog.Close>
            ) : (
              <>
                <Dialog.Close
                  className="btn"
                  disabled={phase === 'running'}
                  data-testid="propagate-skip"
                >
                  Skip
                </Dialog.Close>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={phase === 'running' || ticked.size === 0}
                  onClick={submit}
                  data-testid="propagate-submit"
                >
                  {phase === 'running' ? 'Updating…' : 'Update and save'}
                </button>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
