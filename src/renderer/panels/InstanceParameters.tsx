import { useMemo, useState } from 'react'
import { hasOverrides, workOut, type Instance, type Materialised, type OwnEntry } from '@core/subbp'
import { matchValues, parametersOf, VARIANT_VERSION, type VariantDef } from '@core/variants'
import { useAssets } from '../store/assets'
import type { CommandResult } from '../store/documents'
import { changeOwnParameters, resetOwnParameters } from '../store/subbp'
import { useSource } from '../store/subbp-sources'
import { ParameterTargetContext, type ParameterTarget } from './parameter-target'
import { ParameterRows } from './ParametersSection'

/**
 * A sub-blueprint instance's own parameters (docs/spec/11-sub-blueprints.md
 * § Own parameters): the rows of a variant's Parameters section over the
 * instance's source, collapsed until opened or until it has some.
 */
export function InstanceParameters({
  instance,
  stale,
  onResult
}: Readonly<{
  instance: Instance
  stale: boolean
  onResult(result: CommandResult): void
}>): React.JSX.Element | null {
  const source = useSource(instance.source)
  const changed = hasOverrides(instance.overrides)
  const [open, setOpen] = useState(changed)
  // The source could not be read, or is being read: Update says why.
  if (!source) return null
  return (
    <div data-testid="subbp-parameters" data-changed={changed}>
      <button
        type="button"
        className="panel-title mt-3 flex w-full items-center gap-1 text-left"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title="Set an item, value, name or formula for this sub-blueprint only"
        data-testid="subbp-parameters-toggle"
      >
        <span aria-hidden>{open ? '▾' : '▸'}</span>
        <span>{changed ? 'Parameters (own)' : 'Parameters'}</span>
      </button>
      {open && (
        <InstanceRows
          instance={instance}
          materialised={source.materialised}
          stale={stale}
          onResult={onResult}
        />
      )}
    </div>
  )
}

function InstanceRows({
  instance,
  materialised,
  stale,
  onResult
}: Readonly<{
  instance: Instance
  materialised: Materialised
  stale: boolean
  onResult(result: CommandResult): void
}>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const { id, overrides, own } = instance
  const base = materialised.source
  // The rows edit a variant definition; the instance keeps its parameter part.
  const variant = useMemo<VariantDef>(
    () => ({ version: VARIANT_VERSION, base: instance.source, values: [], ...overrides }),
    [instance.source, overrides]
  )
  const target = useMemo<ParameterTarget>(() => {
    const worked = overrides ? workOut(base, overrides, db ?? undefined) : undefined
    return {
      run: (command, args) => changeOwnParameters(id, command, args),
      origin: 'source',
      fixed: worked?.values ?? new Map(),
      fixedIds: worked?.ids ?? new Map(),
      own: ownByIndex(base, own ?? [])
    }
  }, [id, base, overrides, own, db])
  return (
    <ParameterTargetContext value={target}>
      <ParameterRows base={base} variant={variant} onResult={onResult} />
      <div className="mx-3 mt-2 text-[11px] text-ink-muted">
        <p className="m-0">
          For this sub-blueprint only; the rest follows the source.
          {stale && ' A change also updates it from its source.'}
        </p>
        {hasOverrides(overrides) && (
          <button
            type="button"
            className="btn mt-1"
            onClick={() => onResult(resetOwnParameters(id))}
            title="Follow the source's parameters again"
            data-testid="subbp-parameters-reset"
          >
            Reset parameters
          </button>
        )}
      </div>
    </ParameterTargetContext>
  )
}

/** An instance's separate parent entries by the index of their parameter in the source. */
function ownByIndex(
  base: Materialised['source'],
  own: readonly OwnEntry[]
): ReadonlyMap<number, OwnEntry> {
  const { matches } = matchValues(parametersOf(base), own)
  return new Map(matches.map((m) => [m.parameter.index, own[m.value]!]))
}
