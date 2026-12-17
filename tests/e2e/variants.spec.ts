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
    // Turning is refused (Delete excludes instead: 10 § Excluded entities).
    await page.keyboard.press('r')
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

    // Train Limit (3 in the base) is set to 2; the base's label and grid are read-only.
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

/** How many `constant` keys anywhere in a blueprint's entities equal `value` (Train Limit is used in three). */
function constants(blueprint: JsonObject, value: number): number {
  let count = 0
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(visit)
    else if (node !== null && typeof node === 'object')
      for (const [key, child] of Object.entries(node)) {
        if (key === 'constant' && child === value) count++
        else visit(child)
      }
  }
  visit(blueprint['entities'])
  return count
}

test('exports a variant, and the base with its variants as one book', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  await withApp(userData, async (page) => {
    await importCorpus(page, 'provider_station.txt', /entities/)
    await page.keyboard.press('Control+s')
    await page.getByTestId('save-title').fill('Provider')
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('save-dialog')).toBeHidden()

    // A variant with Train Limit 2, saved.
    await openPanel(page, 'inspector')
    await expect(page.getByTestId('parameters-export-variants')).toHaveCount(0)
    await page.getByTestId('parameters-new-variant').click()
    await page.getByTestId('new-variant-name').fill('Iron provider')
    await page.getByTestId('new-variant-submit').click()
    await expect(page.getByTestId('variant-bar')).toBeVisible()
    const limit = page.getByTestId('parameter-value-2')
    await limit.fill('2')
    await limit.press('Enter')
    await limit.blur()
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('dirty')).toHaveCount(0)

    // Export in the variant: the resolved blueprint, its warnings first.
    await page.getByTestId('export-button').click()
    const dialog = page.getByTestId('export-dialog')
    await expect(dialog.getByTestId('export-warnings')).toContainText('Train Limit is now 2')
    const variant = decode(await dialog.getByTestId('export-text').inputValue())
    const resolved = (variant as { blueprint: JsonObject }).blueprint
    expect(constants(resolved, 3)).toBe(0)
    // The base already has a 2 elsewhere: the shared-value warning above.
    const original = (decode(corpus('provider_station.txt')) as { blueprint: JsonObject }).blueprint
    expect(constants(resolved, 2)).toBe(constants(original, 2) + 3)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()

    // Export with variants from the library: the base in slot 0, the variant after it.
    await openPanel(page, 'library')
    const base = page.getByTestId('library-entry')
    await base.hover()
    await base.getByTestId('library-export-variants').click()
    const bookDialog = page.getByTestId('variant-book-dialog')
    await expect(bookDialog.getByTestId('export-warnings')).toContainText(
      'Iron provider: Train Limit is now 2'
    )
    const book = decode(await bookDialog.getByTestId('export-text').inputValue()) as {
      blueprint_book: JsonObject
    }
    expect(book.blueprint_book['label']).toBe('Provider')
    const slots = book.blueprint_book['blueprints'] as JsonObject[]
    expect(slots.map((s) => s['index'])).toEqual([0, 1])
    expect(constants(slots[0]!['blueprint'] as JsonObject, 3)).toBe(3)
    expect(constants(slots[1]!['blueprint'] as JsonObject, 3)).toBe(0)
    await page.keyboard.press('Escape')
    await expect(bookDialog).toBeHidden()

    // The same from the base document's Parameters section.
    await page.getByTestId('variant-open-base').click()
    await openPanel(page, 'inspector')
    await page.getByTestId('parameters-export-variants').click()
    await expect(bookDialog.getByTestId('export-text')).toHaveValue(/^0/)
  })
})

