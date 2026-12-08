import { ipcMain } from 'electron'
import type { RootKind } from '@core/codec'
import { IpcChannel } from '@core/ipc'
import {
  isLibraryId,
  isRootKind,
  type LibraryResult,
  type LibraryVariantUpdate,
  type NewLibraryEntry
} from '@core/library'
import { isSharedId } from '@core/sim'
import type { ScenarioStore } from './scenarios'
import { LibraryError, type LibraryStore } from './store'

/** Arguments from the renderer are untrusted: each call checks its own. */
class BadArguments extends Error {}

const id = (value: unknown): string => {
  if (!isLibraryId(value)) throw new BadArguments()
  return value
}
const folderId = (value: unknown): string | null => (value === null ? null : id(value))
const text = (value: unknown): string => {
  if (typeof value !== 'string') throw new BadArguments()
  return value
}
const optionalText = (value: unknown): string | undefined =>
  value === undefined ? undefined : text(value)
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadArguments()
  return value as Record<string, unknown>
}
function rootKind(value: unknown): RootKind {
  if (!isRootKind(value)) throw new BadArguments()
  return value
}

const sharedId = (value: unknown): string => {
  if (!isSharedId(value)) throw new BadArguments()
  return value
}

/** Runs one shared scenario call (09 § Scenario library), or undefined when `op` is not one. */
function callShared(scenarios: ScenarioStore | undefined, op: unknown, a: unknown): unknown {
  if (op !== 'listShared' && op !== 'readShared' && op !== 'createShared' && op !== 'removeShared')
    return undefined
  if (!scenarios) throw new BadArguments()
  if (op === 'listShared') return scenarios.list()
  if (op === 'readShared') return scenarios.read(sharedId(a))
  if (op === 'createShared') return scenarios.create(a) // checked by the store
  return scenarios.remove(sharedId(a))
}

/** Runs one library call by name (docs/spec/08-library.md). */
export function callLibrary(
  store: LibraryStore,
  op: unknown,
  args: unknown[],
  scenarios?: ScenarioStore
): unknown {
  const [a, b] = args
  const shared = callShared(scenarios, op, a)
  if (shared !== undefined) return shared
  switch (op) {
    case 'list':
      return store.list()
    case 'read':
      return store.read(id(a))
    case 'create': {
      const input = record(a)
      return store.create({
        title: text(input['title']),
        kind: rootKind(input['kind']),
        folder: folderId(input['folder']),
        string: text(input['string']),
        description: optionalText(input['description']),
        history: input['history'] as NewLibraryEntry['history'], // checked by the store
        links: input['links'] as NewLibraryEntry['links'] // checked by the store
      })
    }
    case 'update': {
      const input = record(b)
      return store.update(id(a), {
        kind: rootKind(input['kind']),
        string: text(input['string']),
        description: optionalText(input['description']),
        history: input['history'] as NewLibraryEntry['history'], // checked by the store
        links: input['links'] as NewLibraryEntry['links'] // checked by the store
      })
    }
    case 'readVariant':
      return store.readVariant(id(a))
    case 'createVariant': {
      const input = record(a)
      return store.createVariant({ base: id(input['base']), title: text(input['title']) })
    }
    case 'updateVariant': {
      const input = record(b)
      return store.updateVariant(id(a), {
        variant: input['variant'] as LibraryVariantUpdate['variant'], // checked by the store
        description: optionalText(input['description']),
        history: input['history'] as LibraryVariantUpdate['history'] // checked by the store
      })
    }
    case 'readChat':
      return store.readChat(id(a))
    case 'writeChat':
      return store.writeChat(id(a), b)
    case 'readSim':
      return store.readSim(id(a))
    case 'writeSim':
      return store.writeSim(id(a), b)
    case 'renameEntry':
      return store.renameEntry(id(a), text(b))
    case 'moveEntry':
      return store.moveEntry(id(a), folderId(b))
    case 'removeEntry':
      return store.removeEntry(id(a))
    case 'createFolder':
      return store.createFolder(text(a), folderId(b))
    case 'renameFolder':
      return store.renameFolder(id(a), text(b))
    case 'moveFolder':
      return store.moveFolder(id(a), folderId(b))
    case 'removeFolder':
      return store.removeFolder(id(a))
    default:
      throw new BadArguments()
  }
}

/** Wraps a call's outcome: library errors become a message, anything else is a bug and throws. */
export async function libraryResult(run: () => unknown): Promise<LibraryResult<unknown>> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    if (error instanceof LibraryError) return { ok: false, message: error.message }
    if (error instanceof BadArguments) throw new TypeError('Invalid arguments', { cause: error })
    throw error
  }
}

export function registerLibraryHandlers(store: LibraryStore, scenarios: ScenarioStore): void {
  ipcMain.handle(IpcChannel.LibraryCall, (_event, op: unknown, ...args: unknown[]) =>
    libraryResult(() => callLibrary(store, op, args, scenarios))
  )
}
