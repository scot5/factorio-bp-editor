import * as Dialog from '@radix-ui/react-dialog'
import { useMemo, useRef, useState } from 'react'
import type { JsonObject } from '@core/codec'
import type { StateCommand } from '@core/edit'
import { workOut } from '@core/subbp'
import { VARIANT_VERSION, type ParameterChanges, type VariantDef } from '@core/variants'
import { ParameterTargetContext, type ParameterTarget } from '../panels/parameter-target'
import { ParameterRows } from '../panels/ParametersSection'
import { useAssets } from '../store/assets'
import type { CommandResult } from '../store/documents'
import { changedOwn, placeHeldInstance, usePlaceParameters } from '../store/subbp'

const NONE = new Map<number, never>()

/**
 * Shift+click with a sub-blueprint in hand (docs/spec/11-sub-blueprints.md
 * § Canvas and UI): its parameters to fill in before it is placed, as the
 * instance's own parameters. The first parameter has the cursor.
 */
export function PlaceParametersDialog({
  onResult
}: Readonly<{ onResult(result: CommandResult): void }>): React.JSX.Element | null {
  const ask = usePlaceParameters((s) => s.ask)
  const close = usePlaceParameters((s) => s.close)
  if (!ask) return null
  return (
    <AskParameters
      // A new Shift+click starts with nothing filled in.
      key={`${ask.offset.x},${ask.offset.y}:${ask.instance.source}`}
      title={ask.instance.title}
      source={ask.instance.source}
      base={ask.instance.materialised.source}
      onPlace={(overrides) => {
        const result = placeHeldInstance(ask.offset, overrides, ask.instance)
        // A refused placement keeps the dialog, with what was filled in, and says why.
        if (!result.ok) return result.message
        close()
        onResult(result)
        return null
      }}
      onCancel={close}
      onResult={onResult}
    />
  )
}

function AskParameters({
  title,
  source,
  base,
  onPlace,
  onCancel,
  onResult
}: Readonly<{
  title: string
  source: string
  base: JsonObject
  /** Places the instance: null when it was placed, else why not. */
  onPlace(overrides: ParameterChanges | undefined): string | null
  onCancel(): void
  onResult(result: CommandResult): void
}>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const [overrides, setOverrides] = useState<ParameterChanges | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  // Read when placing: a number committed by leaving its field is in it already.
  const latest = useRef(overrides)
  const content = useRef<HTMLDivElement>(null)
  // Where the cursor was (the canvas, for a Shift+click): it goes back there on close.
  const opener = useRef(document.activeElement)

  const variant = useMemo<VariantDef>(
    () => ({ version: VARIANT_VERSION, base: source, values: [], ...overrides }),
    [source, overrides]
  )
  const target = useMemo<ParameterTarget>(() => {
    const worked = overrides ? workOut(base, overrides, db ?? undefined) : undefined
    return {
      run<A>(command: StateCommand<A>, args: A): CommandResult {
        const result = changedOwn(source, latest.current, command, args)
        if (!result.ok) return result
        if (result.changes) {
          latest.current = result.changes
          setOverrides(result.changes)
        }
        return { ok: true, warnings: [] }
      },
      origin: 'source',
      fixed: worked?.values ?? NONE,
      fixedIds: worked?.ids ?? NONE,
      own: NONE
    }
  }, [source, base, overrides, db])

  const place = (): void => {
    // Commits a number still being typed (its field commits when it loses focus).
    ;(document.activeElement as HTMLElement | null)?.blur()
    setError(onPlace(latest.current))
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onCancel()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60" />
        <Dialog.Content
          ref={content}
          className="fixed top-1/2 left-1/2 flex max-h-[85vh] w-[min(440px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-md border border-edge bg-panel p-4 shadow-2xl"
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            focusFirst(content.current)
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const back = opener.current
            if (back instanceof HTMLElement && back.isConnected) back.focus()
          }}
          data-testid="place-parameters-dialog"
        >
          <Dialog.Title className="m-0 text-[15px] font-semibold">Place {title}</Dialog.Title>
          <Dialog.Description className="m-0 text-ink-muted">
            Fill in this sub-blueprint&rsquo;s parameters. What you leave empty follows the source.
          </Dialog.Description>
          {error && (
            <p role="alert" className="m-0 text-danger" data-testid="place-parameters-error">
              {error}
            </p>
          )}
          <div className="-mx-3 min-h-0 overflow-y-auto">
            <ParameterTargetContext value={target}>
              <ParameterRows base={base} variant={variant} onResult={onResult} />
            </ParameterTargetContext>
          </div>
          <div className="flex justify-end gap-2">
            <Dialog.Close className="btn">Cancel</Dialog.Close>
            <button
              type="button"
              className="btn btn-primary"
              onClick={place}
              data-testid="place-parameters-submit"
            >
              Place
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/**
 * Puts the cursor on the first parameter: a number field is focused with its
 * text selected; an item picker is opened, which focuses its search.
 */
function focusFirst(root: HTMLElement | null): void {
  const row = root?.querySelector<HTMLElement>('[data-testid="parameter-row"]')
  const field = row?.querySelector<HTMLElement>(
    `[data-testid="parameter-value-${row.dataset['index']}"]`
  )
  if (field instanceof HTMLInputElement) {
    field.focus()
    field.select()
  } else if (field instanceof HTMLButtonElement) {
    field.focus()
    field.click()
  } else root?.querySelector<HTMLElement>('[data-testid="place-parameters-submit"]')?.focus()
}
