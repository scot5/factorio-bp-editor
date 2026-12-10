import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { encode, type JsonObject } from '../../src/core/codec'
import { launchApp, openPanel } from './launch'

/**
 * Folders as books in the Library panel (docs/spec/08-library.md § Folders and
 * books): import a book into folders, reorder by dragging, the active slot,
 * book details, Export as book with the variants question, and Replace from
 * book string (§ Replacing a folder).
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

test('replaces a folder from a book string: matched in place, new ones added, leftovers chosen', async () => {
  const V2 = 562949953421312
  const bp = (label: string, index: number, extra: JsonObject = {}): JsonObject => ({
    blueprint: { item: 'blueprint', label, ...extra, version: V2 },
    index
  })
  const book = (slots: JsonObject[]): string =>
    encode({
      blueprint_book: { blueprints: slots, item: 'blueprint-book', label: 'Rails', version: V2 }
    })
  await withApp(mkdtempSync(join(tmpdir(), 'fbe-e2e-')), async (page) => {
    await page.getByTestId('library-import-book').click()
    await page
      .getByTestId('import-book-text')
      .fill(book([bp('Iron', 0), bp('Copper', 1), bp('Steel', 2)]))
    await page.getByTestId('import-book-submit').click()
    const folder = page.getByTestId('library-folder')
    await folder.click()
    await expect(page.getByTestId('library-entry')).toHaveCount(3)
    const idOf = (title: string): Promise<string | null> =>
      page.getByTestId('library-entry').filter({ hasText: title }).getAttribute('data-id')
    const iron = await idOf('Iron')
    const steel = await idOf('Steel')

    // In the game: Iron changed and moved to slot 1, Copper gone, Depot added in slot 0.
    await folder.hover()
    await folder.getByTestId('library-replace-folder').click()
    const dialog = page.getByTestId('folder-replace-dialog')
    await dialog
      .getByTestId('folder-replace-text')
      .fill(book([bp('Depot', 0), bp('Iron', 1, { description: 'changed' }), bp('Steel', 2)]))
    await dialog.getByTestId('folder-replace-submit').click()
    await expect(dialog.getByTestId('folder-replace-summary')).toHaveText(
      '2 entries are replaced, and 1 entry added.'
    )
    await expect(dialog.getByTestId('folder-replace-pair')).toHaveCount(2)
    const left = dialog.getByTestId('folder-replace-leftover')
    await expect(left).toHaveText(/^Copper/)
    await expect(left.getByTestId('folder-replace-keep')).toBeChecked()
    await left.getByTestId('folder-replace-delete').check()
    await dialog.getByTestId('folder-replace-apply').click()
    await expect(dialog.getByTestId('folder-replace-done')).toHaveText(
      /^Replaced 2 entries, added 1 entry, deleted 1\./
    )
    await dialog.getByTestId('folder-replace-close').click()

    await expect
      .poll(() => titles(page))
      .toEqual([
        expect.stringContaining('Depot'),
        expect.stringContaining('Iron'),
        expect.stringContaining('Steel')
      ])
    // Same entries as before: Iron keeps its id and gets the step in its history.
    expect(await idOf('Iron')).toBe(iron)
    expect(await idOf('Steel')).toBe(steel)
    await page.getByTestId('library-entry').filter({ hasText: 'Iron' }).dblclick()
    await expect(page.getByTestId('undo-button')).toHaveAttribute(
      'title',
      'Undo replace from string (Ctrl+Z)'
    )
  })
})
