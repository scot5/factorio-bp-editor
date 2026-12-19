import clsx from 'clsx'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { clipInfo, isDirty, mostUsedTile, tileBrush, tileChoices, type History } from '@core/edit'
import type { Position } from '@core/geometry'
import { layoutBlueprint, rootNode, type Blueprint, type WireColor } from '@core/model'
import { lockedMembers } from '@core/subbp'
import { displayName } from '@core/prototypes'
import { wireSegments } from '@core/sprites'
import {
  BlueprintCanvas,
  type CanvasHover,
  type PasteTool,
  type PlaceTool,
  type TileTool,
  type WireTool
} from './canvas/BlueprintCanvas'
import { installToolHost } from './agent/tool-host'
import { startSimPersistence } from './store/sim-persist'
import type { DiffOverlay, IconSource } from './canvas/scene'
import { spriteResolverFor, spriteSourceFor } from './canvas/sprite-source'
import { excludedParts } from './store/excluded-view'
import { GameDataStatus } from './components/GameDataStatus'
import { SettingsButton } from './components/SettingsDialog'
import { Icon } from './components/Icon'
import { PX_PER_TILE } from './canvas/camera'
import { ExportDialog } from './components/ExportDialog'
import { ImportDialog } from './components/ImportDialog'
import { KindBadge } from './components/KindBadge'
import { AgentPanel } from './panels/AgentPanel'
import { AnalysisPanel } from './panels/AnalysisPanel'
import { DebugPanel } from './panels/DebugPanel'
import { DebugProbe } from './panels/DebugProbe'
import { DebugWireTooltip } from './panels/DebugWireTooltip'
import { useDebugMode } from './sim/use-debug-mode'
import { PanelResizer } from './components/PanelResizer'
import { Timeline } from './components/Timeline'
import { UpdateNotice } from './components/UpdateNotice'
import { OrphanSaveDialog } from './components/OrphanSaveDialog'
import { PlaceParametersDialog } from './components/PlaceParametersDialog'
import { PropagateDialog } from './components/PropagateDialog'
import { propagationRows, type PropagateRow } from './store/subbp-propagate'
import { ReplaceDialog } from './components/ReplaceDialog'
import { SaveDialog } from './components/SaveDialog'
import { SubbpStaleBar } from './components/SubbpStaleBar'
import { VariantBar } from './components/VariantBar'
import {
  AgentIcon,
  DebugIcon,
  AnalysisIcon,
  BlueprintIcon,
  InspectorIcon,
  LibraryIcon
} from './components/ToolIcons'
import { ToolStripe, type StripeTool } from './components/ToolStripe'
import { loadPanels, useOpenTools, usePanelLayout, usePanels } from './store/panels'
import {
  orphansOnSave,
  saveDocument,
  useLibrary,
  VARIANT_SAVE_AS_NEW,
  type OrphanCheck
} from './store/library'
import {
  dropSubBlueprint,
  instanceOutlines,
  selectOnCanvas,
  usePlaceParameters,
  useSubbpView
} from './store/subbp'
import { useCanvasPreview } from './store/subbp-changes'
import { useSourceCheck, useStaleIds } from './store/subbp-sources'
import { OutlinesToggle, PasteStatus } from './components/SubbpStatus'
import { SubbpContents } from './panels/SubbpContents'
import { canReplace } from './store/replace-actions'
import { LibraryPanel } from './panels/LibraryPanel'
import type { LeftTool, RightTool } from '@core/panels'
import { loadSections } from './store/sections'
import { ItemSummary } from './panels/ItemSummary'
import { ImportBookDialog } from './components/ImportBookDialog'
import { useBookImport } from './store/book-import'
import { Inspector } from './panels/Inspector'
import { Palette } from './panels/Palette'
import { useAgent } from './store/agent'
import { loadResearch, useAnalysis } from './store/analysis'
import { useAssets } from './store/assets'
import { useDiff } from './store/diff'
import {
  useActiveDocument,
  useDocuments,
  type CommandResult,
  type OpenResult,
  type OpenDocument
} from './store/documents'
import {
  deleteSelection,
  mirrorSelection,
  moveSelection,
  moveStep,
  rotateSelection
} from './store/selection-actions'
import { ghostAt, pipette, placeGhost } from './store/place-actions'
import { paintTiles } from './store/tile-actions'
import { useTool, type WireToolState } from './store/tool'
import { connectSelectedPoles, wireClick, wireDraft } from './store/wire-actions'
import {
  copyToClipboard,
  cutToClipboard,
  extractSelection,
  flipPaste,
  pasteAt,
  pasteFromClipboard,
  pasteGhostFactory,
  pasteParts,
  startPaste,
  turnPaste
} from './store/clipboard-actions'

const DIRECTIONS = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW'
]

/** The canvas while it previews a proposal: nothing selectable. */
const NO_SELECTION: number[] = []
const ignoreSelect = (): void => {}

