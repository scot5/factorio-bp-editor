import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { parseScenario, type Scenario } from '@core/sim'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, readFile: vi.fn(fs.readFile) }
})
const { readFile } = await import('node:fs/promises')

const { ScenarioStore } = await import('./scenarios')
const { callLibrary, libraryResult } = await import('./ipc')
const { LibraryError, LibraryStore } = await import('./store')

const shared = (): Scenario => {
  const parsed = parseScenario({
    version: 1,
    id: 'run',
    name: 'Provider run',
    seed: 0,
    slots: [{ id: 's7', label: 'Iron stop', match: { station: 'Iron' } }]
  })
  if (!parsed.ok) throw new Error(parsed.message)
  return parsed.scenario
}

describe('the shared scenario store', () => {
  it('saves, lists, reads and removes shared scenarios', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fbe-shared-'))
    const store = new ScenarioStore(dir)
    expect((await store.list()).entries).toEqual([])
    const entry = await store.create(shared())
    expect(entry).toMatchObject({ title: 'Provider run', slots: ['Iron stop'] })
    expect(await store.read(entry.id)).toEqual(shared())
    // A fresh store reads the same index.
    expect((await new ScenarioStore(dir).list()).entries).toEqual([entry])
    await store.remove(entry.id)
    expect(readdirSync(join(dir, 'scenarios'))).toEqual(['index.json'])
    await expect(store.read(entry.id)).rejects.toThrow('no longer exists')
  })

  it('refuses a malformed scenario, and reports a broken file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fbe-shared-'))
    const store = new ScenarioStore(dir)
    await expect(store.create({ version: 1 })).rejects.toThrow('could not be saved')
    const entry = await store.create(shared())
    writeFileSync(join(dir, 'scenarios', `${entry.id}.json`), '{')
    await expect(store.read(entry.id)).rejects.toThrow('could not be read')
  })

  it('reports an index it cannot read, without replacing it with an empty one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fbe-shared-'))
    const index = join(dir, 'scenarios', 'index.json')
    mkdirSync(index, { recursive: true }) // a folder: reading it fails, but not as "missing"
    const store = new ScenarioStore(dir)
    await expect(store.list()).rejects.toThrow('could not be read')
    await expect(store.create(shared())).rejects.toThrow('could not be read')
    // The failure is not kept: once the index is readable, it is used.
    rmSync(index, { recursive: true })
    const entry = await new ScenarioStore(dir).create(shared())
    expect((await store.list()).entries).toEqual([entry])
  })

  it('shares one first read of the index between overlapping calls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fbe-shared-'))
    const first = await new ScenarioStore(dir).create(shared())
    const store = new ScenarioStore(dir)
    vi.mocked(readFile).mockClear()
    const [, second] = await Promise.all([
      store.list(),
      store.create(shared()),
      store.read(first.id)
    ])
    const indexReads = vi
      .mocked(readFile)
      .mock.calls.filter(([file]) => String(file).endsWith('index.json'))
    expect(indexReads).toHaveLength(1)
    expect((await store.list()).entries.map((e) => e.id)).toEqual([first.id, second.id])
    expect((await new ScenarioStore(dir).list()).entries).toHaveLength(2)
  })

  it('turns file system failures into a library error, and keeps the index as it was', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fbe-shared-'))
    const store = new ScenarioStore(dir)
    const entry = await store.create(shared())
    const index = join(dir, 'scenarios', 'index.json')
    rmSync(index)
    mkdirSync(index) // the index can no longer be replaced
    await expect(store.remove(entry.id)).rejects.toThrow(LibraryError)
    await expect(store.remove(entry.id)).rejects.toThrow('could not be saved')
    // The entry and its file are still there.
    expect((await store.list()).entries).toEqual([entry])
    expect(await store.read(entry.id)).toEqual(shared())
  })

  it('is reached through the library call, with its arguments checked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fbe-shared-'))
    const library = new LibraryStore(dir)
    const scenarios = new ScenarioStore(dir)
    const call = (op: string, ...args: unknown[]): Promise<unknown> =>
      libraryResult(() => callLibrary(library, op, args, scenarios))
    expect(await call('createShared', shared())).toMatchObject({ ok: true })
    expect(await call('listShared')).toMatchObject({ ok: true, value: { entries: [{}] } })
    await expect(call('readShared', '../index')).rejects.toThrow('Invalid arguments')
    await expect(libraryResult(() => callLibrary(library, 'listShared', []))).rejects.toThrow(
      'Invalid arguments'
    )
  })
})
