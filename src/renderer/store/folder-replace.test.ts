import { beforeEach, describe, expect, it, vi } from 'vitest'
import { decode, encode, type JsonObject } from '@core/codec'
import { readHistoryFile, type HistoryFile } from '@core/edit'
import type { FolderReplaceInput, LibraryEntry, LibraryFolder } from '@core/library'

/** Replace from a book string on a folder (docs/spec/08-library.md § Replacing a folder). */

const FOLDER = '00000000-0000-4000-8000-000000000001'
const CLOSED = '00000000-0000-4000-8000-000000000002'
const CLEAN = '00000000-0000-4000-8000-000000000003'
const DIRTY = '00000000-0000-4000-8000-000000000004'
const LEFT = '00000000-0000-4000-8000-000000000005'

/** 2.0.0.0: a 2.x string, so nothing is migrated. */
const V2 = 562949953421312
const blueprint = (label: string, extra: JsonObject = {}): { blueprint: JsonObject } => ({
  blueprint: { item: 'blueprint', label, ...extra, version: V2 }
})

const folder: LibraryFolder = { id: FOLDER, name: 'Trains', parent: null, slot: 0 }
const strings = new Map<string, string>()
let entries: LibraryEntry[] = []

const entry = (id: string, title: string, slot: number): LibraryEntry => ({
  id,
  title,
  kind: 'blueprint',
  folder: FOLDER,
  slot,
  createdAt: '',
  updatedAt: ''
})

const replaceFolder = vi.fn<(id: string, input: FolderReplaceInput) => Promise<unknown>>(() =>
  Promise.resolve({
    ok: true,
    value: { replaced: 3, added: 1, folders: 0, removed: 1, kept: 0, skipped: 0, moved: 0 }
  })
)
const update = vi.fn<
  (id: string, data: { string: string; history?: HistoryFile }) => Promise<unknown>
>((id) => Promise.resolve({ ok: true, value: entries.find((e) => e.id === id) }))
const ok = (): Promise<{ ok: true; value: null }> => Promise.resolve({ ok: true, value: null })
vi.stubGlobal('window', {
  api: {
    library: {
      list: () => Promise.resolve({ ok: true, value: { version: 2, folders: [folder], entries } }),
      read: (id: string) =>
        Promise.resolve({
          ok: true,
          value: { string: strings.get(id), history: null, links: null }
        }),
      readVariant: ok,
      replaceFolder,
      update,
      writeChat: ok,
      writeSim: ok,
      readChat: ok,
      takeConversion: ok
    }
  }
})

const { applyFolderReplace, NOT_A_BOOK, outcomeText, prepareFolderReplace } =
  await import('./folder-replace')
const { useDocuments } = await import('./documents')
const { useLibrary } = await import('./library')
const { REPLACE_LABEL } = await import('./replace-actions')

const docs = (): ReturnType<typeof useDocuments.getState> => useDocuments.getState()
const docOf = (id: string): ReturnType<typeof docs>['documents'][number] =>
  docs().documents.find((d) => d.libraryId === id)!

const pasted = encode({
  blueprint_book: {
    blueprints: [
      { blueprint: blueprint('Closed', { description: 'new' }).blueprint, index: 0 },
      { blueprint: blueprint('Clean v2').blueprint, index: 1 },
      { blueprint: blueprint('Dirty').blueprint, index: 2 },
      { blueprint: blueprint('Added').blueprint, index: 3 }
    ],
    item: 'blueprint-book',
    label: 'Trains',
    version: V2
  }
})

beforeEach(async () => {
  replaceFolder.mockClear()
  update.mockClear()
  for (const d of docs().documents) docs().closeDocument(d.id)
  entries = [
    entry(CLOSED, 'Closed', 0),
    entry(CLEAN, 'Clean', 1),
    entry(DIRTY, 'Dirty', 2),
    entry(LEFT, 'Left', 7)
  ]
  for (const e of entries) strings.set(e.id, encode(blueprint(e.title)))
  await useLibrary.getState().refresh()
  expect(docs().openLibraryEntry(CLEAN, strings.get(CLEAN)!)).toEqual({ ok: true })
  expect(docs().openLibraryEntry(DIRTY, strings.get(DIRTY)!)).toEqual({ ok: true })
  docs().setActiveDocument(docOf(DIRTY).id)
  docs().runCommand((await import('@core/edit')).setDescription, { path: [], text: 'edited' })
})