export function App(): React.JSX.Element {
  const doc = useActiveDocument()
  const documents = useDocuments((s) => s.documents)
  const selection = useDocuments((s) => s.selection)
  const select = useDocuments((s) => s.select)
  const wireHighlight = useDocuments((s) => s.wireHighlight)
  const excludedPick = useDocuments((s) => s.excludedPick)
  const pickExcluded = useDocuments((s) => s.pickExcluded)
  const selectNetwork = useDocuments((s) => s.selectNetwork)
  const setActiveDocument = useDocuments((s) => s.setActiveDocument)
  const closeDocument = useDocuments((s) => s.closeDocument)

  const [importOpen, setImportOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  // Save to library (08): the dialog for a document not in the library yet, or Save as new.
  const [saveFor, setSaveFor] = useState<{ docId: string; title: string; key: number } | null>(null)
  // Saving a base that would orphan variant values asks first (10 § Updating the base).
  const [orphanSave, setOrphanSave] = useState<OrphanSave | null>(null)
  const [propagation, setPropagation] = useState<Propagation | null>(null)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [toast, setToast] = useState<Toast | null>(null)
  const bookImport = useBookImport((s) => s.queue[0])
  const [hover, setHover] = useState<CanvasHover | null>(null)
  const [cursor, setCursor] = useState<Position | null>(null)
  const [scale, setScale] = useState(PX_PER_TILE)
  const [fitRequest, setFitRequest] = useState(0)
  const [dragging, setDragging] = useState(false)
  const tools = useOpenTools()
  const sideTab = tools.right

  const lookup = useAssets((s) => s.lookup)
  const icon = useAssets((s) => s.icon)
  const db = useAssets((s) => s.db)
  const hasGameData = db !== null
  const spriteResolver = useMemo(() => (db ? spriteResolverFor(db) : null), [db])
  useEffect(() => useAssets.getState().init(), [])
  useEffect(() => void loadSections(), [])
  useEffect(() => void loadResearch(), [])
  useEffect(() => void loadPanels(), [])
  const panels = usePanelLayout()
  useEffect(() => installToolHost(), [])
  useEffect(() => startSimPersistence(), [])
  useEffect(() => useAgent.getState().init(), [])
  const iconSource = useMemo<IconSource | null>(
    () => (hasGameData ? (e) => (e.known ? icon('entity', e.entity.name) : null) : null),
    [hasGameData, icon]
  )

  const node = useMemo(() => (doc ? rootNode(doc.envelope) : undefined), [doc])
  const payload = node?.kind === 'blueprint' ? node.payload : undefined
  const layout = useMemo(
    () => (payload ? layoutBlueprint(payload as Blueprint, lookup) : null),
    [payload, lookup]
  )
  const spriteSource = useMemo(
    () => (spriteResolver ? spriteSourceFor(spriteResolver, layout) : null),
    [spriteResolver, layout]
  )
  const wires = useMemo(() => (layout ? wireSegments(db, layout) : []), [db, layout])
  // A variant's excluded entities, drawn faded (10 § Excluded entities).
  const excludedEntities = doc?.excludedEntities
  const excluded = useMemo(
    () =>
      excludedParts(
        excludedEntities,
        lookup,
        spriteResolver,
        hasGameData ? (name) => icon('entity', name) : null
      ),
    [excludedEntities, lookup, spriteResolver, hasGameData, icon]
  )
  // Sub-blueprint outlines (11 § Canvas and UI).
  const libraryIndex = useLibrary((s) => s.index)
  const showOutlines = useSubbpView((s) => s.outlines)
  // Out of date (11 § Out of date): the shown blueprint's sources are read and their hashes checked.
  useSourceCheck(doc)
  const stale = useStaleIds(doc)
  const outlines = useMemo(
    () =>
      instanceOutlines(
        doc,
        (payload as Blueprint | undefined) ?? null,
        libraryIndex,
        lookup,
        stale
      ),
    [doc, payload, libraryIndex, lookup, stale]
  )

  // A rejected edit or one with warnings shows a toast.
  const report = (result: CommandResult): void => {
    if (!result.ok) setToast({ kind: 'error', text: result.message })
    else if (result.warnings.length) setToast({ kind: 'info', text: result.warnings.join(' ') })
  }
  const reportRef = useRef(report)

  const requestSave = (asNew: boolean): void => {
    if (doc)
      saveOrAsk(doc, asNew, {
        ask: setSaveFor,
        confirm: setOrphanSave,
        toast: setToast,
        propagate: setPropagation
      })
  }
  const saveRef = useRef(requestSave)
  // Replace from string (Ctrl+Shift+V) on a library blueprint; false leaves the key to paste.
  const requestReplace = (): boolean => {
    const can = canReplace(doc)
    if (can) setReplaceOpen(true)
    return can
  }
  const replaceRef = useRef(requestReplace)
  const hoverRef = useRef(hover)
  useLayoutEffect(() => {
    reportRef.current = report
    saveRef.current = requestSave
    replaceRef.current = requestReplace
    hoverRef.current = hover
  })

  // The shown blueprint's sub-blueprint members, which placing and pasting keep
  // (05 § Replacing): rebuilt when its instances change, so ghosts follow a detach.
  const instances = doc?.links.instances
  const locked = useMemo(() => lockedMembers(instances ?? []), [instances])

  // Place tool (05 § Tools): the palette pick follows the cursor as a ghost.
  const place = useTool((s) => s.place)
  const placeDirection = useTool((s) => s.direction)
  const paletteSearch = useRef<HTMLInputElement>(null)
  const placeTool = useMemo<PlaceTool | null>(() => {
    if (!place || !payload || !layout) return null
    const context = {
      blueprint: payload as Blueprint,
      layout,
      lookup,
      spriteSource,
      icon: (name: string) => (hasGameData ? icon('entity', name) : null),
      locked
    }
    return {
      ghostAt: (world) => ghostAt(context, place.entity, placeDirection, world),
      place: (ghost, stroke, first) => {
        const result = placeGhost(ghost, stroke)
        // A drag skips overlaps itself; only the click that starts it reports them.
        if (first || !result.ok) reportRef.current(result)
      },
      cancel: () => useTool.getState().setPlace(null)
    }
  }, [place, placeDirection, payload, layout, lookup, spriteSource, hasGameData, icon, locked])

  // Wire tool (05 § Tools): click two entities to connect or disconnect them.
  const wire = useTool((s) => s.wire)
  const wireTool = useMemo<WireTool | null>(() => {
    if (!wire || !payload || !layout) return null
    const context = { blueprint: payload as Blueprint, layout, db, lookup }
    return {
      draft: (world, hit) => wireDraft(context, world, hit),
      click: (world, hit, shift) => reportRef.current(wireClick(context, world, hit, shift))
    }
  }, [wire, payload, layout, db, lookup])

  // Paste (05 § Copy and paste): the clipboard in hand follows the cursor as a ghost.
  const paste = useTool((s) => s.paste)
  const pasteInfo = useMemo(() => (paste ? clipInfo(paste.clip, lookup) : null), [paste, lookup])
  const parts = useMemo(() => {
    if (!pasteInfo) return null
    const sprites = spriteResolver ? spriteSourceFor(spriteResolver, pasteInfo.layout) : null
    return pasteParts(pasteInfo, sprites, (name) => (hasGameData ? icon('entity', name) : null))
  }, [pasteInfo, spriteResolver, hasGameData, icon])
  const pasteWires = useMemo(
    () => (pasteInfo ? wireSegments(db, pasteInfo.layout) : []),
    [pasteInfo, db]
  )
  const pasteTool = useMemo<PasteTool | null>(() => {
    if (!pasteInfo || !parts || !payload || !layout) return null
    const at = pasteGhostFactory({
      blueprint: payload as Blueprint,
      layout,
      lookup,
      info: pasteInfo,
      parts,
      wires: pasteWires,
      locked
    })
    return {
      at,
      // A sub-blueprint in hand places one instance per click.
      step: paste?.instance ? null : pasteInfo.step,
      paste: (ghost, stroke, shift) => reportRef.current(pasteAt(ghost, stroke, shift))
    }
  }, [paste, pasteInfo, parts, pasteWires, payload, layout, lookup, locked])

  // Tile brush (05 § Tiles): the square follows the cursor; a press lays or (Shift) removes tiles.
  const tile = useTool((s) => s.tile)
  const tileSize = useTool((s) => s.tileSize)
  const tileTool = useMemo<TileTool | null>(() => {
    if (!tile || !layout) return null
    return {
      brushAt: (world) => tileBrush(world, tileSize),
      paint: (cells, erase, stroke, first) => {
        const result = paintTiles(cells, erase, stroke)
        if (first || !result.ok) reportRef.current(result)
      }
    }
  }, [tile, tileSize, layout])

  // Analysis runs in a Web Worker whenever the blueprint or the game data changes.
  const blueprint = (payload as Blueprint | undefined) ?? null
  useEffect(() => useAnalysis.getState().run(blueprint, db), [blueprint, db])
  const analysedBlueprint = useAnalysis((s) => s.blueprint)

  // Debug mode (09): the circuit debugger's session for this document.
  const debug = useDebugMode(doc, blueprint, layout, db, selection, hover)

  // Compare: the blueprint on the canvas against another open blueprint (06 § 7).
  const diffTarget = useDiff((s) => s.target)
  const analysisSettings = useAnalysis((s) => s.settings)
  const before = useMemo(() => {
    if (!diffTarget || !doc) return null
    if (diffTarget === doc.id) return null
    const other = documents.find((d) => d.id === diffTarget)
    const target = other ? rootNode(other.envelope) : undefined
    return target?.kind === 'blueprint' ? (target.payload as Blueprint) : null
  }, [diffTarget, doc, documents])
  useEffect(
    () => useDiff.getState().run(before, blueprint, db, analysisSettings),
    [before, blueprint, db, analysisSettings]
  )
  const diffReport = useDiff((s) => s.report)
  const diffAfter = useDiff((s) => s.after)
  const diffOverlayOn = useDiff((s) => s.overlay)
  const diffOverlay = useMemo<DiffOverlay | null>(
    () =>
      before && diffOverlayOn && diffReport && blueprint && diffAfter === blueprint
        ? {
            added: diffReport.addedIndexes,
            changed: diffReport.changedIndexes,
            removed: diffReport.removedBoxes
          }
        : null,
    [before, diffOverlayOn, diffReport, blueprint, diffAfter]
  )

  // A variant's entities come from its base (10 § Editing a variant): with the
  // hand kept empty, the canvas gets no tool, and the store refuses entity edits.
  const readOnly = doc?.base !== undefined
  useDropToolsWhen(readOnly)

  // An agent proposal for the blueprint on screen (07 § Proposal review), or
  // Show changes of the out-of-date bar (11 § Out of date), is previewed on the canvas, read-only.
  const { preview, proposal: proposalShown } = useCanvasPreview(doc, db, lookup, spriteResolver)
  const canvasView = preview
    ? {
        layout: preview.layout,
        selection: preview.selection,
        spriteSource: preview.spriteSource,
        wires: preview.wires,
        wireHighlight: NO_SELECTION,
        diff: preview.diff,
        placeTool: null,
        wireTool: null,
        pasteTool: null,
        tileTool: null,
        onSelect: ignoreSelect,
        // Preview wires are not the debug session's: their indexes would name other networks.
        onWireHover: undefined
      }
    : {
        layout,
        selection,
        spriteSource,
        wires,
        wireHighlight,
        diff: diffOverlay,
        placeTool,
        wireTool,
        pasteTool,
        tileTool,
        sim: debug.sim,
        onWireHover: debug.onWireHover,
        outlines,
        showOutlines,
        onDropEntry: (id: string, world: Position) => {
          void dropSubBlueprint(id, world).then(report)
        },
        onSelect: selectOnCanvas,
        excluded,
        excludedPick,
        onPickExcluded: doc?.base ? pickExcluded : undefined
      }

  const doImport = (text: string, fileName?: string): void => {
    setToast(importToast(useDocuments.getState().importString(text, fileName), text))
  }

  // Paste anywhere (outside text fields): with a blueprint on the canvas, a
  // blueprint string goes into hand to paste; anything else imports.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      // The parameters asked before placing are for the sub-blueprint in hand: keep it there.
      if (usePlaceParameters.getState().ask) return
      const text = event.clipboardData?.getData('text/plain') ?? ''
      if (!text.trim()) return
      event.preventDefault()
      if (startPaste(text)) {
        setToast(null)
        return
      }
      setToast(importToast(useDocuments.getState().importString(text), text))
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  // Undo / redo, copy and cut shortcuts (05 § Tools). Text fields keep their own.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (!event.ctrlKey || event.altKey) return
      const key = event.key.toLowerCase()
      const store = useDocuments.getState()
      if (key === 's') saveRef.current(event.shiftKey)
      else if (key === 'z' && !event.shiftKey) reportRef.current(store.undo())
      else if (key === 'y' || (key === 'z' && event.shiftKey)) reportRef.current(store.redo())
      else if (clipboardKey(key, target, store.selection.length)) {
        const run = key === 'c' ? copyToClipboard : cutToClipboard
        void run().then((result) => reportRef.current(result))
      } else if (!(key === 'v' && event.shiftKey && replaceRef.current())) return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Selection shortcuts (05 § Tools): R / Shift+R rotate, F / G mirror, Delete.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]'))
        return
      if (event.ctrlKey || event.altKey || event.metaKey) return
      if (toolKey(event, hoverRef.current, paletteSearch)) {
        event.preventDefault()
        return
      }
      if (useDocuments.getState().selection.length === 0) return
      let result: CommandResult
      switch (event.key.toLowerCase()) {
        case 'r':
          result = rotateSelection(event.shiftKey ? 'ccw' : 'cw')
          break
        case 'f':
          result = mirrorSelection('horizontal')
          break
        case 'g':
          result = mirrorSelection('vertical')
          break
        case 'delete':
        case 'backspace':
          result = deleteSelection()
          break
        default:
          return
      }
      event.preventDefault()
      reportRef.current(result)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Toasts disappear after a while.
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 6000)
    return () => clearTimeout(timer)
  }, [toast])

  const openFile = async (): Promise<void> => {
    try {
      const file = await window.api.files.openBlueprint()
      if (file) doImport(file.contents, file.name)
    } catch (error) {
      setToast({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    }
  }

  const onDrop = async (event: React.DragEvent): Promise<void> => {
    event.preventDefault()
    setDragging(false)
    const files = [...event.dataTransfer.files]
    if (files.length) {
      for (const file of files) doImport(await file.text(), file.name)
      return
    }
    const text = event.dataTransfer.getData('text/plain')
    if (text) doImport(text)
  }

  const viewKey = doc?.id ?? 'none'
  // The wire in hand belongs to the blueprint it started on.
  useEffect(() => useTool.getState().setWireFrom(null), [viewKey])

  return (
    <div
      className="flex h-full flex-col"
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false)
      }}
      onDrop={(e) => void onDrop(e)}
    >
      {/* Toolbar */}
      <header className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-edge bg-panel px-2 py-1">
        {/* Groups wrap as a whole when the window is narrow; the tabs go to the next row first. */}
        <div className="flex shrink-0 items-center gap-2">
          <span className="mr-2 font-semibold text-accent">Blueprint Editor</span>
          <button className="btn" onClick={() => setImportOpen(true)} data-testid="import-button">
            Import
          </button>
          <button className="btn" onClick={() => void openFile()}>
            Open file…
          </button>
          <button
            className="btn"
            disabled={!doc}
            onClick={() => requestSave(false)}
            title={
              doc?.libraryId
                ? 'Save to the library (Ctrl+S; Ctrl+Shift+S saves a copy)'
                : 'Save to the library (Ctrl+S)'
            }
            data-testid="save-button"
          >
            Save
          </button>
          <button
            className="btn"
            disabled={!doc}
            onClick={() => setExportOpen(true)}
            data-testid="export-button"
          >
            Export
          </button>
          {canReplace(doc) && (
            <button
              className="btn"
              onClick={() => setReplaceOpen(true)}
              title="Replace this blueprint with a string from the game (Ctrl+Shift+V)"
              data-testid="replace-button"
            >
              Replace…
            </button>
          )}
        </div>
        <ToolGroup>
          <UndoRedo history={doc?.history} onResult={report} />
        </ToolGroup>
        <ToolGroup>
          <button
            className={clsx('btn', debug.active && 'border-accent')}
            disabled={!layout && !debug.active}
            onClick={debug.toggle}
            title={
              debug.active
                ? 'Stop debugging (Shift+F5)'
                : 'Debug the circuit networks tick by tick (F5)'
            }
            aria-pressed={debug.active}
            data-testid="debug-button"
          >
            {debug.active ? 'Stop debug' : 'Debug'}
          </button>
        </ToolGroup>
        <ToolGroup>
          <button
            className="btn"
            disabled={!layout}
            onClick={() => setFitRequest((n) => n + 1)}
            title="Fit (F)"
          >
            Fit
          </button>
        </ToolGroup>
        <ToolGroup>
          <SelectionTools disabled={!layout || selection.length === 0} onResult={report} />
        </ToolGroup>
        <ToolGroup>
          <ClipboardTools
            disabled={!layout}
            hasSelection={selection.length > 0}
            pasting={paste !== null}
            onResult={report}
          />
        </ToolGroup>
        <ToolGroup>
          <WireTools
            disabled={!layout}
            wire={wire}
            canConnectPoles={hasGameData && selection.length > 1}
            onResult={report}
          />
        </ToolGroup>
        <nav
          className="ml-2 flex min-w-0 flex-1 basis-40 gap-1 overflow-x-auto"
          aria-label="Open documents"
        >
          {documents.map((d) => (
            <div
              key={d.id}
              className={clsx(
                'flex max-w-56 shrink-0 items-center gap-1.5 rounded border px-2 py-0.5',
                d.id === doc?.id
                  ? 'border-accent/70 bg-panel-3'
                  : 'border-transparent hover:bg-white/5'
              )}
            >
              <button
                className="flex min-w-0 items-center gap-1.5"
                onClick={() => setActiveDocument(d.id)}
              >
                <KindBadge kind={d.kind} />
                <span className="truncate">{d.title}</span>
                {isDirty(d.history) && (
                  <span
                    className="text-accent"
                    title="Changed since import or export"
                    data-testid="dirty"
                  >
                    ●
                  </span>
                )}
              </button>
              <button
                className="text-ink-muted hover:text-ink"
                aria-label={`Close ${d.title}`}
                onClick={() => closeDocument(d.id)}
              >
                ×
              </button>
            </div>
          ))}
        </nav>
      </header>

      <div className="flex min-h-0 flex-1">
        <ToolStripe
          side="left"
          tools={LEFT_TOOLS}
          open={tools.left}
          onToggle={(tool) => usePanels.getState().toggle('left', tool)}
        />
        {/* Left: the library, or the shown item and the palette while a blueprint is shown */}
        {tools.left && (
          <aside
            className="relative z-10 flex shrink-0 flex-col border-r border-edge bg-panel"
            style={{ width: panels.left }}
            data-testid="side-panel-left"
          >
            <PanelResizer
              side="left"
              width={panels.left}
              otherWidth={panels.right}
              windowWidth={panels.windowWidth}
            />
            {tools.left === 'library' && (
              <>
                <div className="panel-title">Library</div>
                <LibraryPanel />
              </>
            )}
            {tools.left === 'blueprint' && (
              <>
                <div
                  className={clsx('overflow-y-auto', layout ? 'max-h-[40%] shrink-0' : 'flex-1')}
                >
                  <div className="panel-title">Contents</div>
                  {doc ? (
                    <>
                      <ItemSummary doc={doc} />
                      <SubbpContents doc={doc} onResult={report} />
                    </>
                  ) : (
                    <p className="px-3 text-ink-muted">No document open.</p>
                  )}
                </div>
                {layout && !readOnly && (
                  <div className="flex min-h-0 flex-1 flex-col border-t border-edge">
                    <div className="panel-title">Palette</div>
                    <Palette searchRef={paletteSearch} />
                  </div>
                )}
              </>
            )}
          </aside>
        )}

        {/* Centre: canvas, and the debugger's timeline below it */}
        <div className="flex min-w-0 flex-1 flex-col">
          <main className="relative min-h-0 flex-1">
            <BlueprintCanvas
              {...canvasView}
              viewKey={viewKey}
              fitRequest={fitRequest}
              iconSource={iconSource}
              onMove={(dx, dy) => {
                if (!preview) report(moveSelection(dx, dy))
              }}
              moveStep={moveStep(blueprint, selection)}
              onHover={setHover}
              onCursor={setCursor}
              onZoom={setScale}
              onView={debug.onView}
            />
            {!doc && (
              <EmptyState onImport={() => setImportOpen(true)} onOpen={() => void openFile()} />
            )}
            {doc && !layout && node && (
              <div className="pointer-events-none absolute inset-0 grid place-content-center text-ink-muted">
                Planners have no layout to show; see the inspector.
              </div>
            )}
            <VariantBar
              doc={doc}
              hidden={Boolean(preview)}
              onResult={(message) => setToast(message ? { kind: 'error', text: message } : null)}
            />
            <SubbpStaleBar doc={doc} hidden={proposalShown} onResult={report} />
            {proposalShown && (
              <div
                className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded border border-accent/60 bg-panel/90 px-2 py-1 text-[11px]"
                data-testid="proposal-banner"
              >
                Previewing the agent’s proposal: green added, yellow changed, red removed. Review it
                in the Agent tab.
              </div>
            )}
            {hover && <HoverTooltip hover={hover} debugDoc={debug.debugDoc} />}
            <DebugWireTooltip docId={debug.debugDoc} hover={debug.wireHover} />
            {dragging && (
              <div className="pointer-events-none absolute inset-2 grid place-content-center rounded-lg border-2 border-dashed border-accent bg-accent/10 text-[15px]">
                Drop a blueprint string or .txt file
              </div>
            )}
            {toast && (
              <div
                role="alert"
                data-testid="toast"
                className={clsx(
                  'absolute top-3 left-1/2 max-w-[80%] -translate-x-1/2 rounded border px-3 py-2 shadow-lg',
                  toast.kind === 'error' ? 'border-danger/60 bg-[#3a2220]' : 'border-edge bg-panel'
                )}
              >
                {toast.text}
              </div>
            )}
          </main>
          {debug.debugDoc && <Timeline docId={debug.debugDoc} layout={layout} />}
        </div>

        {/* Right: inspector, analysis or agent */}
        {sideTab && (
          <aside
            className="relative z-10 flex shrink-0 flex-col border-l border-edge bg-panel"
            style={{ width: panels.right }}
            data-testid="side-panel-right"
          >
            <PanelResizer
              side="right"
              width={panels.right}
              otherWidth={panels.left}
              windowWidth={panels.windowWidth}
            />
            <div
              className={clsx(
                'min-h-0 flex-1',
                sideTab === 'agent' ? 'overflow-hidden' : 'overflow-y-auto'
              )}
            >
              {!doc && <p className="p-3 text-ink-muted">Import a blueprint to inspect it.</p>}
              {doc && sideTab === 'inspector' && (
                <Inspector
                  doc={doc}
                  node={node}
                  layout={layout}
                  selection={selection}
                  onResult={report}
                />
              )}
              {doc && sideTab === 'agent' && <AgentPanel key={doc.id} docId={doc.id} />}
              {doc && sideTab === 'debug' && (
                <DebugPanel
                  docId={doc.id}
                  layout={layout}
                  onStart={debug.start}
                  onSelect={(indexes) => select(indexes)}
                />
              )}
              {doc && sideTab === 'analysis' && (
                <AnalysisPanel
                  current={blueprint !== null && analysedBlueprint === blueprint}
                  onSelect={(indexes) => select(indexes)}
                  onSelectNetwork={selectNetwork}
                />
              )}
            </div>
          </aside>
        )}
        <ToolStripe
          side="right"
          tools={RIGHT_TOOLS}
          open={tools.right}
          onToggle={(tool) => {
            // Opening the Debug tool window enters debug mode (09 § UI).
            if (tool !== 'debug' || !debug.openWindow(tools.right === 'debug'))
              usePanels.getState().toggle('right', tool)
          }}
        />
      </div>

      {/* Status bar */}
      <footer className="flex h-6 shrink-0 items-center gap-4 border-t border-edge bg-panel-2 px-3 text-[11px] text-ink-muted">
        <span className="w-24 font-mono">{cursor ? `${cursor.x}, ${cursor.y}` : '–'}</span>
        <span data-testid="entity-count">
          {layout ? `${layout.entities.length} entities` : 'no blueprint'}
        </span>
        {selection.length > 0 && (
          <span data-testid="selection-count">{selection.length} selected</span>
        )}
        {doc && doc.issues.length > 0 && (
          <span className="text-danger">{doc.issues.length} problems</span>
        )}
        {doc?.migration && <span className="text-accent">migrated from 1.1</span>}
        {layout && place && (
          <span className="text-accent" data-testid="tool-status">
            Placing {place.entity} · R rotates · Q or Esc stops
          </span>
        )}
        {layout && tile && (
          <span className="text-accent" data-testid="tool-status">
            Tiles: {displayName(db, 'tile', tile)} · {tileSize}×{tileSize} (+ / −) · Shift removes ·
            Esc stops
          </span>
        )}
        {layout && paste && <PasteStatus paste={paste} />}
        {layout && wire && (
          <span className="text-accent" data-testid="tool-status">
            {wire.from
              ? `${capitalize(wire.color)} wire from #${wire.from.entity} · click an entity to connect or disconnect · Esc lets go`
              : `${capitalize(wire.color)} wire · click an entity · Shift+click removes its wires · W changes colour · Esc stops`}
          </span>
        )}
        {layout && <OutlinesToggle count={outlines.length} />}
        <span className="ml-auto">
          <UpdateNotice />
        </span>
        <span>{Math.round((scale / PX_PER_TILE) * 100)}%</span>
        <GameDataStatus />
        <SettingsButton />
      </footer>

      <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
      {bookImport && (
        <ImportBookDialog
          key={bookImport.id}
          initial={bookImport.text}
          onClose={() => useBookImport.getState().close()}
          onDone={(result) => {
            usePanels.getState().show('left', 'library')
            const warning = result.ok ? result.warning : undefined
            setToast({ kind: 'info', text: warning ?? 'The book is now a folder in the library.' })
          }}
        />
      )}
      {saveFor && (
        <SaveDialog
          key={saveFor.key}
          docId={saveFor.docId}
          title={saveFor.title}
          onClose={() => setSaveFor(null)}
          onSaved={(title) => {
            setSaveFor(null)
            setToast({ kind: 'info', text: `Saved “${title}” to the library.` })
          }}
        />
      )}
      {orphanSave && (
        <OrphanSaveDialog
          lines={orphanSave.lines}
          unchecked={orphanSave.unchecked}
          onSave={() =>
            saveAnyway(orphanSave, {
              confirm: setOrphanSave,
              toast: setToast,
              propagate: setPropagation
            })
          }
          onClose={() => setOrphanSave(null)}
        />
      )}
      {propagation && (
        <PropagateDialog
          key={propagation.key}
          savedId={propagation.savedId}
          title={propagation.title}
          rows={propagation.rows}
          onClose={() => setPropagation(null)}
        />
      )}
      {replaceOpen && doc && (
        <ReplaceDialog title={doc.title} onResult={report} onClose={() => setReplaceOpen(false)} />
      )}
      {doc && <ExportDialog doc={doc} open={exportOpen} onOpenChange={setExportOpen} />}
      <PlaceParametersDialog onResult={report} />
    </div>
  )
}