test('renames a parameter, sets a dependent one and a value from the settings', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  await withApp(userData, async (page) => {
    await importCorpus(page, 'provider_station.txt', /entities/)
    await page.keyboard.press('Control+s')
    await page.getByTestId('save-title').fill('Provider')
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('save-dialog')).toBeHidden()
    await openPanel(page, 'inspector')
    await page.getByTestId('parameters-new-variant').click()
    await page.getByTestId('new-variant-submit').click()
    await expect(page.getByTestId('variant-bar')).toBeVisible()

    // Rename Train Limit (10 § Renaming); the base's name stays under it.
    await page.getByTestId('parameter-name-2').click()
    await page.getByTestId('parameter-name-2-input').fill('Wagons')
    await page.getByTestId('parameter-name-2-input').press('Enter')
    await expect(page.getByTestId('parameter-name-2')).toHaveText('Wagons')
    const limitRow = page.locator('[data-testid="parameter-row"][data-index="2"]')
    await expect(limitRow).toContainText('renamed from Train Limit')

    // Priority Step is dependent (8*p0_s): it can be set, and keeps its formula.
    const step = page.getByTestId('parameter-value-1')
    await expect(step).toHaveAttribute('placeholder', '8')
    await step.fill('800')
    await step.press('Enter')
    await expect(page.locator('[data-testid="parameter-row"][data-index="1"]')).toHaveAttribute(
      'data-set',
      'true'
    )
    await expect(page.getByTestId('parameter-formula-1')).toContainText('set, computed in game')

    // Values in the settings that are no parameter are under Other values, collapsed.
    const section = page.getByTestId('parameters-section')
    await expect(section.getByTestId('parameter-row')).toHaveCount(7)
    await page.getByTestId('variant-other-values').click()
    await expect(page.getByTestId('variant-other-values')).toHaveAttribute('aria-expanded', 'true')
    expect(await section.getByTestId('parameter-row').count()).toBeGreaterThan(7)

    // Saved and reopened, the name and the value are kept.
    await step.blur()
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('dirty')).toHaveCount(0)
  })
  await withApp(userData, async (page) => {
    await openPanel(page, 'library')
    await page.getByTestId('library-variants-toggle').click()
    await page.getByTestId('library-variant').dblclick()
    await openPanel(page, 'inspector')
    await expect(page.getByTestId('parameter-name-2')).toHaveText('Wagons')
    await expect(page.getByTestId('parameter-value-1')).toHaveValue('800')
  })
})

test('renames a formula variable and changes a formula, and formulas follow the rename', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  await withApp(userData, async (page) => {
    await importCorpus(page, 'updated_provider_station.txt', /entities/)
    await page.keyboard.press('Control+s')
    await page.getByTestId('save-title').fill('Provider')
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('save-dialog')).toBeHidden()
    await openPanel(page, 'inspector')
    await page.getByTestId('parameters-new-variant').click()
    await page.getByTestId('new-variant-submit').click()
    await expect(page.getByTestId('variant-bar')).toBeVisible()

    // Stack (index 2) has the variable stack; Wagon (index 3) is stack*40.
    await expect(page.getByTestId('parameter-variable-2')).toHaveText('stack')
    await expect(page.getByTestId('parameter-formula-3')).toContainText('stack*40')
    await page.getByTestId('parameter-variable-2').click()
    await page.getByTestId('parameter-variable-2-input').fill('iron_stack')
    await page.getByTestId('parameter-variable-2-input').press('Enter')
    await expect(page.getByTestId('parameter-variable-2')).toHaveText('iron_stack')
    await expect(page.getByTestId('parameter-formula-3')).toContainText('iron_stack*40')
    await expect(page.locator('[data-testid="parameter-row"][data-index="2"]')).toContainText(
      'was stack'
    )

    // A game variable is refused.
    await page.getByTestId('parameter-variable-3').click()
    await page.getByTestId('parameter-variable-3-input').fill('p0_s')
    await page.getByTestId('parameter-variable-3-input').press('Enter')
    await expect(page.getByTestId('parameter-variable-3')).toHaveText('wagon')

    // Wagon gets a formula of its own (10 § Formulas), typed with the name shown.
    const setFormula = async (text: string): Promise<void> => {
      await page.getByTestId('parameter-formula-text-3').click()
      await page.getByTestId('parameter-formula-text-3-input').fill(text)
      await page.getByTestId('parameter-formula-text-3-input').press('Enter')
    }
    await setFormula('iron_stack*50')
    await expect(page.getByTestId('parameter-formula-3')).toContainText('was stack*40')
    // × goes back to the base's, and so does typing it.
    await page.getByTestId('parameter-formula-inherit-3').click()
    await expect(page.getByTestId('parameter-formula-text-3')).toHaveText('iron_stack*40')
    await expect(page.getByTestId('parameter-formula-inherit-3')).toHaveCount(0)
    await setFormula('iron_stack*80')
    // It follows a later rename of the variable it reads.
    await page.getByTestId('parameter-variable-2').click()
    await page.getByTestId('parameter-variable-2-input').fill('ore_stack')
    await page.getByTestId('parameter-variable-2-input').press('Enter')
    await expect(page.getByTestId('parameter-formula-text-3')).toHaveText('ore_stack*80')

    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('dirty')).toHaveCount(0)
  })
  await withApp(userData, async (page) => {
    await openPanel(page, 'library')
    await page.getByTestId('library-variants-toggle').click()
    await page.getByTestId('library-variant').dblclick()
    await openPanel(page, 'inspector')
    await expect(page.getByTestId('parameter-variable-2')).toHaveText('ore_stack')
    await expect(page.getByTestId('parameter-formula-text-3')).toHaveText('ore_stack*80')
  })
})

