import { app, BrowserWindow, clipboard, dialog, ipcMain } from 'electron'
import { readFile, stat, writeFile } from 'fs/promises'
import { basename } from 'path'
import {
  IpcChannel,
  MAX_BLUEPRINT_FILE_BYTES,
  type AppInfo,
  type AssetStatus,
  type GamePathChoice,
  type OpenedFile,
  type SectionState,
  sanitizeSectionState
} from '@core/ipc'
import { sanitizeResearch, type ResearchBonuses } from '@core/analysis'
import { sanitizePanels, type SavedPanels } from '@core/panels'
import { MAX_SIM_FILE_BYTES, SCENARIO_FILE_EXTENSION } from '@core/sim'
import type { PrototypeDb } from '@core/prototypes'
import {
  CHOICE_PREFERENCES,
  DEFAULT_AGENT_PREFERENCES,
  isAgentDocId,
  isAgentPromptText,
  sanitizeAgentPreferences,
  type AgentPreferences,
  type AgentStatus,
  type AgentStopReason
} from '@core/agent'
import type { AgentService } from './agent/service'
import type { ToolBridge } from './agent/tool-bridge'
import type { AssetService } from './assets/service'
import type { SettingsStore } from './settings'

const TEXT_FILTERS = [
  { name: 'Blueprint strings', extensions: ['txt'] },
  { name: 'All files', extensions: ['*'] }
]

// Electron matches the last extension only, so `.fbe-scenario.json` files filter as json.
const SCENARIO_FILTERS = [
  { name: 'Scenarios', extensions: ['json'] },
  { name: 'All files', extensions: ['*'] }
]

/** Shows an open dialog and reads the chosen file, refusing one larger than `limit` bytes. */
async function openTextFile(
  window: BrowserWindow | null,
  filters: Electron.FileFilter[],
  limit: number
): Promise<OpenedFile | null> {
  const options = { properties: ['openFile' as const], filters }
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)
  const path = result.filePaths[0]
  if (result.canceled || !path) return null
  const { size } = await stat(path)
  if (size > limit) throw new Error(`File is too large (${Math.round(size / 1024 / 1024)} MB).`)
  return { name: basename(path), contents: await readFile(path, 'utf8') }
}

/** Shows a save dialog and writes `contents`; false when cancelled. */
async function saveTextFile(
  window: BrowserWindow | null,
  filters: Electron.FileFilter[],
  extension: string,
  contents: unknown,
  suggestedName: unknown
): Promise<boolean> {
  if (typeof contents !== 'string' || typeof suggestedName !== 'string') {
    throw new TypeError('Invalid arguments')
  }
  const options = { defaultPath: sanitizeFileName(suggestedName, extension), filters }
  const result = window
    ? await dialog.showSaveDialog(window, options)
    : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return false
  await writeFile(result.filePath, contents, 'utf8')
  return true
}

