import { app, shell, screen, BrowserWindow } from 'electron'
import { IpcChannel } from '@core/ipc'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { agentCommand } from './agent/command'
import { AgentService } from './agent/service'
import { ToolBridge } from './agent/tool-bridge'
import { BlueprintToolServer } from './agent/tool-server'
import { handleAssetProtocol, registerAssetScheme } from './assets/protocol'
import { AssetService } from './assets/service'
import { AGENT_INSTRUCTIONS, WEB_TOOLS } from '@core/agent'
import { agentPreferences, registerIpcHandlers } from './ipc'
import { Updater, registerUpdateHandlers, updatesEnabled } from './updater'
import { registerLibraryHandlers } from './library/ipc'
import { ScenarioStore } from './library/scenarios'
import { LibraryStore } from './library/store'
import { secureWebPreferences } from './security'
import { SettingsStore } from './settings'
import icon from '../../resources/icon.png?asset'

// Tests (and power users) can keep settings and caches in another folder.
if (process.env['FBE_USER_DATA']) app.setPath('userData', process.env['FBE_USER_DATA'])

// Custom schemes must be registered before the app is ready.
registerAssetScheme()

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#1e1e1e',
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: secureWebPreferences(join(__dirname, '../preload/index.js'))
  })

  // Developers can keep test and dev windows on another display without taking
  // focus: FBE_WINDOW_DISPLAY is a 0-based index into the connected displays.
  const displayIndex = Number(process.env['FBE_WINDOW_DISPLAY'] ?? NaN)
  const display = Number.isInteger(displayIndex) ? screen.getAllDisplays()[displayIndex] : undefined
  if (display) {
    const { x, y, width, height } = display.workArea
    const bounds = mainWindow.getBounds()
    mainWindow.setBounds({
      x: x + Math.max(0, Math.round((width - bounds.width) / 2)),
      y: y + Math.max(0, Math.round((height - bounds.height) / 2)),
      width: Math.min(bounds.width, width),
      height: Math.min(bounds.height, height)
    })
  }

  // The default menu has no app items, and on Windows F10 would focus it,
  // swallowing the debugger's Step key (09 § Controls). macOS keeps its app menu.
  if (process.platform !== 'darwin') mainWindow.removeMenu()

  mainWindow.on('ready-to-show', () => {
    if (display) mainWindow.showInactive()
    else mainWindow.show()
  })

  // Open external links in the user's browser, never in the app.
  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (details.url.startsWith('https://')) void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // Block in-app navigation away from the renderer (e.g. a file dropped outside the drop zone).
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (!(is.dev && devUrl && url.startsWith(devUrl))) event.preventDefault()
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

void app.whenReady().then(() => {
  electronApp.setAppUserModelId('dev.factorio-bp-editor')

  // F12 toggles DevTools in development; Ctrl+R is ignored in production.
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  const settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'))
  const assets = new AssetService(join(app.getPath('userData'), 'prototype-cache'), settings)
  handleAssetProtocol(() => assets.roots())
  // The agent is optional: nothing is spawned until the renderer asks (docs/spec/07-agent-acp.md).
  // Its blueprint tool calls go to the renderer, which owns the documents.
  const tools = new ToolBridge((call) => {
    const window = BrowserWindow.getAllWindows()[0]
    window?.webContents.send(IpcChannel.AgentToolCall, call)
    return window !== undefined
  })
  const toolServer = new BlueprintToolServer((docId, tool, args) => tools.call(docId, tool, args))
  const agent = new AgentService({
    scratchRoot: join(app.getPath('userData'), 'agent-scratch'),
    command: () => agentCommand(settings.get()),
    clientInfo: { name: 'factorio-bp-editor', version: app.getVersion() },
    mcpServers: async (docId) => [await toolServer.serverFor(docId)],
    onTeardown: () => toolServer.revokeAll(),
    onSessionClosed: (docId) => toolServer.revoke(docId),
    instructions: AGENT_INSTRUCTIONS,
    choices: () => {
      const { model, effort } = agentPreferences(settings)
      return { model, effort }
    },

    // Web search is off unless the user allows it (07 § Permissions); Claude Code reads this option.
    sessionMeta: () =>
      agentPreferences(settings).allowWebSearch
        ? undefined
        : { claudeCode: { options: { disallowedTools: [...WEB_TOOLS] } } }
  })
  app.on('will-quit', () => {
    void agent.stop()
    void toolServer.close()
  })
  registerIpcHandlers(assets, settings, agent, tools)
  const libraryDir = join(app.getPath('userData'), 'library')
  registerLibraryHandlers(new LibraryStore(libraryDir), new ScenarioStore(libraryDir))
  const updater = new Updater(updatesEnabled())
  registerUpdateHandlers(updater)
  createWindow()
  updater.start() // packaged builds only
  void assets.detect() // reads files only; the game is never started without a click

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
