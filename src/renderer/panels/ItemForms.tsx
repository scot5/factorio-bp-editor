import {
  ICON_SLOTS,
  iconsOf,
  setIcons,
  setSnapping,
  snappingOf,
  type SignalValue,
  type Snapping
} from '@core/edit'
import type { EnvelopeNode } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import { NumberField } from '../components/NumberField'
import { useAssets } from '../store/assets'
import { useDocuments, type CommandResult } from '../store/documents'
import { Check, RemoveButton, SignalField } from './FormParts'

/**
 * Inspector forms of the shown item (docs/spec/05-editing.md § Blueprint and
 * book commands): its icons, and a blueprint's grid snapping.
 */

/** Icon slot numbers, 1-based as in the game. */
const SLOTS = Array.from({ length: ICON_SLOTS }, (_, i) => i + 1)

interface Props {
  node: EnvelopeNode
  onResult(result: CommandResult): void
}

export function IconsEditor({ node, onResult }: Readonly<Props>): React.JSX.Element {
  const runCommand = useDocuments((s) => s.runCommand)
  return (
    <IconSlots
      icons={iconsOf(node)}
      onChange={(icons) => onResult(runCommand(setIcons, { path: node.path, icons }))}
      testId="item-icons"
      slotTestId="item-icon"
    />
  )
}

/** The four icon slots, each a signal picker; `onChange` gets all four. */
export function IconSlots({
  icons,
  onChange,
  testId,
  slotTestId
}: Readonly<{
  icons: readonly (SignalValue | undefined)[]
  onChange(icons: (SignalValue | undefined)[]): void
  testId: string
  /** Slot `n` gets `<slotTestId>-<n>`. */
  slotTestId: string
}>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const set = (slot: number, signal: SignalValue | undefined): void => {
    const next = [...icons]
    next[slot] = signal
    onChange(next)
  }
  return (
    <div className="space-y-1 px-3 text-[12px]" data-testid={testId}>
      {SLOTS.map((n) => (
        <IconRow
          key={n}
          n={n}
          db={db}
          signal={icons[n - 1]}
          onSet={(s) => set(n - 1, s)}
          testId={`${slotTestId}-${n}`}
        />
      ))}
    </div>
  )
}

function IconRow({
  n,
  db,
  signal,
  onSet,
  testId
}: Readonly<{
  n: number
  db: PrototypeDb | null
  signal: SignalValue | undefined
  onSet(signal: SignalValue | undefined): void
  testId: string
}>): React.JSX.Element {
  return (
    <div className="flex items-center gap-1.5">
      <span className="w-3 shrink-0 text-right font-mono text-[10px] text-ink-muted">{n}</span>
      <div className="min-w-0 flex-1">
        <SignalField db={db} value={signal} onPick={onSet} placeholder="No icon" testId={testId} />
      </div>
      {signal && (
        <RemoveButton
          label={`Remove icon ${n}`}
          onClick={() => onSet(undefined)}
          testId={`${testId}-remove`}
        />
      )}
    </div>
  )
}

export function SnappingEditor({ node, onResult }: Readonly<Props>): React.JSX.Element {
  const runCommand = useDocuments((s) => s.runCommand)
  const snap = snappingOf(node.payload)
  const set = (patch: Partial<Snapping>): void =>
    onResult(runCommand(setSnapping, { path: node.path, ...snap, ...patch }))
  const size = (axis: 'x' | 'y', value: number | undefined): void => {
    if (value === undefined) return set({ grid: null })
    const grid = snap.grid ?? { x: value, y: value }
    set({ grid: { ...grid, [axis]: value } })
  }
  return (
    <div className="space-y-1 px-3 text-[12px]" data-testid="item-snapping">
      <div className="flex items-center gap-1.5">
        <span className="w-16 shrink-0 text-ink-muted">Grid size</span>
        <NumberField
          value={snap.grid?.x}
          min={1}
          width="w-14"
          placeholder="off"
          onCommit={(v) => size('x', v)}
          testId="snap-x"
        />
        ×
        <NumberField
          value={snap.grid?.y}
          min={1}
          width="w-14"
          placeholder="off"
          onCommit={(v) => size('y', v)}
          testId="snap-y"
        />
      </div>
      {snap.grid && (
        <Check
          checked={snap.absolute}
          label="Absolute snapping"
          onChange={(absolute) => set({ absolute })}
          testId="snap-absolute"
        />
      )}
      {snap.absolute && (
        <div className="flex items-center gap-1.5">
          <span className="w-16 shrink-0 text-ink-muted">Offset</span>
          <NumberField
            value={snap.offset.x}
            width="w-14"
            onCommit={(v) => set({ offset: { ...snap.offset, x: v ?? 0 } })}
            testId="snap-offset-x"
          />
          ,
          <NumberField
            value={snap.offset.y}
            width="w-14"
            onCommit={(v) => set({ offset: { ...snap.offset, y: v ?? 0 } })}
            testId="snap-offset-y"
          />
        </div>
      )}
    </div>
  )
}
