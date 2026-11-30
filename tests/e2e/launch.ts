import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'

/**
 * Launches the built app with a fresh user-data folder, so tests never read or
 * change the developer's real settings and game-data cache.
 */
export async function launchApp(
  userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
): Promise<ElectronApplication> {
  return electron.launch({
    args: ['.'],
    env: { ...process.env, FBE_USER_DATA: userData }
  })
}

/**
 * Opens a side panel's tool window. Its stripe button toggles (a click on the
 * open one collapses the side), so it is clicked only while the tool is closed.
 */
export async function openPanel(page: Page, tool: string): Promise<void> {
  const button = page.getByTestId(`tab-${tool}`)
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click()
}
