import { SharedScenarios } from './SharedScenarios'
import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import {
  entryPath,
  folderEntryCount,
  searchLibrary,
  slotChildren,
  variantsOf,
  type LibraryEntry,
  type LibraryFolder,
  type LibraryResult
} from '@core/library'
import { FolderBookDialog } from '../components/FolderBookDialog'
import { FolderExportDialog } from '../components/FolderExportDialog'
import { FolderReplaceDialog } from '../components/FolderReplaceDialog'
import { KindBadge } from '../components/KindBadge'
import { NewVariantDialog } from '../components/NewVariantDialog'
import { VariantBookDialog } from '../components/VariantBookDialog'
import { directUsers } from '@core/subbp'
import { LIBRARY_DRAG_TYPE } from '../library-drag'
import type { CommandResult } from '../store/documents'
import { useDocuments } from '../store/documents'
import { detachVariant, openEntry, useLibrary, type LibraryOutcome } from '../store/library'
import { useBookImport } from '../store/book-import'
import { moveTo, setActiveSlot, type LibraryDropTarget } from '../store/library-books'
import { takeSubBlueprint } from '../store/subbp'

/**
 * The Library tool window (docs/spec/08-library.md § Library panel): folders
 * and entries, search, open, rename, delete, and moving by drag and drop.
 * A blueprint's variants are listed under it (docs/spec/10-variants.md § Library).
 * Blueprints and variants are placed as sub-blueprints with a button or by
 * dragging them onto the canvas (11 § Canvas and UI).
 */

type Item = { kind: 'entry' | 'folder'; id: string }

interface PanelActions {
  renaming: Item | null
  startRename(item: Item): void
  commitRename(item: Item, name: string | null): void
  askDelete(item: Item): void
  open(id: string): void
  drop(target: LibraryDropTarget, event: React.DragEvent): void
  /** Makes a child the slot its folder's book opens on. */
  makeActive(folder: string, slot: number): void
  bookDetails(folder: LibraryFolder): void
  exportFolder(folder: LibraryFolder): void
  replaceFolder(folder: LibraryFolder): void
  newVariant(base: LibraryEntry): void
  exportVariants(base: string): void
  detach(id: string): void
  place(id: string): void
  showUsers(entry: LibraryEntry): void
}

export function LibraryPanel(): React.JSX.Element {
  const index = useLibrary((s) => s.index)
  const loaded = useLibrary((s) => s.loaded)
  const [query, setQuery] = useState('')
  const [renaming, setRenaming] = useState<Item | null>(null)
  const [confirm, setConfirm] = useState<{ item: Item; text: string } | null>(null)
  const [variantOf, setVariantOf] = useState<LibraryEntry | null>(null)
  const [bookOf, setBookOf] = useState<string | null>(null)
  const [usersOf, setUsersOf] = useState<LibraryEntry | null>(null)
  const [detailsOf, setDetailsOf] = useState<LibraryFolder | null>(null)
  const [exportOf, setExportOf] = useState<LibraryFolder | null>(null)
  const [replaceOf, setReplaceOf] = useState<LibraryFolder | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void useLibrary.getState().refresh()
  }, [])

  const report = (result: LibraryOutcome | CommandResult): void =>
    setError(result.ok ? ('warning' in result && result.warning) || null : result.message)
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
      const raw = event.dataTransfer.getData(LIBRARY_DRAG_TYPE)
      if (!raw) return
      event.preventDefault()
      event.stopPropagation()
      const item = JSON.parse(raw) as Item
      if (item.kind === 'folder' && target.kind === 'into' && item.id === target.folder) return
      // Variants are dragged only onto the canvas: they move with their base.
      if (index.entries.find((e) => e.id === item.id)?.kind === 'variant') return
      void moveTo(item, target).then(report)
    },
    makeActive(folder, slot) {
      void setActiveSlot(folder, slot).then(report)
    },
    bookDetails: setDetailsOf,
    exportFolder: setExportOf,
    replaceFolder: setReplaceOf,
    newVariant: setVariantOf,
    exportVariants: setBookOf,
    detach(id) {
      void detachVariant(id).then(report)
    },
    place(id) {
      void takeSubBlueprint(id).then(report)
    },
    showUsers: setUsersOf
  }

  function deleteQuestion(item: Item): string {
    if (item.kind === 'entry') {
      const title = index.entries.find((e) => e.id === item.id)?.title ?? 'this entry'
      const n = variantsOf(index, item.id).length
      const what = n === 1 ? 'its variant' : `its ${n} variants`
      const question =
        n === 0
          ? `Delete “${title}” from the library?`
          : `Delete “${title}” and ${what} from the library?`
      return question + usedByNote(directUsers(index, item.id).length)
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
        <button
          className="btn shrink-0 px-1.5"
          title="Import a blueprint book: it becomes a folder in the selected folder"
          aria-label="Import a blueprint book"
          onClick={() => useBookImport.getState().ask('')}
          data-testid="library-import-book"
        >
          <span>+ Book</span>
        </button>
      </div>
      {error && (
        <p role="alert" className="m-0 px-3 pb-1 text-danger">
          {error}
        </p>
      )}
      <LibraryNotice />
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
        onDrop={(e) => actions.drop({ kind: 'into', folder: null }, e)}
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
      {detailsOf && <FolderBookDialog folder={detailsOf} onClose={() => setDetailsOf(null)} />}
      {exportOf && <FolderExportDialog folder={exportOf} onClose={() => setExportOf(null)} />}
      {replaceOf && <FolderReplaceDialog folder={replaceOf} onClose={() => setReplaceOf(null)} />}
      {usersOf && (
        <UsedByBox
          entry={usersOf}
          onOpen={(id) => actions.open(id)}
          onClose={() => setUsersOf(null)}
        />
      )}
    </div>
  )
}

