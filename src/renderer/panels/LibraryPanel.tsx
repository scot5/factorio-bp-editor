import { SharedScenarios } from './SharedScenarios'
import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import {
  entryPath,
  folderChildren,
  folderEntryCount,
  searchLibrary,
  variantsOf,
  type LibraryEntry,
  type LibraryFolder,
  type LibraryResult
} from '@core/library'
import { KindBadge } from '../components/KindBadge'
import { NewVariantDialog } from '../components/NewVariantDialog'
import { VariantBookDialog } from '../components/VariantBookDialog'
import { useDocuments } from '../store/documents'
import { detachVariant, openEntry, useLibrary, type LibraryOutcome } from '../store/library'

/**
 * The Library tool window (docs/spec/08-library.md § Library panel): folders
 * and entries, search, open, rename, delete, and moving by drag and drop.
 * A blueprint's variants are listed under it (docs/spec/10-variants.md § Library).
 */

type Item = { kind: 'entry' | 'folder'; id: string }

const DRAG_TYPE = 'application/x-fbe-library'

interface PanelActions {
  renaming: Item | null
  startRename(item: Item): void
  commitRename(item: Item, name: string | null): void
  askDelete(item: Item): void
  open(id: string): void
  drop(target: string | null, event: React.DragEvent): void
  newVariant(base: LibraryEntry): void
  exportVariants(base: string): void
  detach(id: string): void
}