/** The tool windows of each side's stripe (04 § Side panels). */
const LEFT_TOOLS: readonly StripeTool<LeftTool>[] = [
  { id: 'library', label: 'Library', icon: <LibraryIcon /> },
  { id: 'blueprint', label: 'Blueprint: contents and palette', icon: <BlueprintIcon /> }
]
const RIGHT_TOOLS: readonly StripeTool<RightTool>[] = [
  { id: 'inspector', label: 'Inspector', icon: <InspectorIcon /> },
  { id: 'analysis', label: 'Analysis', icon: <AnalysisIcon /> },
  { id: 'agent', label: 'Agent', icon: <AgentIcon /> },
  { id: 'debug', label: 'Debug: circuit debugger', icon: <DebugIcon /> }
]

/**
 * Tool keys (05 § Tools): B searches the palette, Q picks the hovered entity
 * (or drops the tool), V and Escape drop it, and R / Shift+R turn the ghost
 * while it is held. W takes a wire, or changes its colour; Escape first lets
 * go of the wire's first end, then drops it. With the clipboard in hand, R
 * turns and F / G mirror it. Returns whether the key was handled.
 */
function toolKey(
  event: KeyboardEvent,
  hover: CanvasHover | null,
  search: React.RefObject<HTMLInputElement | null>
): boolean {
  const tool = useTool.getState()
  switch (event.key.toLowerCase()) {
    case 'b':
      // The palette lives in the Blueprint tool window; open it first when needed.
      usePanels.getState().show('left', 'blueprint')
      requestAnimationFrame(() => {
        search.current?.focus()
        search.current?.select()
      })
      return true
    case 'q':
      pipette(hover?.entity.entity)
      return true
    case 'v':
      tool.setPlace(null)
      tool.setWire(null)
      tool.setPaste(null)
      tool.setTile(null)
      return true
    case 'w':
      tool.cycleWire()
      return true
    case 't':
      return takeTileBrush()
    case '+':
    case '=':
    case '-':
      if (!tool.tile) return false
      tool.resizeTile(event.key === '-' ? -1 : 1)
      return true
    case 'escape':
      return dropTool()
    default:
      return turnKey(event)
  }
}