export function registerIpcHandlers(
  assets: AssetService,
  settings: SettingsStore,
  agent: AgentService,
  tools: ToolBridge
): void {
  ipcMain.handle(IpcChannel.AppGetInfo, (): AppInfo => ({
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    platform: process.platform
  }))

  ipcMain.handle(IpcChannel.FilesOpenBlueprint, (event) =>
    openTextFile(
      BrowserWindow.fromWebContents(event.sender),
      TEXT_FILTERS,
      MAX_BLUEPRINT_FILE_BYTES
    )
  )
  ipcMain.handle(IpcChannel.FilesSaveBlueprint, (event, contents: unknown, name: unknown) =>
    saveTextFile(BrowserWindow.fromWebContents(event.sender), TEXT_FILTERS, 'txt', contents, name)
  )
  // Scenario files (09 § Persistence): untrusted, at most 8 MB, validated by the renderer.
  ipcMain.handle(IpcChannel.FilesOpenScenario, (event) =>
    openTextFile(BrowserWindow.fromWebContents(event.sender), SCENARIO_FILTERS, MAX_SIM_FILE_BYTES)
  )
  ipcMain.handle(IpcChannel.FilesSaveScenario, (event, contents: unknown, name: unknown) =>
    saveTextFile(
      BrowserWindow.fromWebContents(event.sender),
      SCENARIO_FILTERS,
      SCENARIO_FILE_EXTENSION,
      contents,
      name
    )
  )

  ipcMain.handle(IpcChannel.AssetsGetStatus, (): AssetStatus => assets.getStatus())
  ipcMain.handle(IpcChannel.AssetsLoad, (): Promise<AssetStatus> => assets.load())
  ipcMain.handle(IpcChannel.AssetsGetDb, (): Promise<PrototypeDb | null> => assets.getDb())
  ipcMain.handle(IpcChannel.AssetsChooseGamePath, async (event): Promise<GamePathChoice> => {
    const window = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Select the Factorio folder (the one containing "data" and "bin")',
      properties: ['openDirectory' as const]
    }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    const path = result.filePaths[0]
    if (result.canceled || !path) return 'cancelled'
    return (await assets.setGamePath(path)) ? 'chosen' : 'invalid'
  })
  ipcMain.handle(IpcChannel.AssetsClearGamePath, (): Promise<AssetStatus> => assets.clearGamePath())
  // Push status changes to every window.
  assets.onStatus((status) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(IpcChannel.AssetsStatusChanged, status)
    }
  })

  ipcMain.handle(IpcChannel.UiGetSections, (): SectionState =>
    sanitizeSectionState(settings.get().sections)
  )
  ipcMain.handle(IpcChannel.UiSetSections, (_event, state: unknown): void => {
    settings.update({ sections: sanitizeSectionState(state) })
  })
  ipcMain.handle(IpcChannel.UiGetResearch, (): ResearchBonuses =>
    sanitizeResearch(settings.get().research)
  )
  ipcMain.handle(IpcChannel.UiSetResearch, (_event, research: unknown): void => {
    settings.update({ research: sanitizeResearch(research) })
  })
  ipcMain.handle(IpcChannel.UiGetPanels, (): SavedPanels => sanitizePanels(settings.get().panels))
  ipcMain.handle(IpcChannel.UiSetPanels, (_event, panels: unknown): void => {
    settings.update({ panels: sanitizePanels(panels) })
  })

  registerAgentHandlers(agent)
  ipcMain.handle(IpcChannel.AgentGetPreferences, (): AgentPreferences => agentPreferences(settings))
  ipcMain.handle(IpcChannel.AgentSetPreferences, (_event, patch: unknown): AgentPreferences => {
    const agentSettings = settings.get().agent ?? {}
    const clean = sanitizeAgentPreferences(patch)
    settings.update({ agent: { ...agentSettings, ...clean } })
    // A new model or reasoning level applies to the open chats too (07 § Model and reasoning).
    if (CHOICE_PREFERENCES.some((key) => key in clean)) void agent.applyChoices()
    return agentPreferences(settings)
  })
  ipcMain.handle(IpcChannel.AgentToolResult, (_event, callId: unknown, result: unknown): void => {
    if (typeof callId !== 'string') throw new TypeError('Invalid arguments')
    tools.resolve(callId, result)
  })

  ipcMain.handle(
    IpcChannel.ClipboardReadText,
    async (): Promise<string> => await clipboard.readText()
  )

  ipcMain.handle(IpcChannel.ClipboardWriteText, async (_event, text: unknown): Promise<void> => {
    if (typeof text !== 'string') throw new TypeError('Invalid arguments')
    await clipboard.writeText(text)
  })
}

/** The agent preferences in settings.json, with defaults for missing or malformed values. */
export function agentPreferences(settings: SettingsStore): AgentPreferences {
  return { ...DEFAULT_AGENT_PREFERENCES, ...sanitizeAgentPreferences(settings.get().agent) }
}

/** Agent channels (docs/spec/07-agent-acp.md). Every renderer argument is checked here. */
function registerAgentHandlers(agent: AgentService): void {
  ipcMain.handle(IpcChannel.AgentGetStatus, (): AgentStatus => agent.status())
  ipcMain.handle(IpcChannel.AgentStart, (): Promise<AgentStatus> => agent.start())
  ipcMain.handle(IpcChannel.AgentStop, (): Promise<void> => agent.stop())
  ipcMain.handle(
    IpcChannel.AgentPrompt,
    (_event, docId: unknown, text: unknown): Promise<AgentStopReason> => {
      if (!isAgentDocId(docId) || !isAgentPromptText(text)) throw new TypeError('Invalid arguments')
      return agent.prompt(docId, text)
    }
  )
  ipcMain.handle(IpcChannel.AgentCancel, (_event, docId: unknown): Promise<void> => {
    if (!isAgentDocId(docId)) throw new TypeError('Invalid arguments')
    return agent.cancel(docId)
  })
  ipcMain.handle(IpcChannel.AgentNewChat, (_event, docId: unknown): Promise<void> => {
    if (!isAgentDocId(docId)) throw new TypeError('Invalid arguments')
    return agent.newChat(docId)
  })
  ipcMain.handle(IpcChannel.AgentSetResume, (_event, docId: unknown, sessionId: unknown): void => {
    const validId = sessionId === null || (typeof sessionId === 'string' && sessionId.length <= 200)
    if (!isAgentDocId(docId) || !validId) throw new TypeError('Invalid arguments')
    agent.setResume(docId, sessionId)
  })
  ipcMain.handle(
    IpcChannel.AgentRespondPermission,
    (_event, requestId: unknown, optionId: unknown): void => {
      if (typeof requestId !== 'string' || (optionId !== null && typeof optionId !== 'string')) {
        throw new TypeError('Invalid arguments')
      }
      agent.respondPermission(requestId, optionId)
    }
  )
  agent.onEvent((event) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(IpcChannel.AgentEvent, event)
    }
  })
}

/** A safe default file name from a blueprint label (labels may contain rich text and symbols). */
export function sanitizeFileName(name: string, extension = 'txt'): string {
  const forbidden = '<>:"/\\|?*'
  const cleaned = [...name.replace(/\[[^\]]*\]/g, '')] // drop rich text tags
    .filter((c) => c.charCodeAt(0) >= 32 && !forbidden.includes(c))
    .join('')
    .trim()
    .slice(0, 80)
  return `${cleaned || 'blueprint'}.${extension}`
}
