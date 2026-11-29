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

// The only surface the renderer gets. Each method maps to one IPC channel;
// raw ipcRenderer is never exposed.
const api: BridgeApi = {
  app: {
    getInfo: () => ipcRenderer.invoke(IpcChannel.AppGetInfo)
  },
  files: {
    openBlueprint: () => ipcRenderer.invoke(IpcChannel.FilesOpenBlueprint),
    saveBlueprint: (contents, suggestedName) =>
      ipcRenderer.invoke(IpcChannel.FilesSaveBlueprint, contents, suggestedName)
  },
  clipboard: {
    readText: () => ipcRenderer.invoke(IpcChannel.ClipboardReadText),
    writeText: (text) => ipcRenderer.invoke(IpcChannel.ClipboardWriteText, text)
  },
  assets: {
    getStatus: () => ipcRenderer.invoke(IpcChannel.AssetsGetStatus),
    load: () => ipcRenderer.invoke(IpcChannel.AssetsLoad),
    chooseGamePath: () => ipcRenderer.invoke(IpcChannel.AssetsChooseGamePath),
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
    getPanels: () => ipcRenderer.invoke(IpcChannel.UiGetPanels),
    setPanels: (widths) => ipcRenderer.invoke(IpcChannel.UiSetPanels, widths)
  },
  agent: {
    getStatus: () => ipcRenderer.invoke(IpcChannel.AgentGetStatus),
    start: () => ipcRenderer.invoke(IpcChannel.AgentStart),
    stop: () => ipcRenderer.invoke(IpcChannel.AgentStop),
    prompt: (docId, text) => ipcRenderer.invoke(IpcChannel.AgentPrompt, docId, text),
    cancel: (docId) => ipcRenderer.invoke(IpcChannel.AgentCancel, docId),
    newChat: (docId) => ipcRenderer.invoke(IpcChannel.AgentNewChat, docId),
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