/**
 * Keeps the hand empty while `readOnly` holds (a variant document is shown):
 * a tool taken by a shortcut, a toolbar button or paste is dropped at once.
 */
function useDropToolsWhen(readOnly: boolean): void {
  useEffect(() => {
    if (!readOnly) return
    const drop = (): void => {
      const tool = useTool.getState()
      if (tool.place) tool.setPlace(null)
      if (tool.wire) tool.setWire(null)
      if (tool.paste) tool.setPaste(null)
      if (tool.tile) tool.setTile(null)
    }
    drop()
    return useTool.subscribe(drop)
  }, [readOnly])
}

type Toast = { kind: 'error' | 'info'; text: string }

/**
 * The toast after opening a string. A book string goes to the library's
 * "Import a book" dialog instead (08 § Folders and books).
 */
function importToast(result: OpenResult, text: string): Toast | null {
  if (result.ok) return null
  if (!result.book) return { kind: 'error', text: result.message }
  useBookImport.getState().ask(text)
  return null
}

/** A base save waiting for the user to confirm the variant values it orphans. */
type OrphanSave = OrphanCheck & { docId: string; title: string }

/** The users to update after a save (11 § Propagation on save). */
type Propagation = { savedId: string; title: string; rows: PropagateRow[]; key: number }

