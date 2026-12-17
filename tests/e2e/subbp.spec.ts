import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { decode, encode } from '../../src/core/codec'
import { importCorpus } from './fake-agent'
import { launchApp, openPanel } from './launch'

/**
 * Sub-blueprints from the library (docs/spec/11-sub-blueprints.md § Library,
 * § Canvas and UI): drag two variants into a blueprint, save it, and find the
 * links and outlines again after a relaunch.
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

const GRID = encode({
  blueprint: {
    item: 'blueprint',
    label: 'Grid',
    entities: [
      { entity_number: 1, name: 'small-electric-pole', position: { x: 0.5, y: 0.5 } },
      { entity_number: 2, name: 'small-electric-pole', position: { x: 80.5, y: 40.5 } }
    ],
    version: 562954250027018
  }
})

const count = async (page: Page): Promise<number> =>
  Number.parseInt((await page.getByTestId('entity-count').textContent()) ?? '', 10)

async function save(page: Page, title: string): Promise<void> {
  await page.keyboard.press('Control+s')
  await page.getByTestId('save-title').fill(title)
  await page.getByTestId('save-submit').click()
  await expect(page.getByTestId('save-dialog')).toBeHidden()
}

async function newVariant(page: Page, name: string): Promise<void> {
  const base = page.getByTestId('library-entry').filter({ hasText: 'Provider' })
  await base.hover()
  await base.getByTestId('library-new-variant').click()
  await page.getByTestId('new-variant-name').fill(name)
  await page.getByTestId('new-variant-submit').click()
  await expect(page.getByTestId('new-variant-dialog')).toBeHidden()
}

test('places variants as sub-blueprints, saves the links, and finds them after a relaunch', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  let station = 0
  let placed = 0

  await withApp(userData, async (page) => {
    await importCorpus(page, 'provider_station.txt', /entities/)
    station = await count(page)
    await save(page, 'Provider')
    await openPanel(page, 'library')
    await newVariant(page, 'Iron provider')
    await newVariant(page, 'Copper provider')

    await page.getByTestId('import-button').click()
    await page.getByTestId('import-text').fill(GRID)
    await page.getByTestId('import-submit').click()
    await expect(page.getByTestId('entity-count')).toHaveText('2 entities')
    await save(page, 'Grid')

    // Drag each variant onto the canvas: one instance where it is dropped,
    // and the source stays in hand until Escape.
    const canvas = page.getByTestId('blueprint-canvas')
    const box = (await canvas.boundingBox())!
    const variants = page.getByTestId('library-variant')
    await expect(variants).toHaveCount(2)
    await variants
      .filter({ hasText: 'Iron provider' })
      .dragTo(canvas, { targetPosition: { x: box.width * 0.25, y: box.height / 2 } })
    await expect(page.getByTestId('tool-status')).toContainText('Placing Iron provider')
    await page.keyboard.press('Escape')
    await variants
      .filter({ hasText: 'Copper provider' })
      .dragTo(canvas, { targetPosition: { x: box.width * 0.75, y: box.height / 2 } })
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('entity-count')).toHaveText(`${2 + 2 * station} entities`)
    const canvasEl = page.locator('[data-testid="blueprint-canvas"] canvas')
    await expect(canvasEl).toHaveAttribute('data-instances', '2 stale 0 missing 0')
    placed = await count(page)

    // A placement that would put Grid inside itself is refused.
    const grid = page.getByTestId('library-entry').filter({ hasText: 'Grid' })
    await grid.hover()
    await grid.getByTestId('library-place').click()
    await expect(page.getByText('Grid cannot go inside itself.')).toBeVisible()

    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('dirty')).toHaveCount(0)
    await expect(grid.getByTestId('library-uses')).toHaveText('uses 2')

    // Used by… lists Grid on the base.
    const base = page.getByTestId('library-entry').filter({ hasText: 'Provider' })
    await base.hover()
    await base.getByTestId('library-used-by').click()
    await expect(page.getByTestId('library-user')).toHaveText(['Grid'])
  })

  await withApp(userData, async (page) => {
    await openPanel(page, 'library')
    await page.getByTestId('library-entry').filter({ hasText: 'Grid' }).dblclick()
    await expect(page.getByTestId('entity-count')).toHaveText(`${placed} entities`)
    const canvasEl = page.locator('[data-testid="blueprint-canvas"] canvas')
    await expect(canvasEl).toHaveAttribute('data-instances', '2 stale 0 missing 0')
    await expect(canvasEl).not.toHaveAttribute('data-outlines', '0')
    await page.getByTestId('subbp-outlines-toggle').click()
    await expect(canvasEl).toHaveAttribute('data-outlines', '0')
    await page.getByTestId('subbp-outlines-toggle').click()

    // A box over everything selects whole instances: Delete removes them with their links.
    const box = (await page.getByTestId('blueprint-canvas').boundingBox())!
    await page.mouse.move(box.x + 2, box.y + 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 2, box.y + box.height - 2, { steps: 4 })
    await page.mouse.up()
    await page.keyboard.press('Delete')
    await expect(page.getByTestId('entity-count')).toHaveText('0 entities')
    await expect(canvasEl).toHaveAttribute('data-instances', '0 stale 0 missing 0')
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('entity-count')).toHaveText(`${placed} entities`)
    await expect(canvasEl).toHaveAttribute('data-instances', '2 stale 0 missing 0')

    // Deleting the base warns that Grid uses it.
    await page.getByTestId('library-entry').filter({ hasText: 'Provider' }).focus()
    await page.keyboard.press('Delete')
    await expect(page.getByTestId('library-confirm')).toContainText(
      'Used by 1 blueprint. Their copies stay, without a link.'
    )
    await page.getByTestId('library-confirm-delete').click()
    await expect(canvasEl).toHaveAttribute('data-instances', '2 stale 0 missing 2')
  })
})

test('selects an instance from Contents, swaps its variant, detaches it, and undoes both', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  await withApp(userData, async (page) => {
    await importCorpus(page, 'provider_station.txt', /entities/)
    await save(page, 'Provider')
    await openPanel(page, 'library')
    await newVariant(page, 'Iron provider')
    await newVariant(page, 'Copper provider')

    await page.getByTestId('import-button').click()
    await page.getByTestId('import-text').fill(GRID)
    await page.getByTestId('import-submit').click()
    await expect(page.getByTestId('entity-count')).toHaveText('2 entities')
    await save(page, 'Grid')
    const canvas = page.getByTestId('blueprint-canvas')
    const box = (await canvas.boundingBox())!
    await page
      .getByTestId('library-variant')
      .filter({ hasText: 'Iron provider' })
      .dragTo(canvas, { targetPosition: { x: box.width / 2, y: box.height / 2 } })
    await page.keyboard.press('Escape')
    const canvasEl = page.locator('[data-testid="blueprint-canvas"] canvas')
    await expect(canvasEl).toHaveAttribute('data-instances', '1 stale 0 missing 0')
    const placed = await count(page)

    // Contents › Sub-blueprints selects the whole instance; the inspector shows it.
    await openPanel(page, 'blueprint')
    await openPanel(page, 'inspector')
    await expect(page.getByTestId('subbp-contents-source')).toContainText('Iron provider')
    await page.getByTestId('subbp-contents-row').click()
    const inspector = page.getByTestId('subbp-inspector')
    await expect(inspector.getByTestId('subbp-source')).toHaveText('Iron provider')
    await expect(canvasEl).toHaveAttribute('data-selected', String(placed - 2))

    // The variant picker swaps it, as one undo step.
    await inspector.getByTestId('subbp-variant-picker').selectOption({ label: 'Copper provider' })
    await expect(page.getByTestId('subbp-contents-source')).toContainText('Copper provider')
    await expect(page.getByTestId('entity-count')).toHaveText(`${placed} entities`)
    // Shortcuts are ignored while the picker has focus.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('subbp-contents-source')).toContainText('Iron provider')

    // Detach keeps the entities without the link; undo brings the link back.
    await page.getByTestId('subbp-contents-row').click()
    await inspector.getByTestId('subbp-detach').click()
    await expect(canvasEl).toHaveAttribute('data-instances', '0 stale 0 missing 0')
    await expect(page.getByTestId('subbp-contents')).toHaveCount(0)
    await expect(page.getByTestId('entity-count')).toHaveText(`${placed} entities`)
    await page.keyboard.press('Control+z')
    await expect(canvasEl).toHaveAttribute('data-instances', '1 stale 0 missing 0')

    // Select outside takes the grid's own poles only, and New blueprint opens them.
    await page.getByTestId('subbp-select-outside').click()
    await expect(page.getByTestId('toast')).toContainText(
      'Selected 2 entities outside sub-blueprints.'
    )
    await expect(canvasEl).toHaveAttribute('data-selected', '2')
    await page.getByTestId('tool-extract').click()
    await expect(page.getByTestId('entity-count')).toHaveText('2 entities')
  })
})

const PARAMETRISED = encode({
  blueprint: {
    item: 'blueprint',
    label: 'Loader',
    entities: [
      { entity_number: 1, name: 'iron-chest', position: { x: 0.5, y: 0.5 }, bar: 7 },
      {
        entity_number: 2,
        name: 'constant-combinator',
        position: { x: 1.5, y: 0.5 },
        control_behavior: {
          sections: { sections: [{ index: 1, filters: [{ index: 1, name: 'coal', count: 1011 }] }] }
        }
      }
    ],
    parameters: [
      { type: 'number', number: '7', name: 'Slots', variable: 'slots' },
      { type: 'number', number: '1011', name: 'Amount', formula: 'slots*50', dependent: true }
    ],
    version: 562954250027018
  }
})

test('gives one sub-blueprint a value and a formula of its own, kept over a relaunch', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  await withApp(userData, async (page) => {
    await importString(page, PARAMETRISED, 2)
    await save(page, 'Loader')
    await openPanel(page, 'library')
    await importString(page, poles('Grid'), 2)
    await save(page, 'Grid')
    await dropEntry(page, 'Loader')
    await openPanel(page, 'blueprint')
    await openPanel(page, 'inspector')
    await page.getByTestId('subbp-contents-row').click()

    const own = page.getByTestId('subbp-parameters')
    await page.getByTestId('subbp-parameters-toggle').click()
    await expect(own.getByTestId('parameter-value-0')).toHaveAttribute('placeholder', '7')
    await own.getByTestId('parameter-value-0').fill('4')
    await own.getByTestId('parameter-value-0').press('Enter')
    await expect(own).toHaveAttribute('data-changed', 'true')
    await expect(own.getByTestId('parameter-own-0')).toHaveText('in the parent: Slots 2, slots_2')
    await own.getByTestId('parameter-formula-text-1').click()
    await own.getByTestId('parameter-formula-text-1-input').fill('slots*80')
    await own.getByTestId('parameter-formula-text-1-input').press('Enter')
    await expect(own.getByTestId('parameter-formula-1')).toContainText('was slots*50')
    await expect(page.getByTestId('subbp-contents-row')).toContainText('own parameters')

    // Nothing selected: the parent's list has the entries of its own.
    await page.getByTestId('blueprint-canvas').click({ position: { x: 5, y: 5 } })
    await expect(page.getByTestId('parameter-row')).toHaveText([
      /Slots 2.*4/,
      /Amount 2.*slots_2\*80/
    ])
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('dirty')).toHaveCount(0)
  })

  await withApp(userData, async (page) => {
    await openPanel(page, 'library')
    await page.getByTestId('library-entry').filter({ hasText: 'Grid' }).dblclick()
    await openPanel(page, 'blueprint')
    await openPanel(page, 'inspector')
    await page.getByTestId('subbp-contents-row').click()
    const own = page.getByTestId('subbp-parameters')
    await expect(own.getByTestId('parameter-value-0')).toHaveValue('4')
    await page.getByTestId('subbp-parameters-reset').click()
    await expect(own).toHaveAttribute('data-changed', 'false')
    await expect(own.getByTestId('parameter-formula-1')).toContainText('slots*50')
  })
})

test('asks for the parameters on Shift+click, with the cursor on the first', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  await withApp(userData, async (page) => {
    await importString(page, PARAMETRISED, 2)
    await save(page, 'Loader')
    await openPanel(page, 'library')
    await importString(page, poles('Grid'), 2)
    await save(page, 'Grid')

    const loader = page.getByTestId('library-entry').filter({ hasText: 'Loader' })
    await loader.hover()
    await loader.getByTestId('library-place').click()
    await expect(page.getByTestId('tool-status')).toContainText('Placing Loader')
    const canvas = page.getByTestId('blueprint-canvas')
    const box = (await canvas.boundingBox())!
    await canvas.click({ position: { x: box.width / 2, y: box.height / 2 }, modifiers: ['Shift'] })

    const dialog = page.getByTestId('place-parameters-dialog')
    await expect(dialog).toBeVisible()
    await expect(page.getByTestId('entity-count')).toHaveText('2 entities')
    await expect(dialog.getByTestId('parameter-value-0')).toBeFocused()
    await page.keyboard.type('4')
    await dialog.getByTestId('place-parameters-submit').click()
    await expect(dialog).toBeHidden()
    await expect(canvas).toBeFocused()
    await expect(page.getByTestId('entity-count')).toHaveText('4 entities')
    // Still in hand: Escape drops it.
    await expect(page.getByTestId('tool-status')).toContainText('Placing Loader')
    await page.keyboard.press('Escape')

    await openPanel(page, 'blueprint')
    await expect(page.getByTestId('subbp-contents-row')).toContainText('own parameters')
    await openPanel(page, 'inspector')
    await page.getByTestId('subbp-contents-row').click()
    // Open already: the instance has parameters of its own.
    const own = page.getByTestId('subbp-parameters')
    await expect(own.getByTestId('parameter-value-0')).toHaveValue('4')
    // Placed and filled in as one step.
    await page.getByTestId('blueprint-canvas').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('entity-count')).toHaveText('2 entities')
  })
})

const unloader = (chests: number): string =>
  encode({
    blueprint: {
      item: 'blueprint',
      label: 'Unloader',
      entities: Array.from({ length: chests }, (_, i) => ({
        entity_number: i + 1,
        name: 'iron-chest',
        position: { x: i + 0.5, y: 0.5 }
      })),
      version: 562954250027018
    }
  })

async function importString(page: Page, text: string, entities: number): Promise<void> {
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(text)
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText(`${entities} entities`)
}

/** Replace from string on the shown library blueprint. */
async function replaceWith(page: Page, text: string, entities: number): Promise<void> {
  await page.getByTestId('replace-button').click()
  await page.getByTestId('replace-text').fill(text)
  await page.getByTestId('replace-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText(`${entities} entities`)
}

/** Drops a library entry onto the middle of the canvas as one instance. */
async function dropEntry(page: Page, title: string): Promise<void> {
  const canvas = page.getByTestId('blueprint-canvas')
  const box = (await canvas.boundingBox())!
  await page
    .getByTestId('library-entry')
    .filter({ hasText: title })
    .dragTo(canvas, { targetPosition: { x: box.width / 2, y: box.height / 2 } })
  await page.keyboard.press('Escape')
}

/** Two poles at opposite corners; `far` sets the second, so a dropped Station lands clear of them. */
const poles = (label: string, far = { x: 80.5, y: 40.5 }): string =>
  encode({
    blueprint: {
      item: 'blueprint',
      label,
      entities: [
        { entity_number: 1, name: 'small-electric-pole', position: { x: 0.5, y: 0.5 } },
        { entity_number: 2, name: 'small-electric-pole', position: far }
      ],
      version: 562954250027018
    }
  })

test('saving a source updates and saves the chain that uses it, with undo steps', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  await withApp(userData, async (page) => {
    // Unloader (2 chests) → Station (2 poles + Unloader) → Train grid (2 poles + Station).
    await importString(page, unloader(2), 2)
    await save(page, 'Unloader')
    await openPanel(page, 'library')
    await importString(page, poles('Station'), 2)
    await save(page, 'Station')
    await dropEntry(page, 'Unloader')
    await expect(page.getByTestId('entity-count')).toHaveText('4 entities')
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('dirty')).toHaveCount(0)
    await importString(page, poles('Train grid', { x: 100.5, y: 60.5 }), 2)
    await save(page, 'Train grid')
    await dropEntry(page, 'Station')
    await expect(page.getByTestId('entity-count')).toHaveText('6 entities')
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('dirty')).toHaveCount(0)
    // Station stays open (clean); Train grid is updated without a tab.
    await page.getByRole('button', { name: 'Close Train grid' }).click()

    await page.getByTestId('library-entry').filter({ hasText: 'Unloader' }).dblclick()
    await replaceWith(page, unloader(3), 3)
    await page.keyboard.press('Control+s')
    const dialog = page.getByTestId('propagate-dialog')
    await expect(dialog).toContainText('Update blueprints that use Unloader')
    const rows = dialog.getByTestId('propagate-row')
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0)).toContainText('Station')
    await expect(rows.nth(1)).toContainText('Train grid')
    await expect(rows.getByTestId('propagate-state')).toHaveText([
      '1 sub-blueprint to update',
      '1 sub-blueprint to update'
    ])
    await rows.nth(1).getByTestId('propagate-show-changes').click()
    await expect(rows.nth(1).getByTestId('propagate-changes')).toHaveText('Entities: 1 added.')

    await dialog.getByTestId('propagate-submit').click()
    await expect(rows.getByTestId('propagate-state')).toHaveText([
      'Updated 1 sub-blueprint and saved',
      'Updated 1 sub-blueprint and saved'
    ])
    await dialog.getByTestId('propagate-close').click()
    await expect(dialog).toBeHidden()

    // The grid has the third chest, no out-of-date bar, and the update as its undo step.
    await page.getByTestId('library-entry').filter({ hasText: 'Train grid' }).dblclick()
    await expect(page.getByTestId('entity-count')).toHaveText('7 entities')
    const canvasEl = page.locator('[data-testid="blueprint-canvas"] canvas')
    await expect(canvasEl).toHaveAttribute('data-instances', '1 stale 0 missing 0')
    await expect(page.getByTestId('subbp-stale-bar')).toHaveCount(0)
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('entity-count')).toHaveText('6 entities')

    // Station, open in its tab, was updated and saved there.
    await page.getByTestId('library-entry').filter({ hasText: 'Station' }).dblclick()
    await expect(page.getByTestId('entity-count')).toHaveText('5 entities')
    await expect(page.getByTestId('dirty')).toHaveCount(1) // only the grid's undo
  })
})