describe('prepareFolderReplace', () => {
  it('refuses a string that is no book', async () => {
    expect(await prepareFolderReplace(FOLDER, encode(blueprint('A')))).toEqual({
      ok: false,
      message: NOT_A_BOOK
    })
  })

  it('matches by label then slot, follows labels in titles, and lists leftovers', async () => {
    const prepared = await prepareFolderReplace(FOLDER, pasted)
    if (!prepared.ok) throw new Error(prepared.message)
    const { pairs, leftovers, added } = prepared.value
    expect(pairs.map((p) => [p.pair.entry.id, p.pair.by, p.title, p.unsaved])).toEqual([
      [CLOSED, 'label', undefined, false],
      [CLEAN, 'slot', 'Clean v2', false],
      [DIRTY, 'label', undefined, true]
    ])
    expect(leftovers.map((l) => l.child.slot)).toEqual([7])
    expect(added).toEqual({ entries: 1, folders: 0 })
  })
})

describe('applyFolderReplace', () => {
  it('replaces closed entries through main and open ones in their tabs', async () => {
    const prepared = await prepareFolderReplace(FOLDER, pasted)
    if (!prepared.ok) throw new Error(prepared.message)
    const done = await applyFolderReplace(prepared.value, {}, new Set([LEFT]))
    if (!done.ok) throw new Error(done.message)

    const input = replaceFolder.mock.calls[0]![1]
    expect(input.remove).toEqual([LEFT])
    expect(Object.keys(input.matches)).toEqual(['0', '1', '2'])
    // The closed entry is replaced here, with the undo step in its saved history.
    const closed = input.matches['0']!
    expect(closed).toMatchObject({ type: 'entry', id: CLOSED, update: { description: 'new' } })
    if (closed.type !== 'entry' || !closed.update) throw new Error('no update')
    expect(decode(closed.update.string)).toEqual(blueprint('Closed', { description: 'new' }))
    const history = readHistoryFile(closed.update.history)!
    expect(history.undo.map((s) => s.label)).toEqual([REPLACE_LABEL])
    expect(history.cleanId).toBe(history.undo[0]!.id)
    // Open entries are only placed and named by main…
    expect(input.matches['1']).toEqual({ type: 'entry', id: CLEAN, title: 'Clean v2' })
    expect(input.matches['2']).toEqual({ type: 'entry', id: DIRTY })
    // …and replaced in their tabs: the clean one saved, the dirty one not.
    expect(docOf(CLEAN).envelope).toEqual(blueprint('Clean v2'))
    expect(docOf(CLEAN).history.undo.map((s) => s.label)).toEqual([REPLACE_LABEL])
    expect(update.mock.calls.map((c) => c[0])).toEqual([CLEAN])
    expect(docOf(DIRTY).history.undo.at(-1)?.label).toBe(REPLACE_LABEL)
    expect(done.value.notes).toEqual([
      'Dirty had unsaved changes: it is replaced in its tab but not saved.'
    ])
    expect(outcomeText(done.value.result)).toBe('Replaced 3 entries, added 1 entry, deleted 1.')
  })

  it('changes nothing when main refuses', async () => {
    const prepared = await prepareFolderReplace(FOLDER, pasted)
    if (!prepared.ok) throw new Error(prepared.message)
    replaceFolder.mockResolvedValueOnce({ ok: false, message: 'The library is full.' })
    expect(await applyFolderReplace(prepared.value, {}, new Set())).toEqual({
      ok: false,
      message: 'The library is full.'
    })
    expect(docOf(CLEAN).envelope).toEqual(blueprint('Clean'))
    expect(update).not.toHaveBeenCalled()
  })

  it('replaces in its tab an entry opened after the review, and tells of moved slots', async () => {
    const prepared = await prepareFolderReplace(FOLDER, pasted)
    if (!prepared.ok) throw new Error(prepared.message)
    expect(docs().openLibraryEntry(CLOSED, strings.get(CLOSED)!)).toEqual({ ok: true })
    replaceFolder.mockResolvedValueOnce({
      ok: true,
      value: { replaced: 3, added: 1, folders: 0, removed: 0, kept: 1, skipped: 0, moved: 2 }
    })
    const done = await applyFolderReplace(prepared.value, {}, new Set())
    if (!done.ok) throw new Error(done.message)
    // Main gets no string for it, so the tab cannot save the old one over the new.
    expect(replaceFolder.mock.calls[0]![1].matches['0']).toEqual({ type: 'entry', id: CLOSED })
    expect(docOf(CLOSED).envelope).toEqual(blueprint('Closed', { description: 'new' }))
    expect(update.mock.calls.map((c) => c[0]).toSorted()).toEqual([CLOSED, CLEAN].toSorted())
    expect(done.value.notes[0]).toBe('2 slots shared an index with another and moved to free ones.')
  })
})
