import clsx from 'clsx'
import { useMemo, useState } from 'react'
import {
  displayName,
  paletteFallback,
  paletteFromDb,
  searchPalette,
  type PaletteEntry,
  type PaletteGroup,
  type PrototypeDb
} from '@core/prototypes'
import { CATEGORY_LABELS } from '../canvas/colors'
import { Icon } from '../components/Icon'
import { useAssets } from '../store/assets'
import { useTool } from '../store/tool'

/**
 * The place tool's palette (docs/spec/05-editing.md § Palette): tabs and rows
 * like the game's crafting menu, and a search over display and internal
 * names. Picking an entry holds it on the cursor; the canvas shows its ghost.
 */
export function Palette({
  searchRef
}: Readonly<{ searchRef: React.RefObject<HTMLInputElement | null> }>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const groups = useMemo(() => (db ? paletteFromDb(db) : paletteFallback()), [db])
  const [tab, setTab] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const place = useTool((s) => s.place)
  const tile = useTool((s) => s.tile)
  const isActive = (entry: PaletteEntry): boolean =>
    entry.tile ? tile === entry.tile : place?.entity === entry.entity
  const nameOf = useMemo(() => entryName(db), [db])
  const results = useMemo(() => searchPalette(groups, query, nameOf), [groups, query, nameOf])
  const group = groups.find((g) => g.name === tab) ?? groups[0]
  // Tile items take the tile brush (05 § Tiles); the rest the place tool.
  const pick = (entry: PaletteEntry): void => {
    if (entry.tile) useTool.getState().setTile(entry.tile)
    else useTool.getState().setPlace({ item: entry.item, entity: entry.entity })
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && results[0]) {
      pick(results[0])
      event.currentTarget.blur()
    } else if (event.key === 'Escape') {
      setQuery('')
      event.currentTarget.blur()
    } else {
      return
    }
    event.preventDefault()
  }

  return (
    <div className="flex min-h-0 flex-col" data-testid="palette">
      <div className="px-2 pb-1.5">
        <input
          ref={searchRef}
          type="search"
          className="w-full rounded border border-edge bg-panel-2 px-2 py-1 text-[12px] outline-none focus:border-accent"
          placeholder="Search entities (B)"
          aria-label="Search entities"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          data-testid="palette-search"
        />
      </div>
      {query.trim() ? (
        <section className="min-h-0 flex-1 overflow-y-auto px-1" aria-label="Search results">
          {results.length === 0 && <p className="px-2 text-ink-muted">No entity matches.</p>}
          {results.map((entry) => (
            <EntryRow
              key={entry.entity}
              entry={entry}
              name={nameOf(entry)}
              active={isActive(entry)}
              onPick={pick}
            />
          ))}
        </section>
      ) : (
        <>
          <GroupTabs groups={groups} current={group?.name} db={db} onSelect={setTab} />
          <div className="min-h-0 flex-1 overflow-y-auto px-1 pt-1">
            {group?.subgroups.map((row) => {
              const entries = row.entries.filter((e) => !e.hidden)
              if (!entries.length) return null
              return db ? (
                <div key={row.name} className="flex flex-wrap" data-testid="palette-row">
                  {entries.map((entry) => (
                    <EntryButton
                      key={entry.entity}
                      entry={entry}
                      name={nameOf(entry)}
                      active={isActive(entry)}
                      onPick={pick}
                    />
                  ))}
                </div>
              ) : (
                <div key={row.name} data-testid="palette-row">
                  {entries.map((entry) => (
                    <EntryRow
                      key={entry.entity}
                      entry={entry}
                      name={entry.entity}
                      active={isActive(entry)}
                      onPick={pick}
                    />
                  ))}
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}

function entryName(db: PrototypeDb | null): (entry: PaletteEntry) => string {
  return (entry) => displayName(db, 'item', entry.item)
}

function GroupTabs({
  groups,
  current,
  db,
  onSelect
}: Readonly<{
  groups: readonly PaletteGroup[]
  current: string | undefined
  db: PrototypeDb | null
  onSelect(name: string): void
}>): React.JSX.Element {
  return (
    <div className="flex flex-wrap gap-0.5 border-b border-edge px-1 pb-1" role="tablist">
      {groups.map((g) => {
        const title = g.itemGroup
          ? displayName(db, 'item-group', g.name)
          : (CATEGORY_LABELS[g.name as keyof typeof CATEGORY_LABELS] ?? g.name)
        return (
          <button
            key={g.name}
            role="tab"
            aria-selected={g.name === current}
            title={title}
            className={clsx(
              'grid min-w-9 place-content-center rounded border px-1 py-0.5',
              g.name === current
                ? 'border-accent/70 bg-panel-3'
                : 'border-transparent hover:bg-white/5'
            )}
            onClick={() => onSelect(g.name)}
            data-testid={`palette-group-${g.name}`}
          >
            {g.itemGroup && db?.icons['item-group']?.includes(g.name) ? (
              <Icon kind="item-group" name={g.name} size={28} fallback="none" />
            ) : (
              <span className="text-[11px]">{title}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}

interface EntryProps {
  entry: PaletteEntry
  name: string
  active: boolean
  onPick(entry: PaletteEntry): void
}

function EntryButton({ entry, name, active, onPick }: Readonly<EntryProps>): React.JSX.Element {
  return (
    <button
      title={name}
      aria-label={name}
      aria-pressed={active}
      className={clsx(
        'grid size-9 place-content-center rounded border',
        active ? 'border-accent bg-accent/20' : 'border-transparent hover:bg-white/10'
      )}
      onClick={() => onPick(entry)}
      data-testid={`palette-entry-${entry.entity}`}
    >
      <Icon kind="item" name={entry.item} size={28} />
    </button>
  )
}

function EntryRow({ entry, name, active, onPick }: Readonly<EntryProps>): React.JSX.Element {
  return (
    <button
      aria-pressed={active}
      className={clsx(
        'flex w-full items-center gap-1.5 rounded px-1.5 py-0.5 text-left',
        active ? 'bg-accent/20 text-ink' : 'hover:bg-white/5'
      )}
      onClick={() => onPick(entry)}
      data-testid={`palette-entry-${entry.entity}`}
    >
      <Icon kind="item" name={entry.item} size={20} fallback="none" />
      <span className="truncate">{name}</span>
      {entry.hidden && <span className="ml-auto shrink-0 text-[10px] text-ink-muted">hidden</span>}
    </button>
  )
}