test('finds out-of-date instances on open, shows the changes, and updates them with undo', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  await withApp(userData, async (page) => {
    await importString(page, unloader(2), 2)
    await save(page, 'Unloader')
    await importString(page, GRID, 2)
    await save(page, 'Grid')
    await openPanel(page, 'library')
    const canvas = page.getByTestId('blueprint-canvas')
    const box = (await canvas.boundingBox())!
    const source = page.getByTestId('library-entry').filter({ hasText: 'Unloader' })
    await source.dragTo(canvas, { targetPosition: { x: box.width * 0.25, y: box.height / 2 } })
    await page.keyboard.press('Escape')
    await source.dragTo(canvas, { targetPosition: { x: box.width * 0.75, y: box.height / 2 } })
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('entity-count')).toHaveText('6 entities')
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('dirty')).toHaveCount(0)
    await expect(page.getByTestId('subbp-stale-bar')).toHaveCount(0)

    // The source gets a third chest and is saved; Skip leaves Grid out of date.
    await source.dblclick()
    await expect(page.getByTestId('entity-count')).toHaveText('2 entities')
    await replaceWith(page, unloader(3), 3)
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('dirty')).toHaveCount(0)
    await page.getByTestId('propagate-skip').click()
    await expect(page.getByTestId('propagate-dialog')).toBeHidden()
  })

  await withApp(userData, async (page) => {
    await openPanel(page, 'library')
    await page.getByTestId('library-entry').filter({ hasText: 'Grid' }).dblclick()
    await expect(page.getByTestId('entity-count')).toHaveText('6 entities')
    const canvasEl = page.locator('[data-testid="blueprint-canvas"] canvas')
    await expect(canvasEl).toHaveAttribute('data-instances', '2 stale 2 missing 0')
    const bar = page.getByTestId('subbp-stale-bar')
    await expect(bar).toContainText('2 sub-blueprints are out of date.')
    await openPanel(page, 'blueprint')
    await expect(page.getByTestId('subbp-contents-source')).toContainText('2 of 2 out of date')

    // Show changes previews the update; the document is unchanged until Update all.
    await bar.getByTestId('subbp-show-changes').click()
    await expect(bar).toContainText('green added')
    // Another tab ends the preview: coming back shows the document again.
    await openPanel(page, 'library')
    await page.getByTestId('library-entry').filter({ hasText: 'Unloader' }).dblclick()
    await expect(page.getByTestId('entity-count')).toHaveText('3 entities')
    await page.getByTestId('library-entry').filter({ hasText: 'Grid' }).dblclick()
    await expect(bar).toContainText('are out of date.')
    await bar.getByTestId('subbp-show-changes').click()
    await expect(bar).toContainText('green added')
    await bar.getByTestId('subbp-changes-close').click()
    await expect(bar).toContainText('are out of date.')
    await expect(page.getByTestId('dirty')).toHaveCount(0)

    await bar.getByTestId('subbp-update-all').click()
    await expect(page.getByTestId('entity-count')).toHaveText('8 entities')
    await expect(canvasEl).toHaveAttribute('data-instances', '2 stale 0 missing 0')
    await expect(bar).toHaveCount(0)
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('entity-count')).toHaveText('6 entities')
    await expect(canvasEl).toHaveAttribute('data-instances', '2 stale 2 missing 0')
  })
})