interface SaveUi {
  confirm(save: OrphanSave): void
  toast(toast: Toast): void
  propagate(propagation: Propagation): void
}

/**
 * Save (Ctrl+S) overwrites the library entry; a new document, or Save as new,
 * asks for a title and folder first (08). A variant cannot be saved as new (10).
 */
function saveOrAsk(
  doc: OpenDocument,
  asNew: boolean,
  ui: SaveUi & { ask(dialog: { docId: string; title: string; key: number }): void }
): void {
  if (asNew && doc.base) {
    ui.toast({ kind: 'error', text: VARIANT_SAVE_AS_NEW })
    return
  }
  if (asNew || !doc.libraryId) {
    ui.ask({ docId: doc.id, title: doc.title, key: Date.now() })
    return
  }
  checkThenSave({ docId: doc.id, title: doc.title }, ui)
}

/**
 * Saves after checking what the save does to the variants (10 § Updating the
 * base), asking first when values would be orphaned or a variant could not be
 * checked. An edit, undo or redo while the check runs makes it check again.
 */
function checkThenSave(save: { docId: string; title: string }, ui: SaveUi): void {
  void orphansOnSave(save.docId).then((check) => {
    if (changedSince(save.docId, check.envelope)) {
      checkThenSave(save, ui)
      return
    }
    if (check.lines.length || check.unchecked.length) ui.confirm({ ...save, ...check })
    else saveNow(save, ui)
  })
}