export function LibraryPanel(): React.JSX.Element {
  const index = useLibrary((s) => s.index)
  const loaded = useLibrary((s) => s.loaded)
  const [query, setQuery] = useState('')
  const [renaming, setRenaming] = useState<Item | null>(null)
  const [confirm, setConfirm] = useState<{ item: Item; text: string } | null>(null)
  const [variantOf, setVariantOf] = useState<LibraryEntry | null>(null)
  const [bookOf, setBookOf] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void useLibrary.getState().refresh()
  }, [])

  const report = (result: LibraryOutcome): void => setError(result.ok ? null : result.message)
  const run = async (change: () => Promise<LibraryResult<unknown>>): Promise<void> =>
    report(await useLibrary.getState().run(change))

  const actions: PanelActions = {
    renaming,
    startRename: setRenaming,
    commitRename(item, name) {
      setRenaming(null)
      if (name === null) return
      void run(() =>
        item.kind === 'entry'
          ? window.api.library.renameEntry(item.id, name)
          : window.api.library.renameFolder(item.id, name)
      )
    },
    askDelete(item) {
      setConfirm({ item, text: deleteQuestion(item) })
    },
    open(id) {
      void openEntry(id).then(report)
    },
    drop(target, event) {
      const raw = event.dataTransfer.getData(DRAG_TYPE)
      if (!raw) return
      event.preventDefault()
      event.stopPropagation()
      const item = JSON.parse(raw) as Item
      if (item.kind === 'folder' && item.id === target) return
      void run(() =>
        item.kind === 'entry'
          ? window.api.library.moveEntry(item.id, target)
          : window.api.library.moveFolder(item.id, target)
      )
    },
    newVariant: setVariantOf,
    exportVariants: setBookOf,
    detach(id) {
      void detachVariant(id).then(report)
    }
  }

  function deleteQuestion(item: Item): string {
    if (item.kind === 'entry') {
      const title = index.entries.find((e) => e.id === item.id)?.title ?? 'this entry'
      const n = variantsOf(index, item.id).length
      if (n === 0) return `Delete “${title}” from the library?`
      const what = n === 1 ? 'its variant' : `its ${n} variants`
      return `Delete “${title}” and ${what} from the library?`
    }
    const name = index.folders.find((f) => f.id === item.id)?.name ?? 'this folder'
    const n = folderEntryCount(index, item.id)
    if (n === 0) return `Delete the folder “${name}”?`
    const what = n === 1 ? 'entry' : String(n) + ' entries'
    return `Delete the folder “${name}” and the ${what} in it?`
  }

  const remove = (item: Item): void => {
    setConfirm(null)
    void run(() =>
      item.kind === 'entry'
        ? window.api.library.removeEntry(item.id)
        : window.api.library.removeFolder(item.id)
    )
  }

  const newFolder = async (): Promise<void> => {
    const parent = useLibrary.getState().folder
    const result = await window.api.library.createFolder('New folder', parent)
    await useLibrary.getState().refresh()
    report(result)
    if (!result.ok) return
    if (parent && !useLibrary.getState().expanded[parent])
      useLibrary.getState().toggleFolder(parent)
    setRenaming({ kind: 'folder', id: result.value.id })
  }

  const results = query.trim() ? searchLibrary(index, query) : null
  const empty = loaded && index.entries.length === 0 && index.folders.length === 0

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="library-panel">
      <div className="flex items-center gap-1 px-2 pb-1.5">
        <input
          type="search"
          className="min-w-0 flex-1 rounded border border-edge bg-panel-2 px-2 py-1 text-[12px] outline-none focus:border-accent"
          placeholder="Search the library"
          aria-label="Search the library"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          data-testid="library-search"
        />
        <button
          className="btn shrink-0 px-1.5"
          title="New folder"
          aria-label="New folder"
          onClick={() => void newFolder()}
          data-testid="library-new-folder"
        >
          <span>+ Folder</span>
        </button>
      </div>
      {error && (
        <p role="alert" className="m-0 px-3 pb-1 text-danger">
          {error}
        </p>
      )}
      {confirm && (
        <div
          className="mx-2 mb-1.5 rounded border border-danger/50 p-2"
          data-testid="library-confirm"
        >
          <p className="m-0 pb-1.5">{confirm.text}</p>
          <div className="flex justify-end gap-1">
            <button className="btn" onClick={() => setConfirm(null)}>
              Cancel
            </button>
            <button
              className="btn text-danger"
              onClick={() => remove(confirm.item)}
              data-testid="library-confirm-delete"
            >
              Delete
            </button>
          </div>
        </div>
      )}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-1 pb-2"
        role="tree"
        aria-label="Library"
        tabIndex={-1}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => actions.drop(null, e)}
        // A click on the empty area below the tree, or Escape, selects the root.
        onClick={(e) => {
          if (e.target === e.currentTarget) useLibrary.getState().selectFolder(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') useLibrary.getState().selectFolder(null)
        }}
      >
        {empty && (
          <p className="m-0 px-2 text-ink-muted">
            Nothing saved yet. Save a blueprint (Ctrl+S) to keep it here.
          </p>
        )}
        {results?.length === 0 && <p className="m-0 px-2 text-ink-muted">Nothing matches.</p>}
        {results?.map((entry) => (
          <EntryRow key={entry.id} entry={entry} depth={0} actions={actions} showPath />
        ))}
        {!results && <FolderContents parent={null} depth={0} actions={actions} />}
      </div>
      <SharedScenarios />
      {variantOf && (
        <NewVariantDialog
          base={variantOf.id}
          title={variantOf.title}
          onClose={() => setVariantOf(null)}
        />
      )}
      {bookOf && <VariantBookDialog base={bookOf} onClose={() => setBookOf(null)} />}
    </div>
  )
}

function FolderContents({
  parent,
  depth,
  actions
}: Readonly<{ parent: string | null; depth: number; actions: PanelActions }>): React.JSX.Element {
  const index = useLibrary((s) => s.index)
  const { folders, entries } = folderChildren(index, parent)
  return (
    <>
      {folders.map((folder) => (
        <FolderNode key={folder.id} folder={folder} depth={depth} actions={actions} />
      ))}
      {entries.map((entry) => (
        <EntryRow key={entry.id} entry={entry} depth={depth} actions={actions} />
      ))}
    </>
  )
}

function FolderNode({
  folder,
  depth,
  actions
}: Readonly<{ folder: LibraryFolder; depth: number; actions: PanelActions }>): React.JSX.Element {
  const open = useLibrary((s) => s.expanded[folder.id] ?? false)
  const selected = useLibrary((s) => s.folder === folder.id)
  const item: Item = { kind: 'folder', id: folder.id }
  return (
    <>
      <Row
        item={item}
        depth={depth}
        selected={selected}
        expanded={open}
        actions={actions}
        name={folder.name}
        testId="library-folder"
        onActivate={() => {
          useLibrary.getState().selectFolder(folder.id)
          useLibrary.getState().toggleFolder(folder.id)
        }}
        onDrop={(e) => actions.drop(folder.id, e)}
      >
        <span aria-hidden className="w-3 shrink-0 text-ink-muted">
          {open ? '▾' : '▸'}
        </span>
      </Row>
      {open && <FolderContents parent={folder.id} depth={depth + 1} actions={actions} />}
    </>
  )
}

