import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchApp } from './launch'
import { decode, encode, type BlueprintEnvelope, type JsonObject } from '../../src/core/codec'

/** M5 step 8a: book editing in the tree, item icons and grid snapping (docs/spec/05-editing.md). */

const V = 562954250027018

const bp = (label: string): JsonObject => ({
  icons: [{ signal: { name: 'iron-chest' }, index: 1 }],
  entities: [{ entity_number: 1, name: 'iron-chest', position: { x: 0.5, y: 0.5 } }],
  item: 'blueprint',
  label,
  version: V
})

const book: BlueprintEnvelope = {
  blueprint_book: {
    blueprints: [
      { blueprint: bp('Alpha'), index: 0 },
      { blueprint: bp('Bravo'), index: 2 },
      {
        blueprint_book: {
          blueprints: [{ blueprint: bp('Charlie'), index: 0 }],
          item: 'blueprint-book',
          label: 'Inner',
          active_index: 0,
          version: V
        },
        index: 3
      }
    ],
    item: 'blueprint-book',
    label: 'Outer',
    active_index: 0,
    version: V
  }
}

let app: ElectronApplication
let page: Page

test.beforeAll(async () => {
  app = await launchApp()
  page = await app.firstWindow()
  await page.waitForSelector('[data-testid="blueprint-canvas"] canvas')
})

test.afterAll(async () => {
  await app?.close()
})

const row = (path: string): Locator =>
  page.locator(`[data-testid="book-tree"] [data-path="${path}"]`)

async function exported(): Promise<JsonObject> {
  await page.getByTestId('export-button').click()
  const envelope = decode(await page.getByTestId('export-text').inputValue())
  await page.keyboard.press('Escape')
  return envelope['blueprint_book'] as JsonObject
}

function slots(b: JsonObject): string[] {
  return (b['blueprints'] as JsonObject[]).map((s) => {
    const kind = Object.keys(s).find((k) => k !== 'index')!
    return `${String(s['index'])}:${String((s[kind] as JsonObject)['label'] ?? kind)}`
  })
}

test('adds, moves, duplicates, drags and deletes book items, and undoes it all', async () => {
  const text = encode(book)
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(text)
  await page.getByTestId('import-submit').click()
  await expect(row('0')).toContainText('Alpha')
  await expect(row('0').getByTestId('active-slot')).toHaveCount(1)

  // Move Alpha down into the empty slot 1, then again: it swaps with Bravo. The view follows it.
  await row('0').click()
  await page.getByTestId('book-down').click()
  await expect(row('1')).toContainText('Alpha')
  await page.getByTestId('book-down').click()
  await expect(row('2')).toContainText('Alpha')
  await expect(row('1')).toContainText('Bravo')
  await expect(page.getByTestId('node-label')).toHaveText('Alpha')
  // active_index followed Alpha.
  await expect(row('2').getByTestId('active-slot')).toHaveCount(1)

  // The add menu closes on Escape. A new blueprint goes into the next free slot after the shown item.
  await page.getByTestId('book-add').click()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('book-add-blueprint')).toHaveCount(0)
  await page.getByTestId('book-add').click()
  await page.getByTestId('book-add-blueprint').click()
  await expect(row('4')).toContainText('Untitled blueprint')
  await expect(page.getByTestId('entity-count')).toHaveText('0 entities')
  await page.getByTestId('book-delete').click()
  await expect(row('4')).toHaveCount(0)

  // Duplicate Alpha, then drag the copy into the inner book.
  await row('2').click()
  await page.getByTestId('book-duplicate').click()
  await expect(row('4')).toContainText('Alpha')
  await row('4').dragTo(row('3'))
  await expect(row('4')).toHaveCount(0)
  await expect(row('3/1')).toContainText('Alpha')

  // Make Bravo the active slot.
  await row('1').click()
  await page.getByTestId('book-make-active').click()
  await expect(row('1').getByTestId('active-slot')).toHaveCount(1)
  await expect(page.getByTestId('book-make-active')).toBeDisabled()

  // Paste a string from the clipboard into the book.
  await app.evaluate(
    ({ clipboard }, s) => clipboard.writeText(s),
    encode({ blueprint: bp('Delta') })
  )
  await page.getByTestId('book-add').click()
  await page.getByTestId('book-add-paste').click()
  await expect(row('2')).toContainText('Alpha')
  await expect(page.getByTestId('node-label')).toHaveText('Delta')

  const out = await exported()
  expect(slots(out)).toEqual(['1:Bravo', '2:Alpha', '3:Inner', '4:Delta'])
  expect(out['active_index']).toBe(1)
  const inner = (out['blueprints'] as JsonObject[])[2]!['blueprint_book'] as JsonObject
  expect(slots(inner)).toEqual(['0:Charlie', '1:Alpha'])

  // Undo everything: the export is the imported string again.
  await undoAllAndCheck(text)
})

