import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encode, type BlueprintEnvelope } from '@core/codec'
import type { LibraryEntry } from '@core/library'
import type { Instance } from '@core/subbp'
import { useDocuments } from './documents'
import { useLibrary } from './library'
import { deleteSelection, moveSelection } from './selection-actions'
import {
  changedOwn,
  changeOwnParameters,
  detachShownInstances,
  dropSubBlueprint,
  lockedIn,
  noteFor,
  placeHeldInstance,
  selectedIds,
  relinkChoices,
  resetOwnParameters,
  selectInstances,
  selectionParts,
  selectOnCanvas,
  selectOutsideInstances,
  takeSubBlueprint,
  updateInstances,
  usePlaceParameters,
  useSelectionNote,
  variantChoices
} from './subbp'
import { paintTiles } from './tile-actions'
import { useTool } from './tool'
import { checkSources, freshSource, staleIds, useSourceChecks } from './subbp-sources'
import { previewOf, showUpdateChanges, updateAll, useUpdatePreview } from './subbp-changes'
import { flipPaste, pasteAt, turnPaste, extractSelection } from './clipboard-actions'
import { ghostAt } from './place-actions'
import { layoutBlueprint, type Blueprint } from '@core/model'
import { fallbackPrototypeLookup } from '@core/prototypes'
import { connectWire, setTiles, setVariantValue } from '@core/edit'

/** Placing sub-blueprints from the library (docs/spec/11-sub-blueprints.md § Canvas and UI). */

const read = vi.fn()
const readVariant = vi.fn()
vi.stubGlobal('window', { api: { library: { read, readVariant } } })
vi.stubGlobal('crypto', { randomUUID: () => `id-${Math.random()}` })

const SOURCE = '00000000-0000-4000-8000-000000000001'
const PARENT = '00000000-0000-4000-8000-000000000002'
const BOOK = '00000000-0000-4000-8000-000000000003'

const source: BlueprintEnvelope = {
  blueprint: {
    item: 'blueprint',
    label: 'Unloader',
    entities: [
      { entity_number: 1, name: 'iron-chest', position: { x: 0.5, y: 0.5 } },
      { entity_number: 2, name: 'iron-chest', position: { x: 1.5, y: 0.5 } }
    ],
    tiles: [{ name: 'concrete', position: { x: 0, y: 0 } }],
    version: 1
  }
}

const entry = (id: string, title: string, more: Partial<LibraryEntry> = {}): LibraryEntry => ({
  id,
  title,
  kind: 'blueprint',
  folder: null,
  createdAt: '',
  updatedAt: '',
  ...more
})

const store = (): ReturnType<typeof useDocuments.getState> => useDocuments.getState()
const doc = (): ReturnType<typeof store>['documents'][number] =>
  store().documents.find((d) => d.id === store().activeId)!
const entities = (): { entity_number: number; position: { x: number; y: number } }[] =>
  (doc().envelope as { blueprint: { entities?: [] } }).blueprint.entities ?? []

/** Drops the fixture's `uses`, which would make placing the source a cycle. */
function clearUses(): void {
  useLibrary.setState((s) => ({
    index: { ...s.index, entries: s.index.entries.map((e) => ({ ...e, uses: undefined })) }
  }))
}

beforeEach(() => {
  for (const d of store().documents) store().closeDocument(d.id)
  useTool.getState().setPaste(null)
  useSourceChecks.setState({ checked: {} })
  useUpdatePreview.setState({ preview: null })
  read.mockReset().mockResolvedValue({
    ok: true,
    value: { string: encode(source), history: null, links: null }
  })
  useLibrary.setState({
    index: {
      version: 2,
      folders: [],
      entries: [
        entry(SOURCE, 'Unloader', { uses: [PARENT] }),
        entry(PARENT, 'Grid'),
        entry(BOOK, 'Book', { kind: 'blueprint_book' })
      ]
    }
  })
  const parent: BlueprintEnvelope = { blueprint: { item: 'blueprint', version: 1 } }
  expect(store().openLibraryEntry(PARENT, encode(parent))).toEqual({ ok: true })
})

