import { ipcMain } from 'electron'
import type { JsonObject, RootKind } from '@core/codec'
import type { SignalValue } from '@core/edit'
import { IpcChannel } from '@core/ipc'
import {
  isLibraryId,
  isRootKind,
  MAX_SLOT,
  type FolderBookChanges,
  type FolderReplaceInput,
  type LibraryEntryUpdate,
  type LibraryResult,
  type LibraryVariantUpdate,
  type NewLibraryEntry
} from '@core/library'
import { pathOfKey } from '@core/model'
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

const optionalSlot = (value: unknown): number | undefined => {
  if (value === undefined) return undefined
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > MAX_SLOT)
    throw new BadArguments()
  return value as number
}

const optionalString = (value: unknown): string | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new BadArguments()
  return value
}

function signal(value: unknown): SignalValue | undefined {
  if (value === null || value === undefined) return undefined
  const input = record(value)
  return {
    name: text(input['name']),
    ...(input['type'] === undefined ? {} : { type: text(input['type']) }),
    ...(input['quality'] === undefined ? {} : { quality: text(input['quality']) })
  }
}

/** The changes of `setFolderBook`: a description, up to 4 icons, an active slot. */
function folderBookChanges(value: unknown): FolderBookChanges {
  const input = record(value)
  const icons = input['icons']
  if (icons !== undefined && (!Array.isArray(icons) || icons.length > 4)) throw new BadArguments()
  const description = optionalString(input['description'])
  const activeSlot = optionalSlot(input['activeSlot'])
  return {
    ...(description === undefined ? {} : { description }),
    ...(Array.isArray(icons) ? { icons: icons.map(signal) } : {}),
    ...(activeSlot === undefined ? {} : { activeSlot })
  }
}

/** A new string for an entry (`update`, and a replaced entry of `replaceFolder`). */
function entryUpdate(value: unknown): LibraryEntryUpdate {
  const input = record(value)
  return {
    kind: rootKind(input['kind']),
    string: text(input['string']),
    description: optionalText(input['description']),
    history: input['history'] as LibraryEntryUpdate['history'], // checked by the store
    links: input['links'] as LibraryEntryUpdate['links'] // checked by the store
  }
}

/** A matched child of `replaceFolder`: an entry (a new title, a new string) or a subfolder (a new name). */
function replaceMatch(value: unknown): FolderReplaceInput['matches'][string] {
  const input = record(value)
  const title = optionalText(input['title'])
  const name = optionalText(input['name'])
  if (input['type'] === 'folder')
    return { type: 'folder', id: id(input['id']), ...(name === undefined ? {} : { name }) }
  if (input['type'] !== 'entry') throw new BadArguments()
  return {
    type: 'entry',
    id: id(input['id']),
    ...(title === undefined ? {} : { title }),
    ...(input['update'] === undefined ? {} : { update: entryUpdate(input['update']) })
  }
}

/** The input of `replaceFolder`; the book itself is checked by the store as it explodes it. */
function folderReplace(value: unknown): FolderReplaceInput {
  const input = record(value)
  const remove = input['remove']
  if (!Array.isArray(remove)) throw new BadArguments()
  const matches: FolderReplaceInput['matches'] = {}
  for (const [key, match] of Object.entries(record(input['matches']))) {
    if (pathOfKey(key) === undefined || key === '') throw new BadArguments()
    matches[key] = replaceMatch(match)
  }
  const name = optionalText(input['name'])
  return {
    book: record(input['book']) as JsonObject,
    ...(name === undefined ? {} : { name }),
    matches,
    remove: remove.map(id)
  }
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
  const [a, b, c] = args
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
    case 'update':
      return store.update(id(a), entryUpdate(b))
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
      return store.moveEntry(id(a), folderId(b), optionalSlot(c))
    case 'removeEntry':
      return store.removeEntry(id(a))
    case 'createFolder':
      return store.createFolder(text(a), folderId(b))
    case 'renameFolder':
      return store.renameFolder(id(a), text(b))
    case 'moveFolder':
      return store.moveFolder(id(a), folderId(b), optionalSlot(c))
    case 'setFolderBook':
      return store.setFolderBook(id(a), folderBookChanges(b))
    case 'importBook':
      return store.importBook(folderId(a), record(b) as JsonObject) // checked by the store
    case 'replaceFolder':
      return store.replaceFolder(id(a), folderReplace(b))
    case 'readFolderTree':
      return store.readFolderTree(id(a))
    case 'takeConversion':
      return store.takeConversion()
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
