import { contextBridge, ipcRenderer } from 'electron'
import type { AgentEvent, AgentToolCall, ToolResult } from '@core/agent'
import { IpcChannel, type AssetStatus, type BridgeApi } from '@core/ipc'
import type { UpdateStatus } from '@core/updates'

/** A readable message for a thrown value, which need not be an `Error`. */
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return 'The tool call failed.'
}

/** A library call over its one channel (docs/spec/08-library.md). */
function libraryCall<T>(op: string, ...args: unknown[]): Promise<T> {
  return ipcRenderer.invoke(IpcChannel.LibraryCall, op, ...args) as Promise<T>
}

// The only surface the renderer gets. Each method maps to one IPC channel;
// raw ipcRenderer is never exposed.
const api: BridgeApi = {
  app: {
    getInfo: () => ipcRenderer.invoke(IpcChannel.AppGetInfo)
  },
  files: {
    openBlueprint: () => ipcRenderer.invoke(IpcChannel.FilesOpenBlueprint),
    saveBlueprint: (contents, suggestedName) =>
      ipcRenderer.invoke(IpcChannel.FilesSaveBlueprint, contents, suggestedName),
    openScenario: () => ipcRenderer.invoke(IpcChannel.FilesOpenScenario),
    saveScenario: (contents, suggestedName) =>
      ipcRenderer.invoke(IpcChannel.FilesSaveScenario, contents, suggestedName)
  },
  clipboard: {
    readText: () => ipcRenderer.invoke(IpcChannel.ClipboardReadText),
    writeText: (text) => ipcRenderer.invoke(IpcChannel.ClipboardWriteText, text)
  },
  assets: {
    getStatus: () => ipcRenderer.invoke(IpcChannel.AssetsGetStatus),
    load: () => ipcRenderer.invoke(IpcChannel.AssetsLoad),
    chooseGamePath: () => ipcRenderer.invoke(IpcChannel.AssetsChooseGamePath),
    clearGamePath: () => ipcRenderer.invoke(IpcChannel.AssetsClearGamePath),
    getDb: () => ipcRenderer.invoke(IpcChannel.AssetsGetDb),
    onStatus: (listener) => {
      const handler = (_event: unknown, status: AssetStatus): void => listener(status)
      ipcRenderer.on(IpcChannel.AssetsStatusChanged, handler)
      return () => {
        ipcRenderer.removeListener(IpcChannel.AssetsStatusChanged, handler)
      }
    }
  },
  updates: {
    getStatus: () => ipcRenderer.invoke(IpcChannel.UpdatesGetStatus),
    install: () => ipcRenderer.invoke(IpcChannel.UpdatesInstall),
    openDownload: () => ipcRenderer.invoke(IpcChannel.UpdatesOpenDownload),
    onStatus: (listener) => {
      const handler = (_event: unknown, status: UpdateStatus): void => listener(status)
      ipcRenderer.on(IpcChannel.UpdatesStatusChanged, handler)
      return () => {
        ipcRenderer.removeListener(IpcChannel.UpdatesStatusChanged, handler)
      }
    }
  },
  ui: {
    getSections: () => ipcRenderer.invoke(IpcChannel.UiGetSections),
    setSections: (state) => ipcRenderer.invoke(IpcChannel.UiSetSections, state),
    getResearch: () => ipcRenderer.invoke(IpcChannel.UiGetResearch),
    setResearch: (research) => ipcRenderer.invoke(IpcChannel.UiSetResearch, research),
    getPanels: () => ipcRenderer.invoke(IpcChannel.UiGetPanels),
    setPanels: (panels) => ipcRenderer.invoke(IpcChannel.UiSetPanels, panels)
  },
  library: {
    list: () => libraryCall('list'),
    read: (id) => libraryCall('read', id),
    create: (entry) => libraryCall('create', entry),
    update: (id, entry) => libraryCall('update', id, entry),
    readVariant: (id) => libraryCall('readVariant', id),
    createVariant: (variant) => libraryCall('createVariant', variant),
    updateVariant: (id, variant) => libraryCall('updateVariant', id, variant),
    readChat: (id) => libraryCall('readChat', id),
    writeChat: (id, chat) => libraryCall('writeChat', id, chat),
    readSim: (id) => libraryCall('readSim', id),
    writeSim: (id, file) => libraryCall('writeSim', id, file),
    listShared: () => libraryCall('listShared'),
    readShared: (id) => libraryCall('readShared', id),
    createShared: (scenario) => libraryCall('createShared', scenario),
    removeShared: (id) => libraryCall('removeShared', id),
    renameEntry: (id, title) => libraryCall('renameEntry', id, title),
    moveEntry: (id, folder, slot) => libraryCall('moveEntry', id, folder, slot),
    removeEntry: (id) => libraryCall('removeEntry', id),
    createFolder: (name, parent) => libraryCall('createFolder', name, parent),
    renameFolder: (id, name) => libraryCall('renameFolder', id, name),
    moveFolder: (id, parent, slot) => libraryCall('moveFolder', id, parent, slot),
    setFolderBook: (id, changes) => libraryCall('setFolderBook', id, changes),
    importBook: (parent, book) => libraryCall('importBook', parent, book),
    replaceFolder: (id, input) => libraryCall('replaceFolder', id, input),
    readFolderTree: (id) => libraryCall('readFolderTree', id),
    takeConversion: () => libraryCall('takeConversion'),
    removeFolder: (id) => libraryCall('removeFolder', id)
  },
  agent: {
    getStatus: () => ipcRenderer.invoke(IpcChannel.AgentGetStatus),
    start: () => ipcRenderer.invoke(IpcChannel.AgentStart),
    stop: () => ipcRenderer.invoke(IpcChannel.AgentStop),
    prompt: (docId, text) => ipcRenderer.invoke(IpcChannel.AgentPrompt, docId, text),
    cancel: (docId) => ipcRenderer.invoke(IpcChannel.AgentCancel, docId),
    newChat: (docId) => ipcRenderer.invoke(IpcChannel.AgentNewChat, docId),
    setResume: (docId, sessionId) =>
      ipcRenderer.invoke(IpcChannel.AgentSetResume, docId, sessionId),
    respondPermission: (requestId, optionId) =>
      ipcRenderer.invoke(IpcChannel.AgentRespondPermission, requestId, optionId),
    onEvent: (listener) => {
      const handler = (_event: unknown, event: AgentEvent): void => listener(event)
      ipcRenderer.on(IpcChannel.AgentEvent, handler)
      return () => {
        ipcRenderer.removeListener(IpcChannel.AgentEvent, handler)
      }
    },
    getPreferences: () => ipcRenderer.invoke(IpcChannel.AgentGetPreferences),
    setPreferences: (patch) => ipcRenderer.invoke(IpcChannel.AgentSetPreferences, patch),
    onToolCall: (run) => {
      const handler = (_event: unknown, call: AgentToolCall): void => {
        void run(call)
          .catch((error: unknown): ToolResult => ({
            ok: false,
            code: 'internal',
            message: errorMessage(error)
          }))
          .then((result) => ipcRenderer.invoke(IpcChannel.AgentToolResult, call.callId, result))
      }
      ipcRenderer.on(IpcChannel.AgentToolCall, handler)
      return () => {
        ipcRenderer.removeListener(IpcChannel.AgentToolCall, handler)
      }
    }
  }
}

contextBridge.exposeInMainWorld('api', api)
