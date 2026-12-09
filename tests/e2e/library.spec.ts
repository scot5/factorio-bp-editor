import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { importCorpus } from './fake-agent'
import { launchApp, openPanel } from './launch'

/**
 * The blueprint library (docs/spec/08-library.md): save to a folder, overwrite
 * with Ctrl+S, reopen after a relaunch with the undo history, search, rename
 * and delete.
 */

async function withApp(userData: string, run: (page: Page) => Promise<void>): Promise<void> {
  const app: ElectronApplication = await launchApp(userData)
  try {
    const page = await app.firstWindow()
    await page.waitForSelector('[data-testid="blueprint-canvas"] canvas')
    await run(page)
  } finally {
    await app.close()
  }
}

/** Deletes every entity of the blueprint on the canvas (one edit). */
async function deleteAll(page: Page): Promise<void> {
  const box = (await page.getByTestId('blueprint-canvas').boundingBox())!
  await page.mouse.move(box.x + 2, box.y + 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 2, box.y + box.height - 2, { steps: 4 })
  await page.mouse.up()
  await page.keyboard.press('Delete')
}

test('saves to a library folder, overwrites, and reopens after a relaunch', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))

  await withApp(userData, async (page) => {
    await openPanel(page, 'library')
    await expect(page.getByTestId('library-panel')).toContainText('Nothing saved yet')

    // A new folder starts in rename mode.
    await page.getByTestId('library-new-folder').click()
    await page.getByTestId('library-rename-input').fill('Trains')
    await page.keyboard.press('Enter')
    const folder = page.getByTestId('library-folder')
    await expect(folder).toHaveText(/Trains/)

    // Ctrl+S on a new document asks for a title and folder.
    await importCorpus(page, 'roboport.txt', '9 entities')
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('save-dialog')).toBeVisible()
    await page.getByTestId('save-title').fill('Roboport grid')
    await page.getByTestId('save-folder').selectOption({ label: 'Trains' })
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('save-dialog')).toBeHidden()
    await expect(page.getByTestId('toast')).toContainText('Saved “Roboport grid”')

    await folder.click() // opens the folder
    const entry = page.getByTestId('library-entry')
    await expect(entry).toHaveText(/Roboport grid/)

    // An edit, then Ctrl+S overwrites the entry without asking.
    await deleteAll(page)
    await expect(page.getByTestId('entity-count')).toHaveText('0 entities')
    await expect(page.getByTestId('dirty')).toBeVisible()
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('save-dialog')).toBeHidden()
    await expect(page.getByTestId('dirty')).toBeHidden()
    await expect(entry).toHaveCount(1)
  })

  await withApp(userData, async (page) => {
    await openPanel(page, 'library')
    await page.getByTestId('library-folder').click()
    await page.getByTestId('library-entry').dblclick()
    await expect(page.getByTestId('entity-count')).toHaveText('0 entities')
    await expect(page.getByTestId('dirty')).toBeHidden()

    // The undo history came back with it: Ctrl+Z undoes the last session's deletion.
    await page.getByTestId('blueprint-canvas').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('entity-count')).toHaveText('9 entities')
    await expect(page.getByTestId('dirty')).toBeVisible()
    await page.keyboard.press('Control+y')
    await expect(page.getByTestId('dirty')).toBeHidden()

    // Search finds it through its folder name too, with the path shown.
    await page.getByTestId('library-search').fill('trains grid')
    await expect(page.getByTestId('library-entry')).toHaveText(/Roboport grid.*Trains/)
    await page.getByTestId('library-search').fill('nothing like it')
    await expect(page.getByTestId('library-entry')).toHaveCount(0)
    await page.getByTestId('library-search').fill('')

    // Rename with F2, then delete the folder with its entry.
    await page.getByTestId('library-entry').focus()
    await page.keyboard.press('F2')
    await page.getByTestId('library-rename-input').fill('Roboports')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('library-entry')).toHaveText(/Roboports/)
    await page.getByTestId('library-folder').focus()
    await page.keyboard.press('Delete')
    await expect(page.getByTestId('library-confirm')).toContainText(
      'Delete the folder “Trains” and the entry in it?'
    )
    await page.getByTestId('library-confirm-delete').click()
    await expect(page.getByTestId('library-panel')).toContainText('Nothing saved yet')

    // The open document no longer belongs to an entry: Save asks again.
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('save-dialog')).toBeVisible()
    await page.keyboard.press('Escape')
  })
})

test('turns a book entry of an older library into a folder, and says so once', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  const id = '00000000-0000-4000-8000-000000000001'
  const library = join(userData, 'library')
  mkdirSync(join(library, 'entries'), { recursive: true })
  const at = '2026-11-01T00:00:00.000Z'
  writeFileSync(
    join(library, 'index.json'),
    JSON.stringify({
      version: 1,
      folders: [],
      entries: [
        {
          id,
          title: 'Old book',
          kind: 'blueprint_book',
          folder: null,
          createdAt: at,
          updatedAt: at
        }
      ]
    })
  )
  copyFileSync(join(__dirname, '../corpus/upgrade_book.txt'), join(library, 'entries', `${id}.txt`))

  await withApp(userData, async (page) => {
    await openPanel(page, 'library')
    await expect(page.getByTestId('library-notice')).toContainText(
      'The blueprint book “Old book” is now a folder.'
    )
    const folder = page.getByTestId('library-folder')
    await expect(folder).toHaveText(/Old book/)
    await folder.click()
    await expect(page.getByTestId('library-entry')).toHaveCount(14)
    await page.getByTestId('library-notice').getByRole('button', { name: 'Dismiss' }).click()
    await expect(page.getByTestId('library-notice')).toHaveCount(0)
  })

  // Told once: the next start has nothing to say.
  await withApp(userData, async (page) => {
    await openPanel(page, 'library')
    await expect(page.getByTestId('library-folder')).toHaveText(/Old book/)
    await expect(page.getByTestId('library-notice')).toHaveCount(0)
  })
})
