import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { importCorpus } from './fake-agent'
import { launchApp, openPanel } from './launch'

/**
 * Circuit debugger step 9 (docs/spec/09-circuit-debugger.md § Persistence):
 * a library entry keeps its scenarios after a relaunch, and scenarios go to
 * and come from `.fbe-scenario.json` files.
 */

async function withApp(
  userData: string,
  run: (page: Page, app: ElectronApplication) => Promise<void>
): Promise<void> {
  const app = await launchApp(userData)
  try {
    const page = await app.firstWindow()
    await page.waitForSelector('[data-testid="blueprint-canvas"] canvas')
    await run(page, app)
  } finally {
    await app.close()
  }
}

async function startDebug(page: Page): Promise<void> {
  await page.getByTestId('debug-button').click()
  await expect(page.getByTestId('timeline')).toBeVisible()
}

test('a library entry keeps its scenarios after a relaunch; scenarios export and import', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  const file = join(mkdtempSync(join(tmpdir(), 'fbe-scenario-')), 'run.fbe-scenario.json')

  await withApp(userData, async (page, app) => {
    await importCorpus(page, 'provider_station.txt', /entities/)
    await startDebug(page)
    // Not in the library yet: the config is for this session only.
    await expect(page.getByTestId('scenario-session-only')).toBeVisible()
    await page.keyboard.press('Control+s')
    await page.getByTestId('save-title').fill('Provider')
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('save-dialog')).toBeHidden()
    await expect(page.getByTestId('scenario-session-only')).toBeHidden()

    await page.getByTestId('scenario-new').click()
    await page.getByTestId('scenario-name').fill('Two trains')
    await page.getByTestId('scenario-name').blur()
    await expect(page.getByTestId('scenario-select')).toContainText('Two trains')

    // Export with the save dialog answered in main.
    await app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = (() =>
        Promise.resolve({ canceled: false, filePath: path })) as typeof dialog.showSaveDialog
    }, file)
    await page.getByTestId('scenario-export').click()
    await expect.poll(() => readFileSync(file, 'utf8')).toContain('"name": "Two trains"')
    // Written 500 ms after the last change: wait for the entry's sim.json to hold it.
    const entries = join(userData, 'library', 'entries')
    await expect
      .poll(() =>
        readdirSync(entries)
          .filter((f) => f.endsWith('.sim.json'))
          .map((f) => readFileSync(join(entries, f), 'utf8'))
          .join('')
      )
      .toContain('"name":"Two trains"')
  })

  await withApp(userData, async (page, app) => {
    await openPanel(page, 'library')
    await page.getByTestId('library-entry').dblclick()
    await startDebug(page)
    await expect(page.getByTestId('scenario-select')).toContainText('Two trains')
    await expect(page.getByTestId('scenario-select').locator('option:checked')).toHaveText(
      'Two trains'
    )

    // Import the exported file under another name: a new scenario (its id was taken).
    writeFileSync(file, readFileSync(file, 'utf8').replace('Two trains', 'Imported'))
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = (() =>
        Promise.resolve({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog
    }, file)
    await page.getByTestId('scenario-import').click()
    await expect(page.getByTestId('scenario-select').locator('option:checked')).toHaveText(
      'Imported'
    )
    await expect(page.getByTestId('scenario-select').locator('option')).toHaveCount(3)

    // A file that is not a scenario is refused with a message.
    writeFileSync(file, '{"version": 1}')
    await page.getByTestId('scenario-import').click()
    await expect(page.getByTestId('scenario-file-error')).toContainText('Not a scenario')
  })
})