describe('placing sub-blueprints', () => {
  it('marks a place ghost over a member as kept, and over a detached one as replacing', async () => {
    clearUses()
    await takeSubBlueprint(SOURCE)
    expect(pasteAt({ parts: [], wires: [], offset: { x: 4, y: 2 }, state: '' }).ok).toBe(true)
    const blueprint = (doc().envelope as { blueprint: Blueprint }).blueprint
    const lookup = fallbackPrototypeLookup
    const context = {
      blueprint,
      layout: layoutBlueprint(blueprint, lookup),
      lookup,
      spriteSource: null,
      icon: () => null,
      locked: lockedIn(doc())
    }
    const at = (x: number, y: number, name = 'wooden-chest', locked = context.locked): string =>
      ghostAt({ ...context, locked }, name, 0, { x, y }).overlap
    expect(at(4.5, 2.5)).toBe('kept')
    expect(at(8.5, 2.5)).toBe('none')
    // Detached, the chest is the parent's own and a click replaces it.
    expect(at(4.5, 2.5, 'wooden-chest', new Map())).toBe('replaces')
    // The same entity already there: a click changes nothing.
    expect(at(4.5, 2.5, 'iron-chest', new Map())).toBe('none')
  })

  it('refuses books, cycles and variant documents', async () => {
    expect(await takeSubBlueprint(BOOK)).toEqual({
      ok: false,
      message: 'Only a blueprint or a variant can be a sub-blueprint.'
    })
    // Unloader already uses Grid (the shown entry).
    expect(await takeSubBlueprint(SOURCE)).toEqual({
      ok: false,
      message: 'Unloader already uses Grid, so it cannot go inside Grid.'
    })
    expect(read).not.toHaveBeenCalled()
  })

  it('takes a source in hand, turns it, and places instances while it stays in hand', async () => {
    clearUses()
    expect(await takeSubBlueprint(SOURCE)).toEqual({ ok: true, warnings: [] })
    expect(useTool.getState().paste?.instance?.title).toBe('Unloader')
    turnPaste('cw')
    flipPaste('vertical')
    expect(useTool.getState().paste?.instance?.orientation).toEqual({ turns: 1, mirror: true })
    // Undone in reverse order.
    flipPaste('vertical')
    turnPaste('ccw')
    expect(useTool.getState().paste?.instance?.orientation).toEqual({ turns: 0, mirror: false })

    const placed = pasteAt({ parts: [], wires: [], offset: { x: 4, y: 2 }, state: '' })
    expect(placed.ok).toBe(true)
    expect(pasteAt({ parts: [], wires: [], offset: { x: 10, y: 2 }, state: '' }).ok).toBe(true)
    const list = doc().links.instances
    expect(list?.map((i) => i.placement.offset)).toEqual([
      { x: 4, y: 2 },
      { x: 10, y: 2 }
    ])
    expect(entities().map((e) => e.position)).toEqual([
      { x: 4.5, y: 2.5 },
      { x: 5.5, y: 2.5 },
      { x: 10.5, y: 2.5 },
      { x: 11.5, y: 2.5 }
    ])
    expect(useTool.getState().paste).not.toBeNull()
  })

  it('places a dropped entry where it was dropped', async () => {
    clearUses()
    const result = await dropSubBlueprint(SOURCE, { x: 20.2, y: 5.7 })
    expect(result.ok).toBe(true)
    expect(doc().links.instances).toHaveLength(1)
    expect(entities()).toHaveLength(2)
  })

  it('moves and deletes whole instances through the selection, and keeps the brush off their tiles', async () => {
    clearUses()
    await takeSubBlueprint(SOURCE)
    pasteAt({ parts: [], wires: [], offset: { x: 0, y: 0 }, state: '' })
    useTool.getState().setPaste(null)

    store().select([0])
    expect(moveSelection(1, 0)).toMatchObject({
      ok: false,
      message: 'Part of sub-blueprint Unloader. Edit the source, or detach it.'
    })
    store().select([0, 1])
    expect(moveSelection(2, 0).ok).toBe(true)
    expect(doc().links.instances?.[0]?.placement.offset).toEqual({ x: 2, y: 0 })

    useTool.getState().setTile('stone-path')
    const painted = paintTiles(
      [
        { x: 2, y: 0 },
        { x: 9, y: 9 }
      ],
      false,
      1
    )
    expect(painted).toEqual({ ok: true, warnings: ['Skipped 1 tile of sub-blueprints.'] })
    useTool.getState().setTile(null)

    store().select([0, 1])
    expect(deleteSelection().ok).toBe(true)
    expect(entities()).toEqual([])
    expect(doc().links).toEqual({})
  })

  it('checks cycles again when placing in another document, and drops an obsolete take', async () => {
    clearUses()
    // Grid taken in hand while another document is shown, then placed into Grid.
    const gridDoc = doc().id
    store().openEnvelope({ blueprint: { item: 'blueprint', version: 1 } })
    read.mockResolvedValueOnce({
      ok: true,
      value: { string: encode(source), history: null, links: null }
    })
    expect((await takeSubBlueprint(PARENT)).ok).toBe(true)
    store().setActiveDocument(gridDoc)
    expect(pasteAt({ parts: [], wires: [], offset: { x: 0, y: 0 }, state: '' })).toEqual({
      ok: false,
      message: 'Grid cannot go inside itself.'
    })

    // A slow read of the first request does not replace the second.
    let finish: (value: unknown) => void = () => undefined
    read.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    const first = takeSubBlueprint(SOURCE)
    read.mockResolvedValueOnce({
      ok: true,
      value: {
        string: encode({ blueprint: { ...source.blueprint, label: 'B' } }),
        history: null,
        links: null
      }
    })
    useLibrary.setState((s) => ({
      index: { ...s.index, entries: [...s.index.entries, entry(BOOK.replace('3', '4'), 'Other')] }
    }))
    await takeSubBlueprint(BOOK.replace('3', '4'))
    finish({ ok: true, value: { string: encode(source), history: null, links: null } })
    await first
    expect(useTool.getState().paste?.instance?.title).toBe('Other')
  })
})