test('Replace from string asks what to do with a sub-blueprint changed in the game', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  await withApp(userData, async (page) => {
    await importString(page, unloader(2), 2)
    await save(page, 'Unloader')
    await importString(page, GRID, 2)
    await save(page, 'Grid')
    await openPanel(page, 'library')
    await dropEntry(page, 'Unloader')
    await expect(page.getByTestId('entity-count')).toHaveText('4 entities')
    const canvasEl = page.locator('[data-testid="blueprint-canvas"] canvas')
    await expect(canvasEl).toHaveAttribute('data-instances', '1 stale 0 missing 0')

    // The string as the game exports it, with one chest of the Unloader removed.
    await page.getByTestId('export-button').click()
    const grid = decode(await page.getByTestId('export-text').inputValue())
    await page.keyboard.press('Escape')
    const blueprint = grid['blueprint'] as { entities: { name: string; position: object }[] }
    const chest = blueprint.entities.findIndex((e) => e.name === 'iron-chest')
    const [removed] = blueprint.entities.splice(chest, 1)

    // Re-add in full puts the chest back, keeping the link.
    await page.getByTestId('replace-button').click()
    await page.getByTestId('replace-text').fill(encode(grid))
    await page.getByTestId('replace-submit').click()
    const row = page.getByTestId('replace-row')
    await expect(row).toContainText('Unloader: 1 part removed')
    await expect(page.getByTestId('replace-apply')).toBeDisabled()
    await row.getByTestId('replace-restore').check()
    await page.getByTestId('replace-apply').click()
    await expect(page.getByTestId('replace-dialog')).toBeHidden()
    await expect(page.getByTestId('entity-count')).toHaveText('4 entities')
    await expect(canvasEl).toHaveAttribute('data-instances', '1 stale 0 missing 0')

    // An inserter where the chest was blocks Re-add; Unmark keeps the entities.
    blueprint.entities.push({ ...removed!, name: 'inserter' })
    await page.getByTestId('replace-button').click()
    await page.getByTestId('replace-text').fill(encode(grid))
    await page.getByTestId('replace-submit').click()
    await expect(row.getByTestId('replace-blocked')).toContainText(
      /^inserter at .+ stands where Unloader builds iron-chest\.$/
    )
    await expect(row.getByTestId('replace-restore')).toBeDisabled()
    await row.getByTestId('replace-unmark').check()
    await page.getByTestId('replace-apply').click()
    await expect(page.getByTestId('replace-dialog')).toBeHidden()
    await expect(page.getByTestId('entity-count')).toHaveText('4 entities')
    await expect(canvasEl).toHaveAttribute('data-instances', '0 stale 0 missing 0')
    await page.keyboard.press('Control+z')
    await expect(canvasEl).toHaveAttribute('data-instances', '1 stale 0 missing 0')
  })
})
