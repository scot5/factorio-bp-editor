import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import type { JsonObject, RootKind } from '@core/codec'
import { parentPath } from '@core/edit'
import { bookSlots, getNode, rootNode, type BookPath, type EnvelopeNode } from '@core/model'
import { Icon } from '../components/Icon'
import { KindBadge } from '../components/KindBadge'
import { RichText } from '../components/RichText'
import {
  addNewItem,
  deleteItem,
  dropOn,
  duplicateItem,
  insertTarget,
  makeActive,
  moveShownItem,
  pasteIntoBook
} from '../store/book-actions'
import { useDocuments, type CommandResult, type OpenDocument } from '../store/documents'
import { hasHistory, useDebug } from '../store/debug'

/** Drag data type of a tree row (its book path, `/`-joined). */
const DRAG_TYPE = 'application/x-fbe-book-path'

interface DropHint {
  key: string
  into: boolean
}

/**
 * Book tree (docs/spec/04-visualization.md § Layout, 05 § Blueprint and book
 * commands). Slots are shown by their in-game index; empty slots of sparse
 * books are simply absent. A book can be edited from the toolbar and by
 * dragging rows.
 */
export function BookTree({
  doc,
  onResult
}: Readonly<{ doc: OpenDocument; onResult(result: CommandResult): void }>): React.JSX.Element {
  const setActivePath = useDocuments((s) => s.setActivePath)
  const root = rootNode(doc.envelope)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [drop, setDrop] = useState<DropHint | null>(null)
  // Switching items ends a debug session; with history, ask first (09 § Debug session).
  const [pending, setPending] = useState<BookPath | null>(null)
  const debugTick = useDebug((s) => {
    const session = s.sessions[doc.id]
    return hasHistory(session) ? (session?.frame?.tick ?? 0) : null
  })
  const select = (path: BookPath): void => {
    if (debugTick !== null && path.join('/') !== doc.activePath.join('/')) setPending(path)
    else setActivePath(path)
  }

  const toggle = (key: string): void =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const drag: DragHandlers = {
    hint: drop,
    setHint: setDrop,
    drop(from, onto, into) {
      setDrop(null)
      onResult(dropOn(from, onto, into))
    }
  }

  return (
    <div>
      {root.kind === 'blueprint_book' && <BookToolbar doc={doc} onResult={onResult} />}
      <div
        role="tree"
        aria-label="Book contents"
        className="py-1 text-[12px]"
        data-testid="book-tree"
      >
        <TreeNode
          node={root}
          depth={0}
          activePath={doc.activePath}
          collapsed={collapsed}
          onToggle={toggle}
          onSelect={select}
          drag={drag}
        />
      </div>
      {pending && (
        <div
          className="mx-2 mb-2 rounded border border-accent/60 bg-panel-3 p-2 text-[12px]"
          role="alertdialog"
          data-testid="debug-switch-confirm"
        >
          <p className="m-0 pb-1.5">
            Switching to another item ends the debug session (at tick{' '}
            {(debugTick ?? 0).toLocaleString('en')}) and its history.
          </p>
          <div className="flex justify-end gap-1.5">
            <button className="btn" onClick={() => setPending(null)}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              onClick={() => {
                setActivePath(pending)
                setPending(null)
              }}
              data-testid="debug-switch-confirm-ok"
            >
              Switch
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

const NEW_KINDS: [RootKind, string][] = [
  ['blueprint', 'Blueprint'],
  ['blueprint_book', 'Book'],
  ['deconstruction_planner', 'Deconstruction planner'],
  ['upgrade_planner', 'Upgrade planner']
]

const TOOL =
  'rounded border border-edge px-1.5 py-px text-ink-muted hover:border-accent/60 hover:text-ink disabled:opacity-40 disabled:hover:border-edge disabled:hover:text-ink-muted'

function BookToolbar({
  doc,
  onResult
}: Readonly<{ doc: OpenDocument; onResult(result: CommandResult): void }>): React.JSX.Element {
  const [menu, setMenu] = useState(false)
  const toolbar = useRef<HTMLDivElement>(null)
  const path = doc.activePath

  // The add menu closes on Escape and on a click outside the toolbar.
  useEffect(() => {
    if (!menu) return
    const close = (event: Event): void => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !toolbar.current?.contains(event.target as Node)
      )
        setMenu(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [menu])
  const parent = parentPath(path)
  const canAdd = insertTarget(doc) !== undefined
  const book = parent && getNode(doc.envelope, parent)
  const active = book?.payload['active_index'] === path.at(-1)

  const button = (
    label: string,
    text: string,
    testId: string,
    action: () => CommandResult,
    enabled: boolean
  ): React.JSX.Element => (
    <button
      type="button"
      className={TOOL}
      title={label}
      aria-label={label}
      disabled={!enabled}
      onClick={() => onResult(action())}
      data-testid={testId}
    >
      {text}
    </button>
  )

  return (
    <div
      ref={toolbar}
      className="relative flex flex-wrap gap-1 px-2 pb-1 text-[11px]"
      data-testid="book-toolbar"
    >
      <button
        type="button"
        className={TOOL}
        title="Add to book"
        aria-haspopup="menu"
        aria-expanded={menu}
        disabled={!canAdd}
        onClick={() => setMenu(!menu)}
        data-testid="book-add"
      >
        + New
      </button>
      {button('Duplicate', '⧉', 'book-duplicate', duplicateItem, parent !== undefined)}
      {button('Move up', '↑', 'book-up', () => moveShownItem(-1), (path.at(-1) ?? 0) > 0)}
      {button('Move down', '↓', 'book-down', () => moveShownItem(1), parent !== undefined)}
      {button(
        "Make this the book's active slot",
        '★',
        'book-make-active',
        makeActive,
        parent !== undefined && !active
      )}
      {button('Delete from book', '×', 'book-delete', deleteItem, parent !== undefined)}
      {menu && (
        <div
          role="menu"
          className="absolute top-full left-2 z-20 min-w-44 rounded border border-edge bg-panel-2 py-1 shadow-lg"
        >
          {NEW_KINDS.map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-1.5 px-2 py-0.5 text-left hover:bg-white/5"
              onClick={() => {
                setMenu(false)
                onResult(addNewItem(kind))
              }}
              data-testid={`book-add-${kind}`}
            >
              <KindBadge kind={kind} />
              {label}
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            className="w-full border-t border-edge px-2 py-0.5 text-left hover:bg-white/5"
            onClick={() => {
              setMenu(false)
              void pasteIntoBook().then(onResult)
            }}
            data-testid="book-add-paste"
          >
            Paste string from clipboard
          </button>
        </div>
      )}
    </div>
  )
}

interface DragHandlers {
  hint: DropHint | null
  setHint(hint: DropHint | null): void
  drop(from: BookPath, onto: BookPath, into: boolean): void
}

interface NodeProps {
  node: EnvelopeNode
  slotIndex?: number
  /** Whether this is its book's `active_index` slot. */
  activeSlot?: boolean
  depth: number
  activePath: BookPath
  collapsed: Set<string>
  onToggle(key: string): void
  onSelect(path: BookPath): void
  drag: DragHandlers
}

/** Whether a drop at `clientY` on a book row goes into the book (its middle half). */
function dropsInto(event: React.DragEvent, isBook: boolean): boolean {
  if (!isBook) return false
  const rect = event.currentTarget.getBoundingClientRect()
  const y = (event.clientY - rect.top) / rect.height
  return y > 0.25 && y < 0.75
}

function TreeNode(props: Readonly<NodeProps>): React.JSX.Element {
  const { node, slotIndex, activeSlot, depth, activePath, collapsed, onToggle, onSelect, drag } =
    props
  const key = node.path.join('/')
  const isBook = node.kind === 'blueprint_book'
  const open = isBook && !collapsed.has(key)
  const active = key === activePath.join('/')
  const label = typeof node.payload['label'] === 'string' ? node.payload['label'] : ''
  const entities = Array.isArray(node.payload['entities']) ? node.payload['entities'].length : null
  const slots = isBook ? bookSlots(node.payload) : []
  const icons = itemIcons(node.payload)
  const hint = drag.hint?.key === key ? drag.hint : null
  const isRoot = node.path.length === 0

  return (
    <div role="treeitem" aria-expanded={isBook ? open : undefined} aria-selected={active}>
      <button
        type="button"
        draggable={!isRoot}
        className={clsx(
          'flex w-full items-center gap-1.5 py-[3px] pr-2 text-left hover:bg-white/5',
          active && 'bg-accent/15 text-ink shadow-[inset_2px_0_0_var(--color-accent)]',
          hint?.into && 'outline outline-1 -outline-offset-1 outline-accent',
          hint && !hint.into && 'shadow-[inset_0_2px_0_var(--color-accent)]'
        )}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => onSelect(node.path)}
        onDoubleClick={() => isBook && onToggle(key)}
        onDragStart={(event) => {
          event.dataTransfer.setData(DRAG_TYPE, key)
          event.dataTransfer.effectAllowed = 'move'
        }}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes(DRAG_TYPE)) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          const into = isRoot || dropsInto(event, isBook)
          if (hint?.into !== into) drag.setHint({ key, into })
        }}
        onDragLeave={() => hint && drag.setHint(null)}
        onDrop={(event) => {
          const from = event.dataTransfer.getData(DRAG_TYPE)
          if (!from) return
          event.preventDefault()
          event.stopPropagation()
          drag.drop(from.split('/').map(Number), node.path, isRoot || dropsInto(event, isBook))
        }}
        data-path={key}
      >
        <span
          className={clsx('w-3 shrink-0 text-ink-muted', !isBook && 'invisible')}
          onClick={(e) => {
            e.stopPropagation()
            onToggle(key)
          }}
        >
          {open ? '▾' : '▸'}
        </span>
        <KindBadge kind={node.kind} />
        {icons.length > 0 && (
          <span className="flex shrink-0 gap-px">
            {icons.map((icon) => (
              <Icon key={icon.index} kind={icon.type} name={icon.name} size={14} fallback="none" />
            ))}
          </span>
        )}
        {slotIndex !== undefined && (
          <span
            className="w-5 shrink-0 text-right font-mono text-[10px] text-ink-muted"
            title="Slot index"
          >
            {slotIndex}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate">
          {label ? (
            <RichText text={label} />
          ) : (
            <span className="text-ink-muted italic">{untitled(node)}</span>
          )}
        </span>
        {activeSlot && (
          <span
            className="shrink-0 text-[10px] text-accent"
            title="The book's active slot"
            data-testid="active-slot"
          >
            ★
          </span>
        )}
        {entities !== null && (
          <span className="shrink-0 text-[10px] text-ink-muted">{entities}</span>
        )}
        {isBook && <span className="shrink-0 text-[10px] text-ink-muted">{slots.length}</span>}
      </button>
      {open &&
        slots.map((slot) => (
          <TreeNode
            key={slot.index}
            {...props}
            node={{
              kind: slot.kind,
              payload: slot.payload as JsonObject,
              path: [...node.path, slot.index]
            }}
            slotIndex={slot.index}
            activeSlot={node.payload['active_index'] === slot.index}
            depth={depth + 1}
          />
        ))}
    </div>
  )
}

/** The item's own icons (up to 4 signals chosen in game), in slot order. */
function itemIcons(
  payload: JsonObject
): { index: number; type: string | undefined; name: string }[] {
  const raw = Array.isArray(payload['icons'])
    ? payload['icons']
    : Array.isArray((payload['settings'] as JsonObject | undefined)?.['icons'])
      ? ((payload['settings'] as JsonObject)['icons'] as unknown[])
      : []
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

function untitled(node: EnvelopeNode): string {
  switch (node.kind) {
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