function EntryRow({
  entry,
  depth,
  actions,
  showPath = false
}: Readonly<{
  entry: LibraryEntry
  depth: number
  actions: PanelActions
  showPath?: boolean
}>): React.JSX.Element {
  const index = useLibrary((s) => s.index)
  const open = useLibrary((s) => s.expanded[entry.id] ?? false)
  const isOpen = useDocuments((s) =>
    s.documents.some((d) => d.libraryId === entry.id && d.id === s.activeId)
  )
  const isVariant = entry.kind === 'variant'
  // Search results list variants on their own, with their base in the path.
  const variants = showPath || isVariant ? [] : variantsOf(index, entry.id)
  const path = showPath ? entryPath(index, entry) : ''
  return (
    <>
      <Row
        item={{ kind: 'entry', id: entry.id }}
        depth={depth}
        selected={isOpen}
        expanded={variants.length ? open : undefined}
        movable={!isVariant}
        actions={actions}
        name={entry.title}
        testId={isVariant ? 'library-variant' : 'library-entry'}
        onActivate={() => actions.open(entry.id)}
        detail={path || savedAgo(entry.updatedAt)}
        buttons={<EntryButtons entry={entry} actions={actions} />}
      >
        {variants.length > 0 && (
          <button
            className="w-3 shrink-0 text-ink-muted hover:text-ink"
            aria-label={
              open ? `Hide the variants of ${entry.title}` : `Show the variants of ${entry.title}`
            }
            onClick={(e) => {
              e.stopPropagation()
              useLibrary.getState().toggleFolder(entry.id)
            }}
            // Enter clicks the button, not the row (which would open the entry).
            onKeyDown={(e) => e.stopPropagation()}
            data-testid="library-variants-toggle"
          >
            <span aria-hidden>{open ? '▾' : '▸'}</span>
          </button>
        )}
        <KindBadge kind={entry.kind} />
      </Row>
      {open &&
        variants.map((variant) => (
          <EntryRow key={variant.id} entry={variant} depth={depth + 1} actions={actions} />
        ))}
    </>
  )
}

/**
 * Hover buttons of an entry besides rename and delete: New variant and, with
 * variants, Export with variants; or Detach variant.
 */
function EntryButtons({
  entry,
  actions
}: Readonly<{ entry: LibraryEntry; actions: PanelActions }>): React.JSX.Element | null {
  const hasVariants = useLibrary((s) => variantsOf(s.index, entry.id).length > 0)
  if (entry.kind === 'blueprint')
    return (
      <>
        {hasVariants && (
          <button
            className="px-0.5 text-ink-muted hover:text-ink"
            title="Export with variants: one book with the blueprint and its variants"
            aria-label={`Export ${entry.title} with its variants`}
            onClick={(e) => {
              e.stopPropagation()
              actions.exportVariants(entry.id)
            }}
            data-testid="library-export-variants"
          >
            <span aria-hidden>⇪</span>
          </button>
        )}
        <button
          className="px-0.5 text-ink-muted hover:text-ink"
          title="New variant"
          aria-label={`New variant of ${entry.title}`}
          onClick={(e) => {
            e.stopPropagation()
            actions.newVariant(entry)
          }}
          data-testid="library-new-variant"
        >
          <span aria-hidden>⧉</span>
        </button>
      </>
    )
  if (entry.kind === 'variant')
    return (
      <button
        className="px-0.5 text-ink-muted hover:text-ink"
        title="Detach variant: save it as a blueprint of its own"
        aria-label={`Detach ${entry.title}`}
        onClick={(e) => {
          e.stopPropagation()
          actions.detach(entry.id)
        }}
        data-testid="library-detach-variant"
      >
        <span aria-hidden>⇱</span>
      </button>
    )
  return null
}

