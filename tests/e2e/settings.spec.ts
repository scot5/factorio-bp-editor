import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { launchApp } from './launch'

/**
 * The Settings dialog (04 § Settings): the game folder the user chose
 * overrides detection until "Find automatically", and the agent settings
 * are the same as on the Agent tab.
 */

let app: ElectronApplication
let page: Page
let userData: string
let game: string

/** A folder that passes `validateInstall`: data/base/info.json and the executable. */
function fakeInstall(root: string): string {
  const dir = join(root, 'Factorio')
  mkdirSync(join(dir, 'data', 'base'), { recursive: true })
  writeFileSync(join(dir, 'data', 'base', 'info.json'), JSON.stringify({ version: '2.0.99' }))
  const exe =
    process.platform === 'darwin'
      ? join(dir, 'MacOS', 'factorio')
      : join(dir, 'bin', 'x64', process.platform === 'win32' ? 'factorio.exe' : 'factorio')
  mkdirSync(join(exe, '..'), { recursive: true })
  writeFileSync(exe, '')
  return dir
}

function settings(): { gamePath?: string; agent?: Record<string, unknown> } {
  return JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')) as {
    gamePath?: string
    agent?: Record<string, unknown>
  }
}

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  game = fakeInstall(mkdtempSync(join(tmpdir(), 'fbe-game-')))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ gamePath: game }))
  app = await launchApp(userData)
  page = await app.firstWindow()
})

test.afterAll(async () => {
  await app?.close()
})

test('shows the chosen game folder and can go back to detection', async () => {
  await page.getByTestId('settings-button').click()
  const dialog = page.getByTestId('settings-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByTestId('settings-game-install')).toHaveText(
    'Factorio 2.0.99 (chosen folder)'
  )
  await expect(dialog.getByTestId('settings-game-path')).toHaveText(game)
  await expect(dialog.getByTestId('settings-load-game')).toHaveText('Load game data')
  await dialog.getByTestId('settings-detect-game').click()
  // Whatever detection finds here (nothing on CI), it is not the chosen folder.
  await expect(dialog.getByTestId('settings-detect-game')).toBeHidden()
  await expect(dialog.getByTestId('settings-game-install')).not.toContainText('chosen folder')
  await expect.poll(() => settings().gamePath).toBeUndefined()
})

test('holds the agent settings, saved like the Agent tab’s', async () => {
  const dialog = page.getByTestId('settings-dialog')
  await expect(dialog.getByTestId('agent-choice-model')).toBeVisible()
  await dialog.getByTestId('agent-allow-web').check()
  await expect.poll(() => settings().agent?.['allowWebSearch']).toBe(true)
  await dialog.getByTestId('settings-close').click()
  await expect(dialog).toBeHidden()
})

test('Ctrl+, opens it', async () => {
  await page.keyboard.press('Control+Comma')
  await expect(page.getByTestId('settings-dialog')).toBeVisible()
  await expect(page.getByTestId('agent-allow-web')).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('settings-dialog')).toBeHidden()
})