test('edits icons and grid snapping of the shown item', async () => {
  await row('0').click()
  await expect(page.getByTestId('node-label')).toHaveText('Alpha')
  await page.getByTestId('item-icon-1-remove').click()
  await expect(page.getByTestId('item-icon-1-remove')).toHaveCount(0)

  await page.getByTestId('snap-x').fill('4')
  await page.getByTestId('snap-x').press('Enter')
  await expect(page.getByTestId('snap-y')).toHaveValue('4')
  await page.getByTestId('snap-absolute').check()
  await page.getByTestId('snap-offset-x').fill('1')
  await page.getByTestId('snap-offset-x').press('Enter')

  const alpha = ((await exported())['blueprints'] as JsonObject[])[0]!['blueprint'] as JsonObject
  expect(Object.keys(alpha)).toEqual([
    'snap-to-grid',
    'absolute-snapping',
    'position-relative-to-grid',
    'entities',
    'item',
    'label',
    'version'
  ])
  expect(alpha['snap-to-grid']).toEqual({ x: 4, y: 4 })
  expect(alpha['position-relative-to-grid']).toEqual({ x: 1, y: 0 })

  // Clearing the grid size removes all snapping keys.
  await page.getByTestId('snap-x').fill('')
  await page.getByTestId('snap-x').press('Enter')
  await expect(page.getByTestId('snap-absolute')).toHaveCount(0)
})

/** M5 step 8b: planner forms. Without game data the pickers are read-only; modes, quality comparators and removal work. */
async function importAndExport(
  envelope: BlueprintEnvelope,
  edit: () => Promise<void>
): Promise<{ text: string; out: BlueprintEnvelope }> {
  const text = encode(envelope)
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(text)
  await page.getByTestId('import-submit').click()
  await edit()
  await page.getByTestId('export-button').click()
  const out = decode(await page.getByTestId('export-text').inputValue())
  await page.keyboard.press('Escape')
  return { text, out }
}

async function undoAllAndCheck(text: string): Promise<void> {
  await page.locator('body').click({ position: { x: 5, y: 600 } })
  while (await page.getByTestId('undo-button').isEnabled()) await page.keyboard.press('Control+z')
  await page.getByTestId('export-button').click()
  await expect(page.getByTestId('export-text')).toHaveValue(encode(decode(text)))
  await page.keyboard.press('Escape')
}

test('edits deconstruction planner filters and modes', async () => {
  const planner: BlueprintEnvelope = {
    deconstruction_planner: {
      settings: {
        entity_filters: [
          { name: 'inserter', quality: 'normal', comparator: '=', index: 0 },
          { name: 'stone-wall', index: 3 }
        ],
        tile_selection_mode: 2,
        tile_filters: [{ name: 'landfill', index: 0 }]
      },
      item: 'deconstruction-planner',
      label: 'Decon',
      version: V
    }
  }
  const { text, out } = await importAndExport(planner, async () => {
    await expect(page.getByTestId('planner-entity-0-name')).toContainText('inserter')
    await page.getByTestId('planner-entity-mode').selectOption('blacklist')
    await page.getByTestId('planner-trees-rocks').check()
    await page.getByTestId('planner-entity-0-comparator').selectOption('≥')
    await page.getByTestId('planner-entity-3-comparator').selectOption('=')
    await expect(page.getByTestId('planner-entity-3-quality')).toHaveText('normal')
    await page.getByTestId('planner-entity-0-remove').click()
    await page.getByTestId('planner-tile-selection').selectOption('0')
    await page.getByTestId('planner-tile-mode').selectOption('blacklist')
    await page.getByTestId('planner-tile-0-remove').click()
    await expect(page.getByTestId('planner-tile-0')).toHaveCount(0)
  })
  const settings = (out['deconstruction_planner'] as JsonObject)['settings'] as JsonObject
  expect(settings).toEqual({
    entity_filters: [{ name: 'stone-wall', quality: 'normal', comparator: '=', index: 3 }],
    entity_filter_mode: 1,
    trees_and_rocks_only: true,
    tile_filter_mode: 1
  })
  expect(Object.keys(settings)).toEqual([
    'entity_filters',
    'entity_filter_mode',
    'trees_and_rocks_only',
    'tile_filter_mode'
  ])
  await undoAllAndCheck(text)
})

test('edits upgrade planner mappings', async () => {
  const planner: BlueprintEnvelope = {
    upgrade_planner: {
      settings: {
        mappers: [
          {
            from: { type: 'entity', name: 'inserter', quality: 'normal', comparator: '=' },
            to: { type: 'entity', name: 'fast-inserter' },
            index: 0
          },
          {
            from: { type: 'item', name: 'speed-module' },
            to: { type: 'item', name: 'speed-module-2', module_limit: 2 },
            index: 4
          }
        ]
      },
      item: 'upgrade-planner',
      version: V
    }
  }
  const { text, out } = await importAndExport(planner, async () => {
    await expect(page.getByTestId('planner-map-0-from')).toContainText('inserter')
    await expect(page.getByTestId('planner-map-0-to')).toContainText('fast-inserter')
    await page.getByTestId('planner-map-0-from-comparator').selectOption('any')
    await page.getByTestId('planner-map-4-limit').fill('3')
    await page.getByTestId('planner-map-4-limit').press('Enter')
    await page.getByTestId('planner-map-4-from-comparator').selectOption('≠')
    await expect(page.getByTestId('planner-map-4-from-quality')).toHaveText('normal')
  })
  expect(((out['upgrade_planner'] as JsonObject)['settings'] as JsonObject)['mappers']).toEqual([
    {
      from: { type: 'entity', name: 'inserter' },
      to: { type: 'entity', name: 'fast-inserter' },
      index: 0
    },
    {
      from: { type: 'item', name: 'speed-module', quality: 'normal', comparator: '≠' },
      to: { type: 'item', name: 'speed-module-2', module_limit: 3 },
      index: 4
    }
  ])
  await page.getByTestId('planner-map-4-remove').click()
  await expect(page.getByTestId('planner-map-4')).toHaveCount(0)
  await undoAllAndCheck(text)
})
