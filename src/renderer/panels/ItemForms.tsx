import { iconsOf, setIcons, setSnapping, snappingOf, type Snapping } from '@core/edit'
import type { EnvelopeNode } from '@core/model'
import { NumberField } from '../components/NumberField'
import { useAssets } from '../store/assets'
import { useDocuments, type CommandResult } from '../store/documents'
import { Check, RemoveButton, SignalField } from './FormParts'

/**
 * Inspector forms of the shown item (docs/spec/05-editing.md § Blueprint and
 * book commands): its icons, and a blueprint's grid snapping.
 */

interface Props {
  node: EnvelopeNode
  onResult(result: CommandResult): void
}

export function IconsEditor({ node, onResult }: Readonly<Props>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const runCommand = useDocuments((s) => s.runCommand)
  const icons = iconsOf(node)
  const set = (slot: number, signal: (typeof icons)[number]): void => {
    const next = [...icons]
    next[slot] = signal
    onResult(runCommand(setIcons, { path: node.path, icons: next }))
  }
  return (
    <div className="space-y-1 px-3 text-[12px]" data-testid="item-icons">
      {icons.map((signal, slot) => (
        <div key={slot} className="flex items-center gap-1.5">
          <span className="w-3 shrink-0 text-right font-mono text-[10px] text-ink-muted">
            {slot + 1}
          </span>
          <div className="min-w-0 flex-1">
            <SignalField
              db={db}
              value={signal}
              onPick={(picked) => set(slot, picked && { ...picked })}
              placeholder="No icon"
              testId={`item-icon-${slot + 1}`}
            />
          </div>
          {signal && (
            <RemoveButton
              label={`Remove icon ${slot + 1}`}
              onClick={() => set(slot, undefined)}
              testId={`item-icon-${slot + 1}-remove`}
            />
          )}
        </div>
      ))}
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
