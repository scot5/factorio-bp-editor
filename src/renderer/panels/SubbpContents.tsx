import { useMemo } from 'react'
import type { Instance } from '@core/subbp'
import type { OpenDocument } from '../store/documents'
import { useLibrary } from '../store/library'
import { selectInstances, shownInstances, sourceEntry } from '../store/subbp'

interface Group {
  source: string
  title: string
  variant: boolean
  missing: boolean
  instances: Instance[]
}

/**
 * Contents › Sub-blueprints (docs/spec/11-sub-blueprints.md § Canvas and UI):
 * the instances of the shown blueprint by source, with their state. Clicking
 * a source selects all its instances; clicking a row selects one.
 */
export function SubbpContents({ doc }: Readonly<{ doc: OpenDocument }>): React.JSX.Element | null {
  const index = useLibrary((s) => s.index)
  const list = shownInstances(doc)
  const groups = useMemo(() => {
    const out = new Map<string, Group>()
    for (const instance of list) {
      let group = out.get(instance.source)
      if (!group) {
        const entry = sourceEntry(index, instance)
        group = {
          source: instance.source,
          title: entry?.title ?? instance.title,
          variant: entry?.kind === 'variant',
          missing: !entry,
          instances: []
        }
        out.set(instance.source, group)
      }
      group.instances.push(instance)
    }
    return [...out.values()].sort((a, b) => a.title.localeCompare(b.title))
  }, [list, index])
  if (!groups.length) return null

  return (
    <div data-testid="subbp-contents">
      <div className="panel-title mt-1">Sub-blueprints</div>
      <ul className="m-0 p-0 pb-1 text-[12px]">
        {groups.map((group) => (
          <li key={group.source} className="list-none">
            <button
              className="flex w-full items-baseline justify-between gap-2 px-3 py-0.5 text-left hover:bg-panel-2"
              onClick={() => selectInstances(group.instances.map((i) => i.id))}
              title="Select all of them"
              data-testid="subbp-contents-source"
            >
              <span className="truncate">
                {group.title}
                {group.variant && <span className="text-ink-muted"> · variant</span>}
              </span>
              <span className={group.missing ? 'text-danger' : 'font-mono text-ink-muted'}>
                {group.missing ? 'missing' : group.instances.length}
              </span>
            </button>
            <ul className="m-0 p-0">
              {group.instances.map((instance, n) => (
                <li key={instance.id} className="list-none">
                  <button
                    className="w-full truncate py-px pr-3 pl-6 text-left text-ink-muted hover:bg-panel-2 hover:text-ink"
                    onClick={() => selectInstances([instance.id])}
                    data-testid="subbp-contents-row"
                  >
                    #{n + 1} at {instance.placement.offset.x}, {instance.placement.offset.y}
                  </button>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  )
}