test('makes a parameter an ingredient or a product of another one, kept in the export', async () => {
  await withApp(mkdtempSync(join(tmpdir(), 'fbe-e2e-')), async (page) => {
    await importCorpus(page, 'quality_assembler.txt', /entities/)
    await page.keyboard.press('Control+s')
    await page.getByTestId('save-title').fill('Assembler')
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('save-dialog')).toBeHidden()
    await openPanel(page, 'inspector')
    await page.getByTestId('parameters-new-variant').click()
    await page.getByTestId('new-variant-submit').click()
    await expect(page.getByTestId('variant-bar')).toBeVisible()

    // The ingredients have no name; the recipe (index 0) has nothing above it to depend on.
    await page.getByTestId('variant-other-values').click()
    await expect(page.getByTestId('parameter-relation-0')).toHaveCount(0)
    const kind = page.getByTestId('parameter-relation-1')
    await expect(kind).toHaveValue('ingredient-of')
    await expect(page.getByTestId('parameter-relation-1-of')).toHaveValue('parameter-0')
    await kind.selectOption('item-product-of')
    await page.getByTestId('parameter-relation-2').selectOption('Independent')
    await page.getByTestId('parameter-relation-3-of').selectOption('parameter-1')
    await expect(page.locator('[data-testid="parameter-row"][data-index="1"]')).toContainText(
      'was ingredient of parameter-0'
    )
    // × follows the base again, and so does choosing the base's.
    await page.getByTestId('parameter-relation-inherit-3').click()
    await expect(page.getByTestId('parameter-relation-3-of')).toHaveValue('parameter-0')
    await page.getByTestId('parameter-relation-4').selectOption('product-of')
    await page.getByTestId('parameter-relation-4').selectOption('ingredient-of')
    await expect(page.getByTestId('parameter-relation-inherit-4')).toHaveCount(0)

    await page.getByTestId('export-button').click()
    const text = await page.getByTestId('export-text').inputValue()
    const { parameters } = (decode(text) as { blueprint: JsonObject }).blueprint
    expect((parameters as JsonObject[]).slice(1, 4)).toEqual([
      expect.objectContaining({ id: 'parameter-1', 'item-product-of': 'parameter-0' }),
      expect.not.objectContaining({ 'ingredient-of': 'parameter-0' }),
      expect.objectContaining({ id: 'parameter-3', 'ingredient-of': 'parameter-0' })
    ])
  })
})