/** One tree row: rename in place (F2), delete (Delete), drag to move, activate with a double-click or Enter. */
function Row({
  item,
  depth,
  selected,
  expanded,
  movable = true,
  actions,
  name,
  testId,
  detail,
  buttons,
  onActivate,
  onDrop,
  children
}: Readonly<{
  item: Item
  depth: number
  selected: boolean
  /** Folders, and blueprints with variants: whether they are open. */
  expanded?: boolean
  /** Whether it can be dragged to another folder (variants move with their base). */
  movable?: boolean
  actions: PanelActions
  name: string
  testId: string
  detail?: string
  /** More hover buttons, before Rename and Delete. */
  buttons?: React.ReactNode
  onActivate(): void
  onDrop?(event: React.DragEvent): void
  children: React.ReactNode
}>): React.JSX.Element {
  const renaming = actions.renaming?.kind === item.kind && actions.renaming.id === item.id
  const onKeyDown = (event: React.KeyboardEvent): void => {
    // Keys on a hover button belong to the button (Enter clicks it), not the row.
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter') onActivate()
    else if (event.key === 'F2') actions.startRename(item)
    else if (event.key === 'Delete') actions.askDelete(item)
    else return
    event.preventDefault()
  }
  return (
    <div
      className={clsx(
        'group flex items-center gap-1.5 rounded px-1.5 py-0.5',
        selected ? 'bg-accent/15 text-ink' : 'hover:bg-white/5'
      )}
      style={{ paddingLeft: 6 + depth * 14 }}
      role="treeitem"
      aria-selected={selected}
      aria-expanded={expanded}
      tabIndex={0}
      draggable={movable && !renaming}
      onDragStart={(e) => e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(item))}
      onDragOver={onDrop ? (e) => e.preventDefault() : undefined}
      onDrop={onDrop}
      onDoubleClick={item.kind === 'entry' ? onActivate : undefined}
      onClick={item.kind === 'folder' ? onActivate : undefined}
      onKeyDown={renaming ? undefined : onKeyDown}
      data-testid={testId}
      data-id={item.id}
    >
      {children}
      {renaming ? (
        <RenameField name={name} onDone={(value) => actions.commitRename(item, value)} />
      ) : (
        <span className="min-w-0 flex-1 truncate" title={name}>
          {name}
        </span>
      )}
      {detail && !renaming && (
        <span className="shrink-0 text-[10px] text-ink-muted group-focus-within:hidden group-hover:hidden">
          {detail}
        </span>
      )}
      {!renaming && (
        <span className="hidden shrink-0 gap-0.5 group-focus-within:flex group-hover:flex">
          {buttons}
          <button
            className="px-0.5 text-ink-muted hover:text-ink"
            title="Rename (F2)"
            aria-label={`Rename ${name}`}
            onClick={(e) => {
              e.stopPropagation()
              actions.startRename(item)
            }}
          >
            <span aria-hidden>✎</span>
          </button>
          <button
            className="px-0.5 text-ink-muted hover:text-danger"
            title="Delete (Del)"
            aria-label={`Delete ${name}`}
            onClick={(e) => {
              e.stopPropagation()
              actions.askDelete(item)
            }}
          >
            <span aria-hidden>✕</span>
          </button>
        </span>
      )}
    </div>
  )
}

/** Inline rename: Enter commits, Escape cancels, leaving the field commits. */
function RenameField({
  name,
  onDone
}: Readonly<{ name: string; onDone(value: string | null): void }>): React.JSX.Element {
  const [value, setValue] = useState(name)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [])
  // Enter or Escape ends the edit; the blur that follows must not end it again.
  const done = useRef(false)
  const finish = (result: string | null): void => {
    if (done.current) return
    done.current = true
    onDone(result)
  }
  const commit = (): void => finish(value.trim() && value !== name ? value : null)
  return (
    <input
      ref={field}
      value={value}
      maxLength={100}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') commit()
        else if (e.key === 'Escape') finish(null)
      }}
      onBlur={commit}
      className="min-w-0 flex-1 rounded border border-accent bg-panel-2 px-1 outline-none"
      data-testid="library-rename-input"
    />
  )
}

/** "12:04" today, else the date. */
function savedAgo(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const today = new Date().toDateString() === date.toDateString()
  return today
    ? date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString()
}