/** Save anyway: saves what was checked, or checks again when the document changed since. */
function saveAnyway(save: OrphanSave, ui: SaveUi): void {
  if (changedSince(save.docId, save.envelope)) checkThenSave(save, ui)
  else saveNow(save, ui)
}

/** Whether an open document no longer shows `envelope` (a closed one has nothing to check). */
function changedSince(docId: string, envelope: OrphanCheck['envelope']): boolean {
  const current = useDocuments.getState().documents.find((d) => d.id === docId)?.envelope
  return current !== undefined && current !== envelope
}

/**
 * Saves a document to its library entry and says how it went. When other
 * entries use it, offers to update them (11 § Propagation on save).
 */
function saveNow(save: { docId: string; title: string }, ui: SaveUi): void {
  void saveDocument(save.docId).then((result) => {
    if (!result.ok) {
      ui.toast({ kind: 'error', text: result.message })
      return
    }
    ui.toast({ kind: 'info', text: `Saved “${save.title}” to the library.` })
    const savedId = useDocuments.getState().documents.find((d) => d.id === save.docId)?.libraryId
    const rows = savedId ? propagationRows(savedId) : []
    if (savedId && rows.length) ui.propagate({ savedId, title: save.title, rows, key: Date.now() })
  })
}

/** Escape: lets go of the wire's first end, else drops the tool in hand. */
function dropTool(): boolean {
  const tool = useTool.getState()
  if (tool.wire?.from) tool.setWireFrom(null)
  else if (tool.wire) tool.setWire(null)
  else if (tool.place) tool.setPlace(null)
  else if (tool.paste) tool.setPaste(null)
  else if (tool.tile) tool.setTile(null)
  else return false
  return true
}