test('edits the parameters of an ordinary blueprint, and exports them', async () => {
  await withApp(mkdtempSync(join(tmpdir(), 'fbe-e2e-')), async (page) => {
    await importCorpus(page, 'updated_provider_station.txt', /entities/)
    await openPanel(page, 'inspector')
    const before = (decode(corpus('updated_provider_station.txt')) as { blueprint: JsonObject })
      .blueprint
    const list = before['parameters'] as JsonObject[]
    const rows = page.getByTestId('parameters-section').getByTestId('parameter-row')
    await expect(rows).toHaveCount(list.length)
    const type = async (testId: string, text: string): Promise<void> => {
      await page.getByTestId(testId).click()
      await page.getByTestId(`${testId}-input`).fill(text)
      await page.getByTestId(`${testId}-input`).press('Enter')
    }

    // Stack (2) is read by Wagon (3): a renamed variable takes its formula along.
    await type('parameter-name-2', 'Stack size')
    await type('parameter-variable-2', 'size')
    await expect(page.getByTestId('parameter-formula-text-3')).toHaveText('size*40')
    await type('parameter-formula-text-3', 'size*80')
    const limit = list.findIndex((p) => p['name'] === 'Max Trains' || p['name'] === 'Train Limit')
    await page.getByTestId(`parameter-value-${limit}`).fill('7')
    await page.getByTestId(`parameter-value-${limit}`).press('Enter')
    await page.getByTestId(`parameter-asked-${limit}`).click()

    // An amount that was no parameter becomes one, depends on nothing, and moves up.
    const add = page.getByTestId('parameter-add')
    const amount = await add.locator('optgroup[label="Amounts"] option').first().textContent()
    await add.selectOption({ label: amount! })
    await expect(rows).toHaveCount(list.length + 1)
    await page.getByTestId(`parameter-up-${list.length}`).click()
    await expect(page.getByTestId(`parameter-value-${list.length - 1}`)).toHaveValue(amount!)
    // Moved below Wagon, Stack would be read too early: a warning, gone with an undo.
    await page.getByTestId('parameter-down-2').click()
    await expect(page.getByTestId('parameter-warnings')).toContainText('Move Stack size up')
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(page.getByTestId('parameter-warnings')).toHaveCount(0)

    await page.getByTestId('export-button').click()
    const text = await page.getByTestId('export-text').inputValue()
    const after = (decode(text) as { blueprint: JsonObject }).blueprint[
      'parameters'
    ] as JsonObject[]
    expect(after[2]).toMatchObject({ name: 'Stack size', variable: 'size' })
    expect(after[3]).toMatchObject({ formula: 'size*80', dependent: true })
    // It was last in the list, so the new amount now stands above it.
    expect(list[limit]).not.toHaveProperty('not-parametrised')
    expect(after.slice(limit)).toEqual([
      { type: 'number', number: amount },
      { ...list[limit], number: '7', 'not-parametrised': true }
    ])
  })
})