/** A one-time notice from the library, e.g. that book entries became folders. */
function LibraryNotice(): React.JSX.Element | null {
  const notice = useLibrary((s) => s.notice)
  if (!notice) return null
  return (
    <div
      className="mx-2 mb-1.5 flex items-start gap-1.5 rounded border border-accent/50 p-2"
      data-testid="library-notice"
    >
      <output className="m-0 block flex-1">{notice}</output>
      <button
        className="btn shrink-0 px-1.5"
        aria-label="Dismiss"
        title="Dismiss"
        onClick={() => useLibrary.getState().dismissNotice()}
      >
        <span>✕</span>
      </button>
    </div>
  )
}

function FolderContents({
  parent,
  depth,
  actions
}: Readonly<{ parent: string | null; depth: number; actions: PanelActions }>): React.JSX.Element {
  const index = useLibrary((s) => s.index)
  const book = parent === null ? undefined : index.folders.find((f) => f.id === parent)?.book
  const active = typeof book?.['active_index'] === 'number' ? book['active_index'] : undefined
  return (
    <>
      {slotChildren(index, parent).map((child) => {
        const place: SlotPlace = { parent, slot: child.slot, active: child.slot === active }
        return child.type === 'folder' ? (
          <FolderNode
            key={child.folder.id}
            folder={child.folder}
            depth={depth}
            place={place}
            actions={actions}
          />
        ) : (
          <EntryRow
            key={child.entry.id}
            entry={child.entry}
            depth={depth}
            place={place}
            actions={actions}
          />
        )
      })}
    </>
  )
}

/** Where a row sits in its folder: its slot, and whether the folder's book opens on it. */
interface SlotPlace {
  parent: string | null
  slot: number
  active: boolean
}

function FolderNode({
  folder,
  depth,
  place,
  actions
}: Readonly<{
  folder: LibraryFolder
  depth: number
  place: SlotPlace
  actions: PanelActions
}>): React.JSX.Element {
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
        place={place}
        into={folder.id}
        buttons={<FolderButtons folder={folder} actions={actions} />}
        onActivate={() => {
          useLibrary.getState().selectFolder(folder.id)
          useLibrary.getState().toggleFolder(folder.id)
        }}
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
  place,
  actions,
  showPath = false
}: Readonly<{
  entry: LibraryEntry
  depth: number
  /** Its slot in its folder; none for variants and search results (they cannot be dropped on). */
  place?: SlotPlace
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
        actions={actions}
        name={entry.title}
        testId={isVariant ? 'library-variant' : 'library-entry'}
        onActivate={() => actions.open(entry.id)}
        place={place}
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
        {entry.uses?.length ? (
          <span
            className="order-last shrink-0 text-[10px] text-ink-muted"
            title="Sub-blueprints come from this many library entries"
            data-testid="library-uses"
          >
            uses {entry.uses.length}
          </span>
        ) : null}
      </Row>
      {open &&
        variants.map((variant) => (
          <EntryRow key={variant.id} entry={variant} depth={depth + 1} actions={actions} />
        ))}
    </>
  )
}