/**
 * T: takes the tile brush with the last tile, else the tile the blueprint uses
 * most, else (with game data) the first tile an item places.
 */
function takeTileBrush(): boolean {
  const tool = useTool.getState()
  const db = useAssets.getState().db
  const { documents, activeId } = useDocuments.getState()
  const doc = documents.find((d) => d.id === activeId)
  const node = doc ? rootNode(doc.envelope) : undefined
  const used = node?.kind === 'blueprint' ? mostUsedTile(node.payload as Blueprint) : undefined
  const name = tool.lastTile ?? used ?? (db ? tileChoices(db)[0]?.name : undefined)
  if (!name) return false
  tool.setTile(name)
  return true
}

/** R / Shift+R turn the ghost or the clipboard in hand; F / G mirror the clipboard. */
function turnKey(event: KeyboardEvent): boolean {
  const tool = useTool.getState()
  const key = event.key.toLowerCase()
  const turn = event.shiftKey ? 'ccw' : 'cw'
  if (key === 'r' && tool.paste) turnPaste(turn)
  else if (key === 'r' && tool.place) tool.rotate(turn)
  else if ((key === 'f' || key === 'g') && tool.paste)
    flipPaste(key === 'f' ? 'horizontal' : 'vertical')
  else return false
  return true
}

/** A toolbar group: kept on one row, with a divider before it. */
function ToolGroup({ children }: Readonly<{ children: React.ReactNode }>): React.JSX.Element {
  return (
    <div className="flex shrink-0 items-center gap-2 border-l border-edge pl-2">{children}</div>
  )
}

function UndoRedo({
  history,
  onResult
}: Readonly<{
  history: History | undefined
  onResult(result: CommandResult): void
}>): React.JSX.Element {
  const undoStep = history?.undo.at(-1)
  const redoStep = history?.redo.at(-1)
  return (
    <>
      <button
        className="btn"
        disabled={!undoStep}
        onClick={() => onResult(useDocuments.getState().undo())}
        title={undoStep ? `Undo ${undoStep.label.toLowerCase()} (Ctrl+Z)` : 'Nothing to undo'}
        data-testid="undo-button"
      >
        Undo
      </button>
      <button
        className="btn"
        disabled={!redoStep}
        onClick={() => onResult(useDocuments.getState().redo())}
        title={redoStep ? `Redo ${redoStep.label.toLowerCase()} (Ctrl+Y)` : 'Nothing to redo'}
        data-testid="redo-button"
      >
        Redo
      </button>
    </>
  )
}

function SelectionTools({
  disabled,
  onResult
}: Readonly<{ disabled: boolean; onResult(result: CommandResult): void }>): React.JSX.Element {
  const tools = [
    {
      id: 'rotate',
      text: '⟳',
      title: 'Rotate clockwise (R; Shift+R anticlockwise)',
      run: () => rotateSelection('cw')
    },
    {
      id: 'mirror-h',
      text: '⇆',
      title: 'Mirror horizontally (F)',
      run: () => mirrorSelection('horizontal')
    },
    {
      id: 'mirror-v',
      text: '⇅',
      title: 'Mirror vertically (G)',
      run: () => mirrorSelection('vertical')
    },
    { id: 'delete', text: 'Delete', title: 'Delete the selection (Del)', run: deleteSelection }
  ]
  return (
    <>
      {tools.map((tool) => (
        <button
          key={tool.id}
          className="btn"
          disabled={disabled}
          title={tool.title}
          aria-label={tool.title}
          data-testid={`tool-${tool.id}`}
          onClick={() => onResult(tool.run())}
        >
          {tool.text}
        </button>
      ))}
    </>
  )
}

