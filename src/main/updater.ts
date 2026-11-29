import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import { IpcChannel } from '@core/ipc'
import { releaseUrl, updateMode, type UpdateMode, type UpdateStatus } from '@core/updates'

/** First check after start-up, then every few hours while the app runs. */
const FIRST_CHECK_MS = 10_000
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000

/**
 * App updates from GitHub Releases (docs/spec/01-architecture.md § Packaging
 * and updates). Off in development and tests. Where the install can update
 * itself (`auto`) the update downloads in the background and installs on
 * restart; elsewhere (`notify`) the app links to the release page.
 */
export class Updater {
  private status: UpdateStatus
  private readonly mode: UpdateMode = updateMode(process.platform, !!process.env['APPIMAGE'])
  private version: string | undefined

  constructor(private readonly enabled: boolean) {
    this.status = enabled ? { state: 'idle' } : { state: 'disabled' }
  }

  getStatus(): UpdateStatus {
    return this.status
  }

  start(): void {
    if (!this.enabled) return
    autoUpdater.autoDownload = this.mode === 'auto'
    autoUpdater.autoInstallOnAppQuit = this.mode === 'auto'
    autoUpdater.on('checking-for-update', () => this.set({ state: 'checking' }))
    autoUpdater.on('update-not-available', () => this.set({ state: 'idle' }))
    autoUpdater.on('update-available', (info) => {
      this.version = info.version
      this.set({ state: 'available', version: info.version, mode: this.mode })
    })
    autoUpdater.on('download-progress', (progress) => {
      if (this.version)
        this.set({
          state: 'available',
          version: this.version,
          mode: this.mode,
          percent: Math.round(progress.percent)
        })
    })
    autoUpdater.on('update-downloaded', (info) =>
      this.set({ state: 'ready', version: info.version })
    )
    autoUpdater.on('error', (error) => this.set({ state: 'error', message: error.message }))
    const check = (): void => {
      autoUpdater.checkForUpdates().catch(() => undefined) // reported through 'error'
    }
    setTimeout(check, FIRST_CHECK_MS)
    setInterval(check, CHECK_EVERY_MS).unref()
  }

  /** Restarts into the downloaded update. */
  install(): void {
    if (this.status.state === 'ready') autoUpdater.quitAndInstall()
  }

  /** Opens the new version's release page in the browser (notify mode). */
  async openDownload(): Promise<void> {
    if (this.status.state === 'available') await shell.openExternal(releaseUrl(this.status.version))
  }

  private set(status: UpdateStatus): void {
    this.status = status
    for (const window of BrowserWindow.getAllWindows())
      window.webContents.send(IpcChannel.UpdatesStatusChanged, status)
  }
}

/** Updates run only in a packaged app, never in tests (which set FBE_USER_DATA) or with FBE_NO_UPDATES. */
export function updatesEnabled(): boolean {
  return app.isPackaged && !process.env['FBE_USER_DATA'] && !process.env['FBE_NO_UPDATES']
}

export function registerUpdateHandlers(updater: Updater): void {
  ipcMain.handle(IpcChannel.UpdatesGetStatus, (): UpdateStatus => updater.getStatus())
  ipcMain.handle(IpcChannel.UpdatesInstall, (): void => updater.install())
  ipcMain.handle(IpcChannel.UpdatesOpenDownload, (): Promise<void> => updater.openDownload())
}