describe('instances in the parent', () => {
  const VARIANT = '00000000-0000-4000-8000-000000000005'
  const listed = (): Instance[] => doc().links.instances ?? []

  /** Two Unloader instances at x 0 and x 4, and one loose chest (index 4). */
  async function setup(): Promise<string[]> {
    useLibrary.setState((s) => ({
      index: {
        ...s.index,
        entries: [
          ...s.index.entries.map((e) => ({ ...e, uses: undefined })),
          entry(VARIANT, 'Iron unloader', { kind: 'variant', base: SOURCE })
        ]
      }
    }))
    await takeSubBlueprint(SOURCE)
    pasteAt({ parts: [], wires: [], offset: { x: 0, y: 0 }, state: '' })
    pasteAt({ parts: [], wires: [], offset: { x: 4, y: 0 }, state: '' })
    useTool.getState().setPaste(null)
    return listed().map((i) => i.id)
  }

  it('selects whole instances from one member, and one member with Alt', async () => {
    const [first] = await setup()
    selectOnCanvas([1], 'replace')
    expect(store().selection).toEqual([0, 1])
    expect(selectionParts(doc(), store().selection)).toMatchObject({ partial: [], loose: 0 })
    expect(selectionParts(doc(), store().selection).whole.map((i) => i.id)).toEqual([first])
    // Ctrl toggles the whole instance off again.
    selectOnCanvas([0], 'toggle')
    expect(store().selection).toEqual([])
    selectOnCanvas([3], 'replace', true)
    expect(store().selection).toEqual([3])
    expect(selectionParts(doc(), [3]).partial).toHaveLength(1)
    selectInstances(listed().map((i) => i.id))
    expect(store().selection).toEqual([0, 1, 2, 3])
  })

  it('offers the base and its variants, and swaps to a variant as one step', async () => {
    const ids = await setup()
    const list = listed()
    expect(variantChoices(useLibrary.getState().index, list).map((e) => e.title)).toEqual([
      'Unloader',
      'Iron unloader'
    ])
    readVariant.mockResolvedValue({
      ok: true,
      value: {
        variant: { version: 1, base: SOURCE, values: [] },
        base: { string: encode(source) },
        history: null
      }
    })
    const swapped = await updateInstances([ids[0]!], VARIANT)
    expect(swapped).toEqual({ ok: true, warnings: [] })
    expect(listed().map((i) => i.source)).toEqual([VARIANT, SOURCE])
    expect(doc().history.undo.at(-1)?.label).toBe('Swap to Iron unloader')
    expect(entities()).toHaveLength(4)
    // Updating an unchanged source adds no step.
    const steps = doc().history.undo.length
    expect((await updateInstances(ids)).ok).toBe(true)
    expect(doc().history.undo).toHaveLength(steps)
  })

  it('refuses to update a missing source, and detaches with undo', async () => {
    const ids = await setup()
    useLibrary.setState((s) => ({
      index: { ...s.index, entries: s.index.entries.filter((e) => e.id !== SOURCE) }
    }))
    expect(await updateInstances(ids)).toEqual({
      ok: false,
      message: 'Unloader is no longer in the library: relink or detach it.'
    })
    // Not Grid itself: that would put it inside itself.
    expect(relinkChoices(doc(), useLibrary.getState().index).map((e) => e.title)).toEqual([
      'Iron unloader'
    ])
    expect(detachShownInstances([ids[0]!]).ok).toBe(true)
    expect(listed().map((i) => i.id)).toEqual([ids[1]])
    expect(entities()).toHaveLength(4)
    store().undo()
    expect(listed().map((i) => i.id)).toEqual(ids)
  })

  it('keeps an Alt+click member as one entity, and Ctrl toggles its instance as one', async () => {
    await setup()
    selectOnCanvas([0], 'replace', true)
    expect(noteFor(useSelectionNote.getState(), store().selection).member).toBe(true)
    selectOnCanvas([0], 'toggle')
    expect(store().selection).toEqual([0, 1])
    expect(noteFor(useSelectionNote.getState(), store().selection).member).toBe(false)
    selectOnCanvas([1], 'toggle')
    expect(store().selection).toEqual([])
  })

  it('selects an instance of tiles only by id, and moves it', async () => {
    read.mockResolvedValue({
      ok: true,
      value: {
        string: encode({
          blueprint: {
            item: 'blueprint',
            tiles: [{ name: 'concrete', position: { x: 0, y: 0 } }],
            version: 1
          }
        }),
        history: null,
        links: null
      }
    })
    const [id] = await setup()
    selectInstances([id!])
    expect(store().selection).toEqual([])
    expect(selectedIds()).toEqual([id])
    expect(selectionParts(doc(), store().selection, selectedIds()).whole).toHaveLength(1)
    expect(moveSelection(3, 0).ok).toBe(true)
    expect(listed()[0]?.placement.offset).toEqual({ x: 3, y: 0 })
    // Any other selection change drops the note.
    store().clearSelection()
    expect(selectedIds()).toEqual([])
  })

  it('selects the updated instances again after a swap', async () => {
    const ids = await setup()
    readVariant.mockResolvedValue({
      ok: true,
      value: {
        variant: { version: 1, base: SOURCE, values: [] },
        base: { string: encode(source) },
        history: null
      }
    })
    selectInstances([ids[1]!])
    expect((await updateInstances([ids[1]!], VARIANT)).ok).toBe(true)
    expect(selectedIds()).toEqual([ids[1]])
    expect(store().selection).toEqual([2, 3])
  })

  it('marks instances out of date when the source is saved with changes, and updates them', async () => {
    const ids = await setup()
    const stale = (): Set<string> =>
      staleIds(doc(), useSourceChecks.getState().checked, useLibrary.getState().index, null)
    const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
    checkSources(doc())
    await settle()
    expect(stale().size).toBe(0)

    // Unloader is saved with a third chest: the check reads it again, once.
    const grown = structuredClone(source) as { blueprint: { entities: unknown[] } }
    grown.blueprint.entities.push({
      entity_number: 3,
      name: 'iron-chest',
      position: { x: 2.5, y: 0.5 }
    })
    read.mockResolvedValue({
      ok: true,
      value: { string: encode(grown as BlueprintEnvelope), history: null, links: null }
    })
    useLibrary.setState((s) => ({
      index: {
        ...s.index,
        entries: s.index.entries.map((e) => (e.id === SOURCE ? { ...e, updatedAt: 'later' } : e))
      }
    }))
    expect(stale().size).toBe(0) // not read yet
    const reads = read.mock.calls.length
    checkSources(doc())
    checkSources(doc())
    await settle()
    expect(read.mock.calls).toHaveLength(reads + 1)
    expect([...stale()]).toEqual(ids)

    // Show changes works on a copy: the document is unchanged.
    const before = doc().envelope
    const shown = await showUpdateChanges(ids)
    expect(shown.ok).toBe(true)
    const preview = previewOf(useUpdatePreview.getState().preview, doc())
    expect(doc().envelope).toBe(before)
    expect(preview?.diff.added).toHaveLength(2)
    expect(read.mock.calls).toHaveLength(reads + 1) // the checked source is reused

    // Update all ends the preview and updates both as one step.
    expect((await updateAll(ids)).ok).toBe(true)
    expect(useUpdatePreview.getState().preview).toBeNull()
    expect(entities()).toHaveLength(6)
    expect(stale().size).toBe(0)
    store().undo()
    expect(entities()).toHaveLength(4)
    expect([...stale()]).toEqual(ids)
  })

  it('drops the preview once the document changes', async () => {
    const ids = await setup()
    expect((await showUpdateChanges(ids)).ok).toBe(true)
    expect(previewOf(useUpdatePreview.getState().preview, doc())).not.toBeNull()
    selectOnCanvas([0], 'replace')
    expect(moveSelection(0, 2).ok).toBe(true)
    expect(previewOf(useUpdatePreview.getState().preview, doc())).toBeNull()

    // A links-only edit (Detach) ends it too.
    expect((await showUpdateChanges(ids)).ok).toBe(true)
    expect(detachShownInstances([ids[0]!]).ok).toBe(true)
    expect(previewOf(useUpdatePreview.getState().preview, doc())).toBeNull()
  })

  it('reads a failed source again, and does not keep a read made obsolete by a save', async () => {
    await setup()
    const unloader = (): LibraryEntry =>
      useLibrary.getState().index.entries.find((e) => e.id === SOURCE)!
    read.mockResolvedValueOnce({ ok: false, message: 'busy' })
    expect(await freshSource(unloader())).toEqual({ ok: false, message: 'busy' })
    expect((await freshSource(unloader())).ok).toBe(true)
    const reads = read.mock.calls.length
    expect((await freshSource(unloader())).ok).toBe(true)
    expect(read.mock.calls).toHaveLength(reads) // a good read is kept

    // The entry is saved while a read runs: that read is not kept.
    useSourceChecks.setState({ checked: {} })
    const running = freshSource(unloader())
    useLibrary.setState((s) => ({
      index: {
        ...s.index,
        entries: s.index.entries.map((e) => (e.id === SOURCE ? { ...e, updatedAt: 'later' } : e))
      }
    }))
    expect((await running).ok).toBe(true)
    expect(useSourceChecks.getState().checked[SOURCE]).toBeUndefined()
  })
})

