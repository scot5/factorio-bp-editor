import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { decode, encode, type JsonObject } from '../../src/core/codec'
import { corpus, importCorpus } from './fake-agent'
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

test('sets a parameter, then follows the base when it is replaced from a string', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  await withApp(userData, async (page) => {
    await importCorpus(page, 'provider_station.txt', /entities/)
    await page.keyboard.press('Control+s')
    await page.getByTestId('save-title').fill('Provider')
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('save-dialog')).toBeHidden()

    // New variant from the base's Parameters section (inspector, nothing selected).
    await openPanel(page, 'inspector')
    const section = page.getByTestId('parameters-section')
    await expect(section.getByTestId('parameter-row')).toHaveCount(7)
    await section.getByTestId('parameters-new-variant').click()
    await page.getByTestId('new-variant-name').fill('Iron provider')
    await page.getByTestId('new-variant-submit').click()
    await expect(page.getByTestId('variant-bar')).toBeVisible()

    // Train Limit (3 in the base) is set to 2; entity forms are read-only.
    await expect(page.getByTestId('inspector-read-only')).toBeVisible()
    const limit = page.getByTestId('parameter-value-2')
    await expect(limit).toHaveAttribute('placeholder', '3')
    await limit.fill('2')
    await limit.press('Enter')
    const row = page.locator('[data-testid="parameter-row"][data-index="2"]')
    await expect(row).toHaveAttribute('data-set', 'true')
    await expect(page.getByTestId('dirty')).toHaveCount(1)
    await limit.blur()
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('dirty')).toHaveCount(0)

    // The base is replaced from a string without Train Limit (Ctrl+Shift+V).
    await page.getByTestId('variant-open-base').click()
    await expect(page.getByTestId('replace-button')).toBeVisible()
    const next = decode(corpus('provider_station.txt'))
    const blueprint = (next as { blueprint: JsonObject }).blueprint
    ;(blueprint['parameters'] as unknown[]).splice(2, 1)
    blueprint['label'] = 'Provider v2'
    await page.locator('body').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('Control+Shift+v')
    await expect(page.getByTestId('replace-text')).toBeFocused()
    await page.getByTestId('replace-text').fill(encode(next))
    await page.getByTestId('replace-submit').click()
    await expect(page.getByTestId('replace-dialog')).toBeHidden()
    await expect(page.getByTestId('node-label')).toHaveText('Provider v2')

    // Saving says which variant value it orphans.
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('orphan-save-list')).toHaveText('Iron provider › Train Limit')
    await page.getByTestId('orphan-save-anyway').click()
    await expect(page.getByTestId('dirty')).toHaveCount(0)

    // The open variant follows the saved base, and lists the value as an orphan.
    await page
      .getByRole('navigation', { name: 'Open documents' })
      .getByText('Iron provider')
      .click()
    await expect(page.getByTestId('variant-meta')).toContainText('Provider v2')
    await expect(page.getByTestId('variant-orphan')).toContainText('Train Limit (was 3, set to 2)')
    await page.getByTestId('orphan-remove').click()
    await expect(page.getByTestId('variant-orphan')).toHaveCount(0)
  })
})