/** Ctrl+C / Ctrl+X act on a selection, but not inside dialogs (they copy text there). */
function clipboardKey(key: string, target: HTMLElement | null, selected: number): boolean {
  return (key === 'c' || key === 'x') && selected > 0 && !target?.closest('[role="dialog"]')
}

const CLIPBOARD_BUTTONS = [
  {
    id: 'copy',
    text: 'Copy',
    title: 'Copy the selection as a blueprint string (Ctrl+C)',
    needsSelection: true,
    run: copyToClipboard
  },
  {
    id: 'cut',
    text: 'Cut',
    title: 'Cut the selection to the clipboard (Ctrl+X)',
    needsSelection: true,
    run: cutToClipboard
  },
  {
    id: 'paste',
    text: 'Paste',
    title: 'Paste the blueprint on the clipboard (Ctrl+V)',
    needsSelection: false,
    run: pasteFromClipboard
  },
  {
    id: 'extract',
    text: 'New blueprint',
    title: 'Open the selection as a new blueprint',
    needsSelection: true,
    run: (): Promise<CommandResult> => Promise.resolve(extractSelection())
  }
] as const

/** Copy, cut, paste and extract (05 § Copy and paste). */
function ClipboardTools({
  disabled,
  hasSelection,
  pasting,
  onResult
}: Readonly<{
  disabled: boolean
  hasSelection: boolean
  pasting: boolean
  onResult(result: CommandResult): void
}>): React.JSX.Element {
  return (
    <>
      {CLIPBOARD_BUTTONS.map((tool) => (
        <button
          key={tool.id}
          className={clsx('btn', tool.id === 'paste' && pasting && 'border-accent bg-panel-3')}
          disabled={disabled || (tool.needsSelection && !hasSelection)}
          title={tool.title}
          data-testid={`tool-${tool.id}`}
          onClick={() => void tool.run().then(onResult)}
        >
          {tool.text}
        </button>
      ))}
    </>
  )
}

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

const WIRE_BUTTONS: readonly { color: WireColor; swatch: string }[] = [
  { color: 'red', swatch: 'bg-[#c83718]' },
  { color: 'green', swatch: 'bg-[#588c38]' },
  { color: 'copper', swatch: 'bg-[#cf7c00]' }
]

/** Wire tool buttons, one per colour (W cycles them), and Connect poles for the selection. */
function WireTools({
  disabled,
  wire,
  canConnectPoles,
  onResult
}: Readonly<{
  disabled: boolean
  wire: WireToolState | null
  canConnectPoles: boolean
  onResult(result: CommandResult): void
}>): React.JSX.Element {
  return (
    <>
      {WIRE_BUTTONS.map(({ color, swatch }) => {
        const active = wire?.color === color
        return (
          <button
            key={color}
            className={clsx('btn', active && 'border-accent bg-panel-3')}
            disabled={disabled}
            aria-pressed={active}
            title={`${capitalize(color)} wire (W)`}
            aria-label={`${capitalize(color)} wire`}
            data-testid={`tool-wire-${color}`}
            onClick={() => useTool.getState().setWire(active ? null : color)}
          >
            <span className={clsx('inline-block h-3 w-3 rounded-sm align-middle', swatch)} />
          </button>
        )
      })}
      <button
        className="btn"
        disabled={disabled || !canConnectPoles}
        title="Connect the selected electric poles with copper wires"
        data-testid="tool-connect-poles"
        onClick={() => {
          const { db, lookup } = useAssets.getState()
          onResult(connectSelectedPoles(db, lookup))
        }}
      >
        Connect poles
      </button>
    </>
  )
}

function EmptyState({ onImport, onOpen }: { onImport(): void; onOpen(): void }): React.JSX.Element {
  return (
    <div
      className="absolute inset-0 grid place-content-center gap-3 text-center"
      data-testid="empty-state"
    >
      <h1 className="m-0 text-[20px] font-semibold text-accent">Factorio Blueprint Editor</h1>
      <p className="m-0 text-ink-muted">
        Paste a blueprint string anywhere (<kbd className="font-mono">Ctrl+V</kbd>), drop a file,
        or:
      </p>
      <div className="flex justify-center gap-2">
        <button className="btn btn-primary" onClick={onImport}>
          Import string
        </button>
        <button className="btn" onClick={onOpen}>
          Open file…
        </button>
      </div>
    </div>
  )
}

function HoverTooltip({
  hover,
  debugDoc
}: Readonly<{ hover: CanvasHover; debugDoc: string | undefined }>): React.JSX.Element {
  const e = hover.entity
  const db = useAssets((s) => s.db)
  return (
    <div
      className="pointer-events-none absolute z-10 rounded border border-edge bg-panel/95 px-2 py-1 text-[11px] shadow-lg"
      style={{ left: hover.screen.x + 14, top: hover.screen.y + 14 }}
      data-testid="hover-tooltip"
    >
      <div className="flex items-center gap-1.5 font-medium text-ink">
        <Icon
          kind="entity"
          name={e.entity.name}
          quality={e.entity.quality}
          size={20}
          fallback="none"
        />
        {displayName(db, 'entity', e.entity.name)}
        {e.entity.quality && e.entity.quality !== 'normal' && (
          <span className="ml-1 text-accent">({displayName(db, 'quality', e.entity.quality)})</span>
        )}
      </div>
      <div className="text-ink-muted">
        {e.entity.position.x}, {e.entity.position.y}
        {e.directional && ` · ${DIRECTIONS[e.direction]}`}
        {e.entity.recipe && ` · ${displayName(db, 'recipe', e.entity.recipe)}`}
        {!e.known && <span className="text-danger"> · unknown prototype</span>}
      </div>
      {debugDoc && (
        <div className="mt-1 border-t border-edge pt-1">
          <DebugProbe docId={debugDoc} entity={e.entity.entity_number} />
        </div>
      )}
    </div>
  )
}