describe('selecting outside the instances', () => {
  it('selects loose entities, the members wired to them and the free tiles, and extracts them', async () => {
    clearUses()
    const parent: BlueprintEnvelope = {
      blueprint: {
        item: 'blueprint',
        entities: [{ entity_number: 1, name: 'iron-chest', position: { x: 4.5, y: 0.5 } }],
        tiles: [{ name: 'stone-path', position: { x: 4, y: 0 } }],
        version: 1
      }
    }
    store().closeDocument(doc().id)
    expect(store().openLibraryEntry(PARENT, encode(parent))).toEqual({ ok: true })
    expect(selectOutsideInstances()).toEqual({
      ok: true,
      warnings: ['Selected 1 entity outside sub-blueprints, 1 tile.']
    })
    await takeSubBlueprint(SOURCE)
    pasteAt({ parts: [], wires: [], offset: { x: 0, y: 0 }, state: '' })
    useTool.getState().setPaste(null)
    // Members 2 and 3 (indexes 1 and 2); wire the loose chest to member 3.
    const lookup = fallbackPrototypeLookup
    const wired = store().runCommand(connectWire, {
      a: { entity: 1, connector: 1 },
      b: { entity: 3, connector: 1 },
      db: null,
      lookup
    })
    expect(wired.ok).toBe(true)
    expect(selectOutsideInstances()).toEqual({
      ok: true,
      warnings: [
        'Selected 1 entity outside sub-blueprints, 1 sub-blueprint entity wired to them, 1 tile.'
      ]
    })
    expect(store().selection).toEqual([0, 2])
    expect(extractSelection().ok).toBe(true)
    const extracted = (doc().envelope as { blueprint: Blueprint }).blueprint
    expect(extracted.entities).toHaveLength(2)
    expect(extracted.wires).toEqual([[1, 1, 2, 1]])
    // The instance's concrete stays behind; the parent's own stone path comes along.
    expect(extracted.tiles?.map((t) => t.name)).toEqual(['stone-path'])
  })

  it('leaves out a selected tile erased since', () => {
    const parent: BlueprintEnvelope = {
      blueprint: {
        item: 'blueprint',
        entities: [{ entity_number: 1, name: 'iron-chest', position: { x: 4.5, y: 0.5 } }],
        tiles: [
          { name: 'stone-path', position: { x: 4, y: 0 } },
          { name: 'stone-path', position: { x: 5, y: 0 } }
        ],
        version: 1
      }
    }
    store().closeDocument(doc().id)
    expect(store().openLibraryEntry(PARENT, encode(parent))).toEqual({ ok: true })
    expect(selectOutsideInstances().ok).toBe(true)
    expect(store().runCommand(setTiles, { cells: [{ x: 5, y: 0 }], name: null }).ok).toBe(true)
    expect(extractSelection().ok).toBe(true)
    const extracted = (doc().envelope as { blueprint: Blueprint }).blueprint
    expect(extracted.tiles).toHaveLength(1)
  })

  it('refuses when everything belongs to an instance', async () => {
    clearUses()
    await takeSubBlueprint(SOURCE)
    pasteAt({ parts: [], wires: [], offset: { x: 0, y: 0 }, state: '' })
    expect(selectOutsideInstances()).toEqual({
      ok: false,
      message: 'Every entity here belongs to a sub-blueprint.'
    })
  })
})

