import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { importCorpus } from './fake-agent'
import { launchApp, openPanel } from './launch'

/**
 * Blueprint variants in the library (docs/spec/10-variants.md § Library,
 * § Editing a variant): create one from a saved blueprint, open it read-only,
 * reopen it after a relaunch, and delete it with its base.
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

test('creates a variant of a library blueprint and opens it read-only', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  let count = ''

  await withApp(userData, async (page) => {
    await importCorpus(page, 'provider_station.txt', /entities/)
    count = (await page.getByTestId('entity-count').textContent()) ?? ''
    await page.keyboard.press('Control+s')
    await page.getByTestId('save-title').fill('Provider')
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('save-dialog')).toBeHidden()

    // New variant, from the entry's hover buttons: the name starts as the base's title.
    await openPanel(page, 'library')
    const base = page.getByTestId('library-entry')
    await base.hover()
    await base.getByTestId('library-new-variant').click()
    await expect(page.getByTestId('new-variant-name')).toHaveValue('Provider')
    await page.getByTestId('new-variant-name').fill('Iron provider')
    await page.getByTestId('new-variant-submit').click()
    await expect(page.getByTestId('new-variant-dialog')).toBeHidden()

    // It opens at once, listed under its base, resolved and read-only.
    await expect(page.getByTestId('library-variant')).toHaveText(/Iron provider/)
    await expect(page.getByTestId('variant-bar')).toContainText('This is a variant of Provider')
    await expect(page.getByTestId('entity-count')).toHaveText(count)
    const box = (await page.getByTestId('blueprint-canvas').boundingBox())!
    await page.mouse.move(box.x + 2, box.y + box.height / 3)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 2, box.y + box.height - 2, { steps: 4 })
    await page.mouse.up()
    await page.keyboard.press('Delete')
    await expect(page.getByTestId('toast')).toContainText('This is a variant')
    await expect(page.getByTestId('entity-count')).toHaveText(count)
    await expect(page.getByTestId('dirty')).toHaveCount(0)

    // Save as new is refused; Open base shows the base.
    await page.keyboard.press('Control+Shift+s')
    await expect(page.getByTestId('toast')).toContainText('Detach variant')
    await expect(page.getByTestId('save-dialog')).toBeHidden()
    await page.getByTestId('variant-open-base').click()
    await expect(page.getByTestId('variant-bar')).toBeHidden()
  })

  await withApp(userData, async (page) => {
    await openPanel(page, 'library')
    await expect(page.getByTestId('library-variant')).toHaveCount(0)
    // Enter on the toggle expands the variants (and does not open the base).
    await page.getByTestId('library-variants-toggle').focus()
    await page.keyboard.press('Enter')
    await page.getByTestId('library-variant').dblclick()
    await expect(page.getByTestId('variant-bar')).toContainText('Provider')
    await expect(page.getByTestId('entity-count')).toHaveText(count)

    // Search finds the variant through its base, with the base in its path.
    await page.getByTestId('library-search').fill('provider iron')
    await expect(page.getByTestId('library-variant')).toHaveText(/Iron provider.*Provider/)
    await page.getByTestId('library-search').fill('')

    // Detach saves the resolved blueprint as an entry of its own.
    const variant = page.getByTestId('library-variant')
    await variant.hover()
    await variant.getByTestId('library-detach-variant').click()
    await expect(page.getByTestId('library-entry')).toHaveCount(2)

    // Deleting the base deletes its variant; the open variant becomes an ordinary document.
    await page
      .getByTestId('library-entry')
      .filter({ has: page.getByTestId('library-variants-toggle') })
      .focus()
    await page.keyboard.press('Delete')
    await expect(page.getByTestId('library-confirm')).toContainText(
      'Delete “Provider” and its variant from the library?'
    )
    await page.getByTestId('library-confirm-delete').click()
    await expect(page.getByTestId('library-variant')).toHaveCount(0)
    await expect(page.getByTestId('library-entry')).toHaveCount(1)
    await expect(page.getByTestId('variant-bar')).toBeHidden()
  })
})
