import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { launchApp, openPanel } from './launch'

/**
 * Folders as books in the Library panel (docs/spec/08-library.md § Folders and
 * books): import a book into folders, reorder by dragging, the active slot,
 * book details, and Export as book with the variants question.
 */

const corpus = (name: string): string =>
  readFileSync(join(__dirname, '../corpus', name), 'utf8').trim()

async function withApp(userData: string, run: (page: Page) => Promise<void>): Promise<void> {
  const app: ElectronApplication = await launchApp(userData)
  try {
    const page = await app.firstWindow()
    await page.waitForSelector('[data-testid="blueprint-canvas"] canvas')
    await openPanel(page, 'library')
    await run(page)
  } finally {
    await app.close()
  }
}

const titles = (page: Page): Promise<string[]> =>
  page.getByTestId('library-entry').evaluateAll((rows) => rows.map((r) => r.textContent ?? ''))

test('imports a book as folders, reorders, sets the active slot and book details', async () => {
  await withApp(mkdtempSync(join(tmpdir(), 'fbe-e2e-')), async (page) => {
    await page.getByTestId('library-import-book').click()
    await page.getByTestId('import-book-text').fill(corpus('upgrade_book.txt'))
    await page.getByTestId('import-book-submit').click()
    await expect(page.getByTestId('import-book-dialog')).toHaveCount(0)

    const folder = page.getByTestId('library-folder')
    await expect(folder).toHaveText(/Upgrade planners/)
    await expect(folder).toHaveAttribute('aria-selected', 'true')
    await folder.click()
    const rows = page.getByTestId('library-entry')
    await expect(rows).toHaveCount(14)
    // Labels are plain text: icons by name, no [item=…] tags.
    expect((await titles(page)).join('\n')).not.toContain('[item=')

    // Drag the third entry onto the top half of the first: it takes the first slot.
    const before = await titles(page)
    const first = (await rows.nth(0).boundingBox())!
    await rows.nth(2).dragTo(rows.nth(0), { targetPosition: { x: first.width / 2, y: 2 } })
    await expect
      .poll(() => titles(page))
      .toEqual([before[2], before[0], before[1], ...before.slice(3)])

    // Make the second row the active slot: the star moves there.
    await rows.nth(1).hover()
    await rows.nth(1).getByTestId('library-make-active').click()
    await expect(rows.nth(1).getByTestId('library-active')).toBeVisible()
    await expect(page.getByTestId('library-active')).toHaveCount(1)

    // Book details: the description is kept.
    await folder.hover()
    await folder.getByTestId('library-folder-details').click()
    await page.getByTestId('folder-book-description').fill('All the upgrades')
    await page.getByTestId('folder-book-save').click()
    await expect(page.getByTestId('folder-book-dialog')).toHaveCount(0)
    await folder.hover()
    await folder.getByTestId('library-folder-details').click()
    await expect(page.getByTestId('folder-book-description')).toHaveValue('All the upgrades')
    await page.keyboard.press('Escape')

    // Export as book: no variants, so the string is there at once.
    await folder.hover()
    await folder.getByTestId('library-export-folder').click()
    const dialog = page.getByTestId('folder-export-dialog')
    await expect(dialog.getByTestId('folder-export-variants')).toHaveCount(0)
    await expect(dialog.getByTestId('export-text')).toHaveValue(/^0e/)
  })
})

test('asks what to do with variants when exporting a folder that holds some', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  const library = join(userData, 'library')
  mkdirSync(join(library, 'entries'), { recursive: true })
  const id = (n: number): string => `00000000-0000-4000-8000-00000000000${n}`
  const at = '2026-12-01T00:00:00.000Z'
  writeFileSync(
    join(library, 'index.json'),
    JSON.stringify({
      version: 2,
      folders: [{ id: id(1), name: 'Bots', parent: null, slot: 0 }],
      entries: [
        {
          id: id(2),
          title: 'Roboport',
          kind: 'blueprint',
          folder: id(1),
          slot: 0,
          createdAt: at,
          updatedAt: at
        },
        {
          id: id(3),
          title: 'Copy',
          kind: 'variant',
          base: id(2),
          folder: id(1),
          createdAt: at,
          updatedAt: at
        }
      ]
    })
  )
  writeFileSync(join(library, 'entries', `${id(2)}.txt`), corpus('roboport.txt'))
  writeFileSync(
    join(library, 'entries', `${id(3)}.variant.json`),
    JSON.stringify({ version: 1, base: id(2), values: [], label: 'Copy' })
  )

  await withApp(userData, async (page) => {
    const folder = page.getByTestId('library-folder')
    await folder.hover()
    await folder.getByTestId('library-export-folder').click()
    const dialog = page.getByTestId('folder-export-dialog')
    await expect(dialog.getByTestId('folder-export-variants')).toBeVisible()
    // Nothing is exported until the user chooses.
    await expect(dialog.getByTestId('export-text')).toHaveCount(0)
    await dialog.getByTestId('folder-export-alongside').check()
    await expect(dialog.getByTestId('export-text')).toHaveValue(/^0e/)
  })
})
