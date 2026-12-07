import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { LibraryResult } from '@core/library'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

const { callLibrary, libraryResult } = await import('./ipc')
const { LibraryStore } = await import('./store')

const store = (): InstanceType<typeof LibraryStore> =>
  new LibraryStore(mkdtempSync(join(tmpdir(), 'fbe-library-ipc-')))
const call = (
  s: InstanceType<typeof LibraryStore>,
  op: unknown,
  ...args: unknown[]
): Promise<LibraryResult<unknown>> => libraryResult(() => callLibrary(s, op, args))

describe('library calls', () => {
  it('runs a call and wraps its value', async () => {
    const s = store()
    const created = await call(s, 'create', {
      title: 'Mall',
      kind: 'blueprint',
      folder: null,
      string: '0eN…'
    })
    expect(created).toMatchObject({ ok: true, value: { title: 'Mall' } })
    expect(await call(s, 'list')).toMatchObject({
      ok: true,
      value: { entries: [{ title: 'Mall' }] }
    })
  })

  it('turns library errors into messages for the user', async () => {
    const result = await call(store(), 'read', '00000000-0000-4000-8000-000000000001')
    expect(result).toEqual({ ok: false, message: 'That library entry no longer exists.' })
  })

  it('refuses malformed arguments and unknown calls', async () => {
    const s = store()
    await expect(call(s, 'read', '../../settings.json')).rejects.toThrow('Invalid arguments')
    await expect(
      call(s, 'create', { title: 'X', kind: 'nope', folder: null, string: 'x' })
    ).rejects.toThrow('Invalid arguments')
    await expect(call(s, 'moveEntry', '00000000-0000-4000-8000-000000000001', 7)).rejects.toThrow(
      'Invalid arguments'
    )
    await expect(call(s, 'dropTables')).rejects.toThrow('Invalid arguments')
    await expect(call(s, 'readSim', '../x')).rejects.toThrow('Invalid arguments')
    await expect(call(s, 'writeSim', 7, {})).rejects.toThrow('Invalid arguments')
    await expect(call(s, 'createVariant', { base: '../x', title: 'V' })).rejects.toThrow(
      'Invalid arguments'
    )
    await expect(call(s, 'updateVariant', '../x', {})).rejects.toThrow('Invalid arguments')
    await expect(call(s, 'readVariant', 7)).rejects.toThrow('Invalid arguments')
  })

  it('creates, saves and reads a variant', async () => {
    const s = store()
    const base = await call(s, 'create', {
      title: 'Unloader',
      kind: 'blueprint',
      folder: null,
      string: '0eN…'
    })
    if (!base.ok) throw new Error(base.message)
    const baseId = (base.value as { id: string }).id
    const variant = await call(s, 'createVariant', { base: baseId, title: 'Iron' })
    if (!variant.ok) throw new Error(variant.message)
    const id = (variant.value as { id: string }).id
    const def = { version: 1, base: baseId, label: 'Iron', values: [] }
    expect(await call(s, 'updateVariant', id, { variant: def })).toMatchObject({ ok: true })
    expect(await call(s, 'readVariant', id)).toMatchObject({
      ok: true,
      value: { variant: def, base: { id: baseId, title: 'Unloader' } }
    })
  })
})
