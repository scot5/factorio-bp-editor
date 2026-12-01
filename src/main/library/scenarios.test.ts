import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { parseScenario, type Scenario } from '@core/sim'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

const { ScenarioStore } = await import('./scenarios')
const { callLibrary, libraryResult } = await import('./ipc')
const { LibraryStore } = await import('./store')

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
