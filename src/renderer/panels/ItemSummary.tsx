import type { JsonObject, RootKind } from '@core/codec'
import { rootKind, rootPayload } from '@core/codec'
import { Icon } from '../components/Icon'
import { KindBadge } from '../components/KindBadge'
import { RichText } from '../components/RichText'
import type { OpenDocument } from '../store/documents'

/**
 * The shown item at the top of the Contents section (04 § Layout): its kind,
 * icons, label and entity count. A document is always one blueprint or
 * planner; books live in the library as folders (08 § Folders and books).
 */
export function ItemSummary({ doc }: Readonly<{ doc: OpenDocument }>): React.JSX.Element {
  const kind = rootKind(doc.envelope)
  const payload = rootPayload(doc.envelope)
  const label = typeof payload['label'] === 'string' ? payload['label'] : ''
  const entities = Array.isArray(payload['entities']) ? payload['entities'].length : null
  const icons = itemIcons(payload)
  return (
    <div
      className="flex items-center gap-1.5 py-[3px] pr-2 pl-2 text-[12px]"
      data-testid="item-summary"
    >
      <KindBadge kind={kind} />
      {icons.length > 0 && (
        <span className="flex shrink-0 gap-px">
          {icons.map((icon) => (
            <Icon key={icon.index} kind={icon.type} name={icon.name} size={14} fallback="none" />
          ))}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate">
        {label ? (
          <RichText text={label} />
        ) : (
          <span className="text-ink-muted italic">{untitled(kind)}</span>
        )}
      </span>
      {entities !== null && (
        <span className="shrink-0 text-[10px] text-ink-muted" title="Entities">
          {entities}
        </span>
      )}
    </div>
  )
}

/** The item's own icons (up to 4 signals chosen in game), in slot order. */
function itemIcons(
  payload: JsonObject
): { index: number; type: string | undefined; name: string }[] {
  const settings = payload['settings'] as JsonObject | undefined
  let raw: unknown[] = []
  if (Array.isArray(payload['icons'])) raw = payload['icons']
  else if (Array.isArray(settings?.['icons'])) raw = settings['icons'] as unknown[]
  return raw
    .flatMap((icon) => {
      const i = icon as { index?: unknown; signal?: { type?: unknown; name?: unknown } }
      return typeof i.index === 'number' && typeof i.signal?.name === 'string'
        ? [
            {
              index: i.index,
              type: typeof i.signal.type === 'string' ? i.signal.type : undefined,
              name: i.signal.name
            }
          ]
        : []
    })
    .sort((a, b) => a.index - b.index)
    .slice(0, 4)
}

function untitled(kind: RootKind): string {
  switch (kind) {
    case 'blueprint':
      return 'Untitled blueprint'
    case 'blueprint_book':
      return 'Untitled book'
    case 'deconstruction_planner':
      return 'Deconstruction planner'
    case 'upgrade_planner':
      return 'Upgrade planner'
  }
}