describe('own parameters (11 § Own parameters)', () => {
  const key = { name: 'Bar', index: 0, count: 1, number: '7' }
  const parametrised: BlueprintEnvelope = {
    blueprint: {
      item: 'blueprint',
      entities: [{ entity_number: 1, name: 'iron-chest', position: { x: 0.5, y: 0.5 }, bar: 7 }],
      parameters: [{ type: 'number', number: '7', name: 'Bar' }],
      version: 1
    }
  }
  const bars = (): unknown[] => entities().map((e) => (e as { bar?: number }).bar)
  const set = (id: string, value: number): ReturnType<typeof changeOwnParameters> =>
    changeOwnParameters(id, setVariantValue, {
      value: { key, type: 'number', value },
      title: 'Bar'
    })

  it('sets a value on one instance as one undo step, keeps it over an update, and resets', async () => {
    clearUses()
    read.mockResolvedValue({
      ok: true,
      value: { string: encode(parametrised), history: null, links: null }
    })
    await dropSubBlueprint(SOURCE, { x: 2.5, y: 2.5 })
    expect(pasteAt({ parts: [], wires: [], offset: { x: 10, y: 2 }, state: '' }).ok).toBe(true)
    const [first, second] = doc().links.instances!
    await freshSource(useLibrary.getState().index.entries.find((e) => e.id === SOURCE)!)

    const steps = doc().history.undo.length
    expect(set(second!.id, 4)).toEqual({ ok: true, warnings: [] })
    expect(bars()).toEqual([7, 4])
    expect(doc().history.undo).toHaveLength(steps + 1)
    expect(doc().history.undo.at(-1)!.label).toBe('Set Bar')
    expect(selectionParts(doc(), store().selection, selectedIds()).whole[0]!.id).toBe(second!.id)

    expect((await updateInstances([first!.id, second!.id])).ok).toBe(true)
    expect(bars()).toEqual([7, 4])
    expect(doc().history.undo).toHaveLength(steps + 1)

    expect(resetOwnParameters(second!.id).ok).toBe(true)
    expect(bars()).toEqual([7, 7])
    expect(doc().links.instances![1]!.overrides).toBeUndefined()
    store().undo()
    expect(bars()).toEqual([7, 4])
  })

  it('asks for the parameters on Shift+click, then places with them as one step', async () => {
    clearUses()
    read.mockResolvedValue({
      ok: true,
      value: { string: encode(parametrised), history: null, links: null }
    })
    await takeSubBlueprint(SOURCE)
    const ghost = { parts: [], wires: [], offset: { x: 4, y: 2 }, state: '' }
    expect(pasteAt(ghost, undefined, true)).toEqual({ ok: true, warnings: [] })
    // Nothing is placed until the parameters are filled in.
    expect(entities()).toHaveLength(0)
    const ask = usePlaceParameters.getState().ask!
    expect(ask.offset).toEqual({ x: 4, y: 2 })
    const filled = changedOwn(SOURCE, undefined, setVariantValue, {
      value: { key, type: 'number', value: 4 },
      title: 'Bar'
    })
    if (!filled.ok || !filled.changes) throw new Error('not filled in')
    // A paste meanwhile does not change what the parameters were asked for.
    useTool.getState().setPaste(null)
    expect(placeHeldInstance(ask.offset, filled.changes, ask.instance).ok).toBe(true)
    expect(bars()).toEqual([4])
    expect(doc().links.instances![0]!.overrides!.values).toHaveLength(1)
    expect(doc().history.undo).toHaveLength(1)
    usePlaceParameters.getState().close()
  })

  it('places at once on Shift+click when there is nothing to fill in', async () => {
    clearUses()
    await takeSubBlueprint(SOURCE)
    pasteAt({ parts: [], wires: [], offset: { x: 4, y: 2 }, state: '' }, undefined, true)
    expect(usePlaceParameters.getState().ask).toBeNull()
    expect(entities()).toHaveLength(2)
  })

  it('says so while the source is not read', async () => {
    clearUses()
    await dropSubBlueprint(SOURCE, { x: 2.5, y: 2.5 })
    useSourceChecks.setState({ checked: {} })
    expect(set(doc().links.instances![0]!.id, 4)).toEqual({
      ok: false,
      message: 'The source of that sub-blueprint is still being read; try again.'
    })
  })
})