/** Hover buttons of a folder: its book details, Export as book, and Replace from book string. */
function FolderButtons({
  folder,
  actions
}: Readonly<{ folder: LibraryFolder; actions: PanelActions }>): React.JSX.Element {
  return (
    <>
      <button
        className="px-0.5 text-ink-muted hover:text-ink"
        title="Book details: the description and icons it exports with"
        aria-label={`Book details of ${folder.name}`}
        onClick={(e) => {
          e.stopPropagation()
          actions.bookDetails(folder)
        }}
        data-testid="library-folder-details"
      >
        <span aria-hidden>ⓘ</span>
      </button>
      <button
        className="px-0.5 text-ink-muted hover:text-ink"
        title="Export as book"
        aria-label={`Export ${folder.name} as a book`}
        onClick={(e) => {
          e.stopPropagation()
          actions.exportFolder(folder)
        }}
        data-testid="library-export-folder"
      >
        <span aria-hidden>⇪</span>
      </button>
      <button
        className="px-0.5 text-ink-muted hover:text-ink"
        title="Replace from book string: the book's items replace the entries they match"
        aria-label={`Replace ${folder.name} from a book string`}
        onClick={(e) => {
          e.stopPropagation()
          actions.replaceFolder(folder)
        }}
        data-testid="library-replace-folder"
      >
        <span aria-hidden>⟲</span>
      </button>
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
  const used = useLibrary((s) => directUsers(s.index, entry.id).length > 0)
  const common = (
    <>
      {used && (
        <button
          className="px-0.5 text-ink-muted hover:text-ink"
          title="Used by…: the blueprints that hold it as a sub-blueprint"
          aria-label={`Blueprints that use ${entry.title}`}
          onClick={(e) => {
            e.stopPropagation()
            actions.showUsers(entry)
          }}
          data-testid="library-used-by"
        >
          <span aria-hidden>⇠</span>
        </button>
      )}
      <button
        className="px-0.5 text-ink-muted hover:text-ink"
        title="Place as sub-blueprint (or drag it onto the canvas)"
        aria-label={`Place ${entry.title} as a sub-blueprint`}
        onClick={(e) => {
          e.stopPropagation()
          actions.place(entry.id)
        }}
        data-testid="library-place"
      >
        <span aria-hidden>⊕</span>
      </button>
    </>
  )
  if (entry.kind === 'blueprint')
    return (
      <>
        {common}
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
      <>
        {common}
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
      </>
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
  place,
  into,
  onActivate,
  children
}: Readonly<{
  item: Item
  depth: number
  selected: boolean
  /** Folders, and blueprints with variants: whether they are open. */
  expanded?: boolean
  /** Whether it can be dragged (to another folder, or an entry onto the canvas). */
  movable?: boolean
  actions: PanelActions
  name: string
  testId: string
  detail?: string
  /** More hover buttons, before Rename and Delete. */
  buttons?: React.ReactNode
  /** Its slot in its folder: a drop above or below it takes the slot before or after it. */
  place?: SlotPlace
  /** A folder's id: a drop on the middle of the row goes into it. */
  into?: string
  onActivate(): void
  children: React.ReactNode
}>): React.JSX.Element {
  const renaming = actions.renaming?.kind === item.kind && actions.renaming.id === item.id
  const [zone, setZone] = useState<DropZone | null>(null)
  const droppable = place !== undefined || into !== undefined
  const onDragOver = (event: React.DragEvent): void => {
    if (!event.dataTransfer.types.includes(LIBRARY_DRAG_TYPE)) return
    event.preventDefault()
    event.stopPropagation()
    setZone(dropZone(event, place !== undefined, into !== undefined))
  }
  const onDrop = (event: React.DragEvent): void => {
    const at = dropZone(event, place !== undefined, into !== undefined)
    setZone(null)
    const target = dropTarget(at, place, into)
    if (target) actions.drop(target, event)
  }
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
        selected ? 'bg-accent/15 text-ink' : 'hover:bg-white/5',
        zone === 'before' && 'shadow-[inset_0_2px_0_0_var(--color-accent)]',
        zone === 'after' && 'shadow-[inset_0_-2px_0_0_var(--color-accent)]',
        zone === 'into' && 'ring-1 ring-accent'
      )}
      style={{ paddingLeft: 6 + depth * 14 }}
      role="treeitem"
      aria-selected={selected}
      aria-expanded={expanded}
      tabIndex={0}
      draggable={movable && !renaming}
      onDragStart={(e) => e.dataTransfer.setData(LIBRARY_DRAG_TYPE, JSON.stringify(item))}
      onDragOver={droppable ? onDragOver : undefined}
      onDragLeave={droppable ? () => setZone(null) : undefined}
      onDrop={droppable ? onDrop : undefined}
      data-drop={zone ?? undefined}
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
      {place?.active && (
        <span
          className="shrink-0 text-accent"
          title="The book opens on this slot in the game"
          data-testid="library-active"
        >
          ★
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
          {place?.parent && !place.active && (
            <button
              className="px-0.5 text-ink-muted hover:text-ink"
              title="Make active: the book opens on this slot in the game"
              aria-label={`Make ${name} the active slot`}
              onClick={(e) => {
                e.stopPropagation()
                actions.makeActive(place.parent!, place.slot)
              }}
              data-testid="library-make-active"
            >
              <span aria-hidden>☆</span>
            </button>
          )}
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

type DropZone = 'before' | 'after' | 'into'

/**
 * Where on a row a drag is: on a folder, the top and bottom quarters are
 * before and after it and the middle is into it; on an entry, the top and
 * bottom halves.
 */
function dropZone(event: React.DragEvent, hasSlot: boolean, folder: boolean): DropZone {
  const box = event.currentTarget.getBoundingClientRect()
  const y = box.height ? (event.clientY - box.top) / box.height : 0.5
  if (!hasSlot) return 'into'
  if (!folder) return y < 0.5 ? 'before' : 'after'
  if (y < 0.25) return 'before'
  return y > 0.75 ? 'after' : 'into'
}

function dropTarget(
  zone: DropZone,
  place: SlotPlace | undefined,
  into: string | undefined
): LibraryDropTarget | null {
  if (zone === 'into') return into === undefined ? null : { kind: 'into', folder: into }
  if (!place) return null
  return { kind: 'at', parent: place.parent, slot: zone === 'before' ? place.slot : place.slot + 1 }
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

/** The delete confirmation's note on users (11 § Library). */
function usedByNote(users: number): string {
  if (users === 0) return ''
  const what = users === 1 ? '1 blueprint' : `${users} blueprints`
  return ` Used by ${what}. Their copies stay, without a link.`
}

/** Used by…: the entries that hold an entry as a sub-blueprint; one opens on a click. */
function UsedByBox({
  entry,
  onOpen,
  onClose
}: Readonly<{
  entry: LibraryEntry
  onOpen(id: string): void
  onClose(): void
}>): React.JSX.Element {
  const index = useLibrary((s) => s.index)
  const users = directUsers(index, entry.id)
  return (
    <div className="mx-2 mb-1.5 rounded border border-edge p-2" data-testid="library-users">
      <p className="m-0 pb-1">
        {users.length ? `“${entry.title}” is used by:` : `Nothing uses “${entry.title}” now.`}
      </p>
      <ul className="m-0 list-none p-0">
        {users.map((user) => (
          <li key={user.id}>
            <button
              className="text-left text-accent hover:underline"
              onClick={() => onOpen(user.id)}
              data-testid="library-user"
            >
              {user.title}
            </button>
          </li>
        ))}
      </ul>
      <div className="flex justify-end">
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  )
}
