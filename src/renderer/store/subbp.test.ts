import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encode, type BlueprintEnvelope } from '@core/codec'
import type { LibraryEntry } from '@core/library'
import { useDocuments } from './documents'
import { useLibrary } from './library'
import { deleteSelection, moveSelection } from './selection-actions'
import { dropSubBlueprint, takeSubBlueprint } from './subbp'
import { paintTiles } from './tile-actions'
import { useTool } from './tool'
import { flipPaste, pasteAt, turnPaste } from './clipboard-actions'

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

beforeEach(() => {
  for (const d of store().documents) store().closeDocument(d.id)
  useTool.getState().setPaste(null)
  read.mockReset().mockResolvedValue({
    ok: true,
    value: { string: encode(source), history: null, links: null }
  })
  useLibrary.setState({
    index: {
      version: 1,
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
    useLibrary.setState((s) => ({
      index: { ...s.index, entries: s.index.entries.map((e) => ({ ...e, uses: undefined })) }
    }))
    expect(await takeSubBlueprint(SOURCE)).toEqual({ ok: true, warnings: [] })
    expect(useTool.getState().paste?.instance?.title).toBe('Unloader')
    turnPaste('cw')
    flipPaste('vertical')
    expect(useTool.getState().paste?.instance?.orientation).toEqual({ turns: 1, mirror: true })
    // Undone in reverse order.
    flipPaste('vertical')
    turnPaste('ccw')
    expect(useTool.getState().paste?.instance?.orientation).toEqual({ turns: 0, mirror: false })

    const placed = pasteAt({ parts: [], offset: { x: 4, y: 2 }, state: '' })
    expect(placed.ok).toBe(true)
    expect(pasteAt({ parts: [], offset: { x: 10, y: 2 }, state: '' }).ok).toBe(true)
    const list = doc().links.instances?.['']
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
    useLibrary.setState((s) => ({
      index: { ...s.index, entries: s.index.entries.map((e) => ({ ...e, uses: undefined })) }
    }))
    const result = await dropSubBlueprint(SOURCE, { x: 20.2, y: 5.7 })
    expect(result.ok).toBe(true)
    expect(doc().links.instances?.['']).toHaveLength(1)
    expect(entities()).toHaveLength(2)
  })

  it('moves and deletes whole instances through the selection, and keeps the brush off their tiles', async () => {
    useLibrary.setState((s) => ({
      index: { ...s.index, entries: s.index.entries.map((e) => ({ ...e, uses: undefined })) }
    }))
    await takeSubBlueprint(SOURCE)
    pasteAt({ parts: [], offset: { x: 0, y: 0 }, state: '' })
    useTool.getState().setPaste(null)

    store().select([0])
    expect(moveSelection(1, 0)).toMatchObject({
      ok: false,
      message: 'Part of sub-blueprint Unloader. Edit the source, or detach it.'
    })
    store().select([0, 1])
    expect(moveSelection(2, 0).ok).toBe(true)
    expect(doc().links.instances?.['']?.[0]?.placement.offset).toEqual({ x: 2, y: 0 })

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
    useLibrary.setState((s) => ({
      index: { ...s.index, entries: s.index.entries.map((e) => ({ ...e, uses: undefined })) }
    }))
    // Grid taken in hand while another document is shown, then placed into Grid.
    const gridDoc = doc().id
    store().openEnvelope({ blueprint: { item: 'blueprint', version: 1 } })
    read.mockResolvedValueOnce({
      ok: true,
      value: { string: encode(source), history: null, links: null }
    })
    expect((await takeSubBlueprint(PARENT)).ok).toBe(true)
    store().setActiveDocument(gridDoc)
    expect(pasteAt({ parts: [], offset: { x: 0, y: 0 }, state: '' })).toEqual({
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