test('gives a station a name of its own, which the base does not change', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  const station = (name: string, priority: number): string =>
    encode({
      blueprint: {
        item: 'blueprint',
        label: 'Station',
        entities: [
          {
            entity_number: 1,
            name: 'train-stop',
            position: { x: 1, y: 1 },
            station: name,
            priority
          }
        ],
        version: 562954250027018
      }
    })

  await withApp(userData, async (page) => {
    await page.getByTestId('import-button').click()
    await page.getByTestId('import-text').fill(station('Pickup', 60))
    await page.getByTestId('import-submit').click()
    await page.keyboard.press('Control+s')
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('save-dialog')).toBeHidden()
    await openPanel(page, 'inspector')
    await page.getByTestId('parameters-new-variant').click()
    await page.getByTestId('new-variant-name').fill('Iron station')
    await page.getByTestId('new-variant-submit').click()
    await expect(page.getByTestId('variant-bar')).toBeVisible()

    // The entity's own form sets it.
    const canvas = page.getByTestId('blueprint-canvas')
    const box = (await canvas.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(page.getByTestId('variant-entity-settings')).toContainText('follow the base')
    const rename = async (name: string): Promise<void> => {
      await page.getByTestId('form-station').click()
      await page.getByTestId('form-station-input').fill(name)
      await page.getByTestId('form-station-input').press('Enter')
    }
    await rename('Iron pickup')
    await expect(page.getByTestId('variant-entity-setting')).toHaveText(/station \(Iron pickup\)/)
    // × follows the base again.
    await page.getByTestId('variant-entity-inherit').click()
    await expect(page.getByTestId('form-station')).toHaveText('Pickup')
    await rename('Iron pickup')
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('dirty')).toHaveCount(0)

    // The base changes the name and the priority: only the priority reaches the variant.
    await page.getByTestId('variant-open-base').click()
    await page.getByTestId('replace-button').click()
    await page.getByTestId('replace-text').fill(station('Loading', 70))
    await page.getByTestId('replace-submit').click()
    await expect(page.getByTestId('replace-dialog')).toBeHidden()
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('dirty')).toHaveCount(0)
  })

  await withApp(userData, async (page) => {
    await openPanel(page, 'library')
    await page.getByTestId('library-variants-toggle').click()
    await page.getByTestId('library-variant').dblclick()
    await openPanel(page, 'inspector')
    // The list with nothing selected leads to the entity.
    await expect(page.getByTestId('variant-entity-row')).toContainText('station: Iron pickup')
    await page.getByTestId('variant-entity-select').click()
    await expect(page.getByTestId('form-station')).toHaveText('Iron pickup')
    await expect(page.getByTestId('form-station-priority')).toHaveValue('70')
  })
})

test('excludes an entity with Delete, picks it faded, includes it again, and exports without it', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  const chest = (n: number, x: number): JsonObject => ({
    entity_number: n,
    name: 'steel-chest',
    position: { x: x + 0.5, y: 0.5 }
  })
  const row = encode({
    blueprint: {
      item: 'blueprint',
      label: 'Row',
      entities: [chest(1, -4), chest(2, 0), chest(3, 4)],
      wires: [
        [1, 1, 2, 1],
        [2, 1, 3, 1]
      ],
      version: 562954250027018
    }
  })

  await withApp(userData, async (page) => {
    await page.getByTestId('import-button').click()
    await page.getByTestId('import-text').fill(row)
    await page.getByTestId('import-submit').click()
    await page.keyboard.press('Control+s')
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('save-dialog')).toBeHidden()
    await openPanel(page, 'inspector')
    await page.getByTestId('parameters-new-variant').click()
    await page.getByTestId('new-variant-name').fill('Short row')
    await page.getByTestId('new-variant-submit').click()
    await expect(page.getByTestId('variant-bar')).toBeVisible()

    // The middle chest, selected and deleted, is excluded and drawn faded.
    const canvas = page.getByTestId('blueprint-canvas')
    const pixi = canvas.locator('canvas')
    const box = (await canvas.boundingBox())!
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await page.mouse.click(middle.x, middle.y)
    await expect(page.getByTestId('variant-exclude')).toBeVisible()
    await page.keyboard.press('Delete')
    await expect(pixi).toHaveAttribute('data-excluded', '1')
    await expect(page.getByTestId('variant-excluded-select')).toHaveText('steel-chest at 0.5, 0.5')

    // A click on it picks it; Include again brings it back, and undo excludes it again.
    await page.mouse.click(middle.x, middle.y)
    await expect(pixi).toHaveAttribute('data-excluded-picked', '1')
    await page.getByTestId('variant-include-picked').click()
    await expect(pixi).toHaveAttribute('data-excluded', '0')
    await page.keyboard.press('Control+z')
    await expect(pixi).toHaveAttribute('data-excluded', '1')
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('dirty')).toHaveCount(0)

    // The export has the two other chests, numbered again, with no wire.
    await page.getByTestId('export-button').click()
    const dialog = page.getByTestId('export-dialog')
    const exported = decode(await dialog.getByTestId('export-text').inputValue()) as {
      blueprint: JsonObject
    }
    expect(exported.blueprint['entities']).toEqual([chest(1, -4), chest(2, 4)])
    expect(exported.blueprint['wires']).toBeUndefined()
  })
})
