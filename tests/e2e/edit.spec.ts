import { readFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { launchApp, openPanel } from './launch'
import { decode, encode, rootPayload, type JsonObject } from '../../src/core/codec'

/** M5 PR 1: commands, undo/redo and the dirty marker (docs/spec/05-editing.md). */

const corpus = (name: string): string => readFileSync(join(__dirname, '..', 'corpus', name), 'utf8')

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

/** Imports a string through the dialog and waits until its entities are shown. */
async function importString(text: string, entities: number): Promise<void> {
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(text)
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText(`${entities} entities`)
}

/**
 * Screen point of tile column `x` on the middle row of a fitted 11 × 1 tile
 * blueprint (camera.ts fitBox, 48 px margin).
 */
async function rowScreen(): Promise<(x: number) => [number, number]> {
  const view = (await page.getByTestId('blueprint-canvas').boundingBox())!
  const scale = Math.min((view.width - 96) / 11, (view.height - 96) / 1, 64)
  return (x) => [view.x + view.width / 2 + (x - 5.5) * scale, view.y + view.height / 2]
}

test('edits the label and description, undoes, redoes and exports the edit', async () => {
  const text = corpus('roboport.txt')
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(text)
  await page.getByTestId('import-submit').click()

  const tabs = page.getByRole('navigation', { name: 'Open documents' })
  await expect(tabs).toContainText('Roboports')
  await expect(page.getByTestId('undo-button')).toBeDisabled()
  await expect(page.getByTestId('dirty')).toHaveCount(0)

  // Escape cancels an edit.
  await page.getByTestId('node-label').click()
  await page.getByTestId('node-label-input').fill('Ignored')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('node-label')).toHaveText('Roboports')
  await expect(page.getByTestId('undo-button')).toBeDisabled()

  // Enter commits; the tab title follows the root label.
  await page.getByTestId('node-label').click()
  await page.getByTestId('node-label-input').fill('Hub')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('node-label')).toHaveText('Hub')
  await expect(tabs).toContainText('Hub')
  await expect(page.getByTestId('dirty')).toHaveCount(1)
  await expect(page.getByTestId('undo-button')).toHaveAttribute('title', /Undo set label/)

  // Ctrl+Z outside a text field undoes; back to the imported state, so not dirty.
  await page.locator('body').click({ position: { x: 5, y: 200 } })
  await page.keyboard.press('Control+z')
  await expect(page.getByTestId('node-label')).toHaveText('Roboports')
  await expect(page.getByTestId('dirty')).toHaveCount(0)
  await page.getByTestId('redo-button').click()
  await expect(page.getByTestId('node-label')).toHaveText('Hub')

  // Multiline description: Ctrl+Enter commits.
  await page.getByTestId('node-description').click()
  await page.getByTestId('node-description-input').fill('Line one\nLine two')
  await page.keyboard.press('Control+Enter')
  await expect(page.getByTestId('node-description')).toContainText('Line two')

  // Exporting the whole document saves it: the dirty marker goes away.
  await page.getByTestId('export-button').click()
  const exported = await page.getByTestId('export-text').inputValue()
  await page.getByTestId('export-copy').click()
  await page.keyboard.press('Escape')
  const payload = rootPayload(decode(exported))
  expect(payload['label']).toBe('Hub')
  expect(payload['description']).toBe('Line one\nLine two')
  await expect(page.getByTestId('dirty')).toHaveCount(0)

  // Undo both edits: the export is the original string again.
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  await expect(page.getByTestId('dirty')).toHaveCount(1)
  await expect(page.getByTestId('undo-button')).toBeDisabled()
  await page.getByTestId('export-button').click()
  await expect(page.getByTestId('export-text')).toHaveValue(encode(decode(text)))
  await page.keyboard.press('Escape')
})

/** M5 PR 2: select, move, rotate, mirror and delete (05 § Entity commands, § Tools). */
test('moves, rotates, mirrors and deletes the selection, and undoes it all', async () => {
  const text = encode({
    blueprint: {
      item: 'blueprint',
      label: 'Transform',
      entities: [
        { entity_number: 1, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } },
        { entity_number: 2, name: 'iron-chest', position: { x: 4.5, y: 1.5 } },
        { entity_number: 3, name: 'inserter', position: { x: 3.5, y: 1.5 }, direction: 4 }
      ],
      version: 562954250027018
    }
  })
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(text)
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText('3 entities')

  const exportEntities = async (): Promise<Record<string, unknown>[]> => {
    await page.getByTestId('export-button').click()
    const exported = await page.getByTestId('export-text').inputValue()
    await page.keyboard.press('Escape')
    return rootPayload(decode(exported))['entities'] as Record<string, unknown>[]
  }

  // Box-select everything.
  const canvas = page.getByTestId('blueprint-canvas')
  const box = (await canvas.boundingBox())!
  await expect(page.getByTestId('tool-rotate')).toBeDisabled()
  await page.mouse.move(box.x + 5, box.y + 5)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 5, box.y + box.height - 5, { steps: 5 })
  await page.mouse.up()
  await expect(page.getByTestId('selection-count')).toHaveText('3 selected')

  // Drag the selection by its middle (the assembler) to the right.
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.mouse.move(cx + 150, cy, { steps: 8 })
  await page.mouse.up()
  await expect(page.getByTestId('undo-button')).toHaveAttribute('title', /Undo move 3 entities/)
  await expect(page.getByTestId('selection-count')).toHaveText('3 selected')
  const moved = await exportEntities()
  const dx = (moved[0]!['position'] as { x: number }).x - 1.5
  expect(dx).toBeGreaterThan(0)
  expect(Number.isInteger(dx)).toBe(true)
  expect(moved.map((e) => e['position'])).toEqual([
    { x: 1.5 + dx, y: 1.5 },
    { x: 4.5 + dx, y: 1.5 },
    { x: 3.5 + dx, y: 1.5 }
  ])

  // R turns, F mirrors (the assembler has no mirror flag), G mirrors vertically.
  await canvas.press('r')
  let entities = await exportEntities()
  expect(entities[0]!['direction']).toBe(4)
  expect(entities[2]!['direction']).toBe(8)
  await canvas.press('Shift+r')
  await canvas.press('f')
  entities = await exportEntities()
  expect(entities[2]!['direction']).toBe(12)
  await page.getByTestId('tool-mirror-v').click()
  await expect(page.getByTestId('undo-button')).toHaveAttribute('title', /Undo mirror 3 entities/)

  // Delete clears the selection; undo brings the entities back.
  await canvas.press('Delete')
  await expect(page.getByTestId('entity-count')).toHaveText('0 entities')
  await expect(page.getByTestId('selection-count')).toBeHidden()
  for (let i = 0; i < 6; i++) await page.keyboard.press('Control+z')
  await expect(page.getByTestId('undo-button')).toBeDisabled()
  await expect(page.getByTestId('entity-count')).toHaveText('3 entities')
  await page.getByTestId('export-button').click()
  await expect(page.getByTestId('export-text')).toHaveValue(encode(decode(text)))
  await page.keyboard.press('Escape')
})

/** M5 PR 3: the palette, the place tool's ghost, drag placing and the pipette (05 § Place). */
test('places entities from the palette, drags a line, pipettes, and undoes it all', async () => {
  const text = encode({
    blueprint: {
      item: 'blueprint',
      label: 'Place',
      entities: [
        { entity_number: 1, name: 'iron-chest', position: { x: 0.5, y: 0.5 } },
        { entity_number: 2, name: 'iron-chest', position: { x: 20.5, y: 0.5 } }
      ],
      version: 562954250027018
    }
  })
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(text)
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText('2 entities')

  // The view fits the 21 × 1 tile blueprint (camera.ts fitBox, 48 px margin).
  const canvas = page.getByTestId('blueprint-canvas')
  const view = (await canvas.boundingBox())!
  const scale = Math.min((view.width - 96) / 21, (view.height - 96) / 1, 64)
  const screen = (x: number, y: number): [number, number] => [
    view.x + view.width / 2 + (x - 10.5) * scale,
    view.y + view.height / 2 + (y - 0.5) * scale
  ]
  const ghost = (): Promise<string | null> =>
    page.locator('[data-testid="blueprint-canvas"] canvas').getAttribute('data-ghost')

  // Search the palette (B focuses it) and pick the first result with Enter.
  await page.locator('body').click({ position: { x: 5, y: 200 } })
  await page.keyboard.press('b')
  await expect(page.getByTestId('palette-search')).toBeFocused()
  await page.keyboard.type('transport belt')
  await expect(page.getByTestId('palette-entry-transport-belt')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tool-status')).toContainText('transport-belt')

  // The ghost follows the cursor, snapped to the tile centre; R turns it.
  await page.mouse.move(...screen(5.3, 0.4))
  await expect.poll(ghost).toBe('transport-belt@5.5,0.5:0')
  await page.keyboard.press('r')
  await expect.poll(ghost).toBe('transport-belt@5.5,0.5:4')

  // A drag lays a line of belts in one undo step.
  await page.mouse.down()
  await page.mouse.move(...screen(9.5, 0.5), { steps: 12 })
  await page.mouse.up()
  await expect(page.getByTestId('entity-count')).toHaveText('7 entities')
  await expect(page.getByTestId('undo-button')).toHaveAttribute(
    'title',
    /Undo place transport-belt/
  )
  await page.keyboard.press('Control+z')
  await expect(page.getByTestId('entity-count')).toHaveText('2 entities')

  // Over a chest the ghost says it replaces it (amber); a click does.
  await page.mouse.move(...screen(0.5, 0.5))
  await expect.poll(ghost).toBe('transport-belt@0.5,0.5:4 replaces')
  await page.mouse.click(...screen(0.5, 0.5))
  await expect(page.getByTestId('undo-button')).toBeEnabled()
  await expect(page.getByTestId('entity-count')).toHaveText('2 entities')
  await page.keyboard.press('Control+z')

  // Escape drops the tool; Q picks the hovered chest, and Q over nothing drops it again.
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('tool-status')).toBeHidden()
  await expect.poll(ghost).toBe('')
  await page.mouse.move(...screen(20.5, 0.5))
  await expect(page.getByTestId('hover-tooltip')).toBeVisible()
  await page.keyboard.press('q')
  await expect(page.getByTestId('tool-status')).toContainText('iron-chest')
  await page.mouse.move(...screen(12.5, 0.5))
  await expect.poll(ghost).toBe('iron-chest@12.5,0.5:0')
  await page.keyboard.press('q')
  await expect(page.getByTestId('tool-status')).toBeHidden()

  await expect(page.getByTestId('undo-button')).toBeDisabled()
  await page.getByTestId('export-button').click()
  await expect(page.getByTestId('export-text')).toHaveValue(encode(decode(text)))
  await page.keyboard.press('Escape')
})

/** M5 PR 4: inspector forms per type and the Raw JSON editor (05 § Inspector editing). */
test('edits entity settings in the inspector and the raw JSON, and undoes it all', async () => {
  const text = encode({
    blueprint: {
      item: 'blueprint',
      label: 'Forms',
      entities: [
        { entity_number: 1, name: 'train-stop', position: { x: 1, y: 1 }, station: 'Old' }
      ],
      version: 562954250027018
    }
  })
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(text)
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText('1 entities')
  await openPanel(page, 'inspector')

  const canvas = page.getByTestId('blueprint-canvas')
  const box = (await canvas.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.getByTestId('entity-forms')).toBeVisible()

  // Station name (rich text, click to edit) and the train limit.
  await page.getByTestId('form-station').click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('Iron [item=iron-plate]')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('undo-button')).toHaveAttribute('title', /Undo set station name/)
  await page.getByTestId('form-train-limit').fill('2')
  await page.getByTestId('form-train-limit').press('Enter')
  await expect(page.getByTestId('raw-json')).toContainText('"manual_trains_limit": 2')
  await expect(page.getByTestId('raw-json')).toContainText('"station": "Iron [item=iron-plate]"')

  // Raw JSON: invalid input shows an error and changes nothing; valid input applies.
  await page.getByTestId('raw-json-edit').click()
  await page.getByTestId('raw-json-input').fill('{ "entity_number": 1, "name": "train-stop" }')
  await page.getByTestId('raw-json-apply').click()
  await expect(page.getByTestId('raw-json-error')).toContainText('position')
  await page
    .getByTestId('raw-json-input')
    .fill(
      '{ "entity_number": 1, "name": "train-stop", "position": { "x": 1, "y": 1 }, "station": "New", "custom": [1] }'
    )
  await page.getByTestId('raw-json-apply').click()
  await expect(page.getByTestId('raw-json')).toContainText('"custom": [')
  await expect(page.getByTestId('undo-button')).toHaveAttribute('title', /^Undo edit entity /)

  // Undo all three edits: back to the imported string.
  await canvas.click({ position: { x: 5, y: 5 } })
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z')
  await expect(page.getByTestId('undo-button')).toBeDisabled()
  await page.getByTestId('export-button').click()
  await expect(page.getByTestId('export-text')).toHaveValue(encode(decode(text)))
  await page.keyboard.press('Escape')
})

test('edits inserters, splitters and several chests at once', async () => {
  const canvas = page.getByTestId('blueprint-canvas')
  const open = async (label: string, entities: JsonObject[]): Promise<void> => {
    const text = encode({
      blueprint: { item: 'blueprint', label, entities, version: 562954250027018 }
    })
    await page.getByTestId('import-button').click()
    await page.getByTestId('import-text').fill(text)
    await page.getByTestId('import-submit').click()
    await expect(page.getByTestId('entity-count')).toHaveText(`${entities.length} entities`)
    await openPanel(page, 'inspector')
  }
  const selectAll = async (): Promise<void> => {
    const box = (await canvas.boundingBox())!
    await page.mouse.move(box.x + 2, box.y + 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 2, box.y + box.height - 2, { steps: 4 })
    await page.mouse.up()
  }
  const exportEntities = async (): Promise<Record<string, unknown>[]> => {
    await page.getByTestId('export-button').click()
    const exported = await page.getByTestId('export-text').inputValue()
    await page.keyboard.press('Escape')
    return rootPayload(decode(exported))['entities'] as Record<string, unknown>[]
  }

  // Two chests: one slot limit for both, in one undo step.
  await open('Chests', [
    { entity_number: 1, name: 'iron-chest', position: { x: 0.5, y: 0.5 } },
    { entity_number: 2, name: 'iron-chest', position: { x: 2.5, y: 0.5 }, bar: 9 }
  ])
  await selectAll()
  await expect(page.getByTestId('selection-count')).toHaveText('2 selected')
  await page.getByTestId('form-bar').fill('5')
  await page.getByTestId('form-bar').press('Enter')
  expect((await exportEntities()).map((e) => e['bar'])).toEqual([5, 5])
  await page.getByTestId('form-bar').fill('')
  await page.getByTestId('form-bar').press('Enter')
  expect((await exportEntities()).map((e) => 'bar' in e)).toEqual([false, false])

  // An inserter: stack size, use filters and blacklist mode.
  await open('Inserter', [
    { entity_number: 1, name: 'fast-inserter', position: { x: 0.5, y: 0.5 } }
  ])
  await selectAll()
  await page.getByTestId('form-stack-size').fill('3')
  await page.getByTestId('form-stack-size').press('Enter')
  await page.getByTestId('form-use-filters').check()
  await page.getByTestId('form-filter-mode').selectOption('blacklist')
  expect((await exportEntities())[0]).toMatchObject({
    override_stack_size: 3,
    use_filters: true,
    filter_mode: 'blacklist'
  })
  // Keys typed in a select do not reach the canvas shortcuts.
  await page.getByTestId('form-filter-mode').press('r')
  expect((await exportEntities())[0]).not.toHaveProperty('direction')

  // A splitter: priorities.
  await open('Splitter', [{ entity_number: 1, name: 'splitter', position: { x: 1, y: 0.5 } }])
  await selectAll()
  await page.getByTestId('form-input-priority').selectOption('left')
  await page.getByTestId('form-output-priority').selectOption('right')
  expect((await exportEntities())[0]).toMatchObject({
    input_priority: 'left',
    output_priority: 'right'
  })
  await page.getByTestId('form-input-priority').selectOption('')
  expect((await exportEntities())[0]).not.toHaveProperty('input_priority')
})

test('edits circuit conditions, combinators and constant sections, and undoes it all', async () => {
  const canvas = page.getByTestId('blueprint-canvas')
  const open = async (label: string, entity: JsonObject): Promise<string> => {
    const text = encode({
      blueprint: {
        item: 'blueprint',
        label,
        entities: [{ entity_number: 1, ...entity }],
        version: 562954250027018
      }
    })
    await page.getByTestId('import-button').click()
    await page.getByTestId('import-text').fill(text)
    await page.getByTestId('import-submit').click()
    await expect(page.getByTestId('entity-count')).toHaveText('1 entities')
    await openPanel(page, 'inspector')
    const box = (await canvas.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(page.getByTestId('circuit-forms')).toBeVisible()
    return text
  }
  const exported = async (): Promise<string> => {
    await page.getByTestId('export-button').click()
    const value = await page.getByTestId('export-text').inputValue()
    await page.keyboard.press('Escape')
    return value
  }
  const behaviour = async (): Promise<unknown> =>
    (rootPayload(decode(await exported()))['entities'] as JsonObject[])[0]!['control_behavior']
  const undoAll = async (text: string): Promise<void> => {
    await canvas.click({ position: { x: 5, y: 5 } })
    while (await page.getByTestId('undo-button').isEnabled()) await page.keyboard.press('Control+z')
    expect(await exported()).toBe(encode(decode(text)))
  }

  // An inserter: enable/disable with a condition, then a switch.
  let text = await open('Inserter', { name: 'inserter', position: { x: 0.5, y: 0.5 } })
  await expect(page.getByTestId('form-cond-circuit-condition')).toHaveCount(0)
  await page.getByTestId('form-cb-circuit-enabled').check()
  await page.getByTestId('form-cond-circuit-condition-comparator').selectOption('≥')
  await page.getByTestId('form-cond-circuit-condition-constant').fill('10')
  await page.getByTestId('form-cond-circuit-condition-constant').press('Enter')
  await expect(page.getByTestId('form-cb-circuit-hand-read-mode')).toHaveCount(0)
  await page.getByTestId('form-cb-circuit-read-hand-contents').check()
  await expect(page.getByTestId('form-cb-circuit-hand-read-mode')).toHaveValue('1')
  await page.getByTestId('form-cb-circuit-hand-read-mode').selectOption('0')
  expect(await behaviour()).toEqual({
    circuit_enabled: true,
    circuit_condition: { constant: 10, comparator: '≥' },
    circuit_read_hand_contents: true,
    circuit_hand_read_mode: 0
  })
  await undoAll(text)

  // A storage tank: a read mode of its own; the default removes the key.
  text = await open('Tank', { name: 'storage-tank', position: { x: 1.5, y: 1.5 }, direction: 0 })
  await expect(page.getByTestId('form-cb-circuit-mode-of-operation')).toHaveValue('1')
  await page.getByTestId('form-cb-circuit-mode-of-operation').selectOption('0')
  expect(await behaviour()).toEqual({ circuit_mode_of_operation: 0 })
  await page.getByTestId('form-cb-circuit-mode-of-operation').selectOption('1')
  expect(await behaviour()).toBeUndefined()
  await undoAll(text)

  // A decider: add a second condition joined with or, change its comparator, remove the first.
  text = await open('Decider', {
    name: 'decider-combinator',
    position: { x: 0.5, y: 1 },
    control_behavior: {
      decider_conditions: {
        conditions: [{ first_signal: { type: 'virtual', name: 'signal-A' }, constant: 1 }],
        outputs: [{ signal: { type: 'virtual', name: 'signal-B' } }],
        else_outputs: []
      }
    }
  })
  await page.getByTestId('form-decider-add-condition').click()
  await page.getByTestId('form-decider-cond-1-join').selectOption('or')
  await page.getByTestId('form-decider-cond-1-comparator').selectOption('≠')
  await page.getByTestId('form-decider-out-0-mode').selectOption('constant')
  await page.getByTestId('form-decider-cond-0-remove').click()
  expect(await behaviour()).toEqual({
    decider_conditions: {
      conditions: [{ constant: 0, comparator: '≠', compare_type: 'or' }],
      outputs: [{ signal: { type: 'virtual', name: 'signal-B' }, copy_count_from_input: false }],
      else_outputs: []
    }
  })
  await undoAll(text)

  // A constant combinator: switch it off, change a count, add and switch off a section.
  text = await open('Constant', {
    name: 'constant-combinator',
    position: { x: 0.5, y: 0.5 },
    control_behavior: {
      sections: {
        sections: [
          {
            index: 1,
            filters: [
              {
                index: 1,
                type: 'virtual',
                name: 'signal-A',
                quality: 'normal',
                comparator: '=',
                count: 20
              }
            ]
          }
        ]
      }
    }
  })
  await page.getByTestId('form-cc-on').uncheck()
  await page.getByTestId('form-cc-section-0-filter-0-count').fill('-3')
  await page.getByTestId('form-cc-section-0-filter-0-count').press('Enter')
  await page.getByTestId('form-cc-add-section').click()
  await page.getByTestId('form-cc-section-1-active').uncheck()
  expect(await behaviour()).toEqual({
    sections: {
      sections: [
        {
          index: 1,
          filters: [
            {
              index: 1,
              type: 'virtual',
              name: 'signal-A',
              quality: 'normal',
              comparator: '=',
              count: -3
            }
          ]
        },
        { index: 2, active: false }
      ]
    },
    is_on: false
  })
  await page.getByTestId('form-cc-section-0-filter-0-remove').click()
  await expect(page.getByTestId('form-cc-section-0-filter-0-count')).toHaveCount(0)
  await undoAll(text)
})

test('edits requests, display panels, selectors, wagon and infinity settings, and undoes it all', async () => {
  const canvas = page.getByTestId('blueprint-canvas')
  const open = async (label: string, entity: JsonObject): Promise<string> => {
    const text = encode({
      blueprint: {
        item: 'blueprint',
        label,
        entities: [{ entity_number: 1, ...entity }],
        version: 562954250027018
      }
    })
    await page.getByTestId('import-button').click()
    await page.getByTestId('import-text').fill(text)
    await page.getByTestId('import-submit').click()
    await expect(page.getByTestId('entity-count')).toHaveText('1 entities')
    await openPanel(page, 'inspector')
    const box = (await canvas.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(page.getByTestId('entity-forms')).toBeVisible()
    return text
  }
  const exported = async (): Promise<JsonObject> => {
    await page.getByTestId('export-button').click()
    const value = await page.getByTestId('export-text').inputValue()
    await page.keyboard.press('Escape')
    return (rootPayload(decode(value))['entities'] as JsonObject[])[0]!
  }
  const undoAll = async (text: string): Promise<void> => {
    await canvas.click({ position: { x: 5, y: 5 } })
    while (await page.getByTestId('undo-button').isEnabled()) await page.keyboard.press('Control+z')
    await page.getByTestId('export-button').click()
    await expect(page.getByTestId('export-text')).toHaveValue(encode(decode(text)))
    await page.keyboard.press('Escape')
  }
  const commit = async (testId: string, value: string): Promise<void> => {
    await page.getByTestId(testId).fill(value)
    await page.getByTestId(testId).press('Enter')
  }
  const editText = async (testId: string, value: string): Promise<void> => {
    await page.getByTestId(testId).click()
    await page.keyboard.press('Control+a')
    await page.keyboard.type(value)
    await page.keyboard.press('Enter')
  }

  // A space platform hub (as space_science_platform.txt): requests, a maximum, a group, trash.
  let text = await open('Hub', {
    name: 'space-platform-hub',
    position: { x: 0, y: 0 },
    request_filters: {
      sections: [
        {
          index: 1,
          filters: [
            {
              index: 1,
              name: 'space-platform-foundation',
              quality: 'normal',
              comparator: '=',
              count: 200,
              import_from: 'nauvis'
            }
          ]
        }
      ]
    }
  })
  await expect(page.getByTestId('form-req-request-from-buffers')).toHaveCount(0)
  await commit('form-req-section-0-filter-0-count', '50')
  await commit('form-req-section-0-filter-0-max', '400')
  await editText('form-req-section-0-group', 'Platform')
  await commit('form-req-section-0-multiplier', '2.5')
  await page.getByTestId('form-req-trash-not-requested').check()
  await page.getByTestId('form-req-add-section').click()
  expect((await exported())['request_filters']).toEqual({
    sections: [
      {
        index: 1,
        filters: [
          {
            index: 1,
            name: 'space-platform-foundation',
            quality: 'normal',
            comparator: '=',
            count: 50,
            max_count: 400,
            import_from: 'nauvis'
          }
        ],
        group: 'Platform',
        multiplier: 2.5
      },
      { index: 2 }
    ],
    trash_not_requested: true
  })
  await page.getByTestId('form-req-section-0-remove').click()
  await page.getByTestId('form-req-section-0-remove').click()
  expect((await exported())['request_filters']).toEqual({ trash_not_requested: true })
  await undoAll(text)

  // A display panel: its own text and switches, then a message with a condition.
  text = await open('Panel', { name: 'display-panel', position: { x: 0.5, y: 0.5 } })
  await editText('form-panel-text', 'Iron')
  await page.getByTestId('form-show-in-chart').check()
  await page.getByTestId('form-panel-add-message').click()
  await editText('form-panel-msg-0-text', 'Low')
  await page.getByTestId('form-panel-msg-0-cond-comparator').selectOption('≤')
  await commit('form-panel-msg-0-cond-constant', '5')
  const panel = await exported()
  expect(panel['text']).toBe('Iron')
  expect(panel['show_in_chart']).toBe(true)
  expect(panel['control_behavior']).toEqual({
    parameters: [{ condition: { constant: 5, comparator: '≤' }, text: 'Low' }]
  })
  await page.getByTestId('form-panel-msg-0-remove').click()
  expect((await exported())['control_behavior']).toBeUndefined()
  await undoAll(text)

  // A selector combinator: min select with a constant index, then random with an interval.
  text = await open('Selector', { name: 'selector-combinator', position: { x: 0.5, y: 1 } })
  await page.getByTestId('form-selector-select-max').selectOption('off')
  await commit('form-selector-index-constant', '2')
  expect((await exported())['control_behavior']).toEqual({ select_max: false, index_constant: 2 })
  await page.getByTestId('form-selector-operation').selectOption('random')
  await commit('form-selector-random-update-interval', '60')
  expect((await exported())['control_behavior']).toEqual({
    select_max: false,
    index_constant: 2,
    operation: 'random',
    random_update_interval: 60
  })
  await undoAll(text)

  // A cargo wagon: a slot limit, then removing its only filter and the limit writes null.
  text = await open('Wagon', {
    name: 'cargo-wagon',
    position: { x: 0, y: 0 },
    orientation: 0.25,
    inventory: { filters: [{ index: 3, name: 'coal', quality: 'normal', comparator: '=' }] }
  })
  await commit('form-wagon-bar', '10')
  expect((await exported())['inventory']).toEqual({
    filters: [{ index: 3, name: 'coal', quality: 'normal', comparator: '=' }],
    bar: 10
  })
  await page.getByTestId('form-wagon-filter-3-remove').click()
  await commit('form-wagon-bar', '')
  expect((await exported())['inventory']).toBeNull()
  await undoAll(text)

  // An infinity chest: remove unfiltered items, a mode and a count.
  text = await open('Infinity', {
    name: 'infinity-chest',
    position: { x: 0.5, y: 0.5 },
    infinity_settings: {
      filters: [{ name: 'iron-plate', count: 100, mode: 'at-least', index: 1 }]
    }
  })
  await page.getByTestId('form-infinity-remove-unfiltered').check()
  await page.getByTestId('form-infinity-filter-0-mode').selectOption('exactly')
  await commit('form-infinity-filter-0-count', '7')
  expect((await exported())['infinity_settings']).toEqual({
    remove_unfiltered_items: true,
    filters: [{ name: 'iron-plate', count: 7, mode: 'exactly', index: 1 }]
  })
  await undoAll(text)

  // An infinity pipe: fill, temperature and mode of its fluid.
  text = await open('Pipe', {
    name: 'infinity-pipe',
    position: { x: 0.5, y: 0.5 },
    infinity_settings: { name: 'water', percentage: 1, mode: 'at-least' }
  })
  await commit('form-infinity-pipe-percentage', '50')
  await commit('form-infinity-pipe-temperature', '165')
  await page.getByTestId('form-infinity-pipe-mode').selectOption('remove')
  expect((await exported())['infinity_settings']).toEqual({
    name: 'water',
    percentage: 0.5,
    temperature: 165,
    mode: 'remove'
  })
  await undoAll(text)
})

/** M5 step 5: the wire tool (05 § Tools, § Wire commands), without game data. */
test('connects, disconnects and removes wires with the wire tool, and undoes it all', async () => {
  const text = encode({
    blueprint: {
      item: 'blueprint',
      label: 'Wires',
      entities: [
        { entity_number: 1, name: 'small-electric-pole', position: { x: 0.5, y: 0.5 } },
        { entity_number: 2, name: 'small-electric-pole', position: { x: 5.5, y: 0.5 } },
        { entity_number: 3, name: 'iron-chest', position: { x: 10.5, y: 0.5 } }
      ],
      version: 562954250027018
    }
  })
  await importString(text, 3)

  const canvas = page.getByTestId('blueprint-canvas')
  const screen = await rowScreen()
  const draft = (): Promise<string | null> =>
    page.locator('[data-testid="blueprint-canvas"] canvas').getAttribute('data-wire-draft')
  const status = page.getByTestId('tool-status')
  const undoTitle = page.getByTestId('undo-button')

  // W takes a red wire; the first click picks the end, the second connects (and keeps the wire in hand).
  await canvas.click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('w')
  await expect(status).toContainText('Red wire')
  await expect(page.getByTestId('tool-wire-red')).toHaveAttribute('aria-pressed', 'true')
  await page.mouse.move(...screen(0.5))
  await expect.poll(draft).toBe('red ->1/1')
  await page.mouse.click(...screen(0.5))
  await expect(status).toContainText('Red wire from #1')
  await page.mouse.move(...screen(10.5))
  await expect.poll(draft).toBe('red 1/1>3/1')
  await page.mouse.click(...screen(10.5))
  await expect(undoTitle).toHaveAttribute('title', /Undo connect red wire/)
  await expect(status).toContainText('from #3')

  // W twice more: copper. A chest takes no copper wire; two poles connect, and clicking again disconnects.
  await page.keyboard.press('w')
  await page.keyboard.press('w')
  await expect(status).toContainText('Copper wire ·')
  await page.mouse.click(...screen(10.5))
  await expect(page.getByTestId('toast')).toContainText('iron-chest takes no copper wire')
  await page.mouse.click(...screen(0.5))
  await page.mouse.click(...screen(5.5))
  await expect(undoTitle).toHaveAttribute('title', /Undo connect copper wire/)
  await page.mouse.click(...screen(0.5))
  await expect(undoTitle).toHaveAttribute('title', /Undo disconnect copper wire/)

  // Back to red: Shift+click removes the chest's red wires.
  await page.getByTestId('tool-wire-red').click()
  await page.keyboard.down('Shift')
  await page.mouse.click(...screen(10.5))
  await page.keyboard.up('Shift')
  await expect(undoTitle).toHaveAttribute('title', /Undo remove red wires/)

  // Escape lets go of the end, then drops the tool.
  await page.mouse.click(...screen(0.5))
  await expect(status).toContainText('from #1')
  await page.keyboard.press('Escape')
  await expect(status).toContainText('Red wire ·')
  await page.keyboard.press('Escape')
  await expect(status).toBeHidden()
  await expect.poll(draft).toBe('')

  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z')
  await expect(undoTitle).toBeDisabled()
  await page.getByTestId('export-button').click()
  await expect(page.getByTestId('export-text')).toHaveValue(encode(decode(text)))
  await page.keyboard.press('Escape')
})

/** M5 step 6: copy, cut, paste and extract (05 § Copy and paste), without game data. */
test('copies, pastes, cuts and extracts the selection, and undoes it all', async () => {
  const text = encode({
    blueprint: {
      item: 'blueprint',
      label: 'Clipboard',
      entities: [
        { entity_number: 1, name: 'iron-chest', position: { x: 0.5, y: 0.5 } },
        { entity_number: 2, name: 'inserter', position: { x: 1.5, y: 0.5 }, direction: 4 },
        { entity_number: 3, name: 'iron-chest', position: { x: 2.5, y: 0.5 } },
        { entity_number: 4, name: 'small-electric-pole', position: { x: 10.5, y: 0.5 } }
      ],
      wires: [[1, 1, 3, 1]],
      version: 562954250027018
    }
  })
  await importString(text, 4)

  const screen = await rowScreen()
  const pasteState = (): Promise<string | null> =>
    page.locator('[data-testid="blueprint-canvas"] canvas').getAttribute('data-paste')
  const clipboard = (): Promise<string> => app.evaluate(({ clipboard }) => clipboard.readText())
  const status = page.getByTestId('tool-status')
  const undoTitle = page.getByTestId('undo-button')

  // Select the two chests and the inserter, then Ctrl+C: a blueprint string of the three, with their wire.
  await page.mouse.click(...screen(0.5))
  await page.keyboard.down('Shift')
  await page.mouse.click(...screen(1.5))
  await page.mouse.click(...screen(2.5))
  await page.keyboard.up('Shift')
  await expect(page.getByTestId('selection-count')).toHaveText('3 selected')
  await page.keyboard.press('Control+c')
  await expect(page.getByTestId('toast')).toContainText('Copied 3 entities.')
  const copied = rootPayload(decode(await clipboard()))
  expect((copied['entities'] as JsonObject[]).map((e) => e['entity_number'])).toEqual([1, 2, 3])
  expect(copied['wires']).toEqual([[1, 1, 3, 1]])

  // Paste takes it in hand; the ghost's centre follows the cursor, R turns it, a click pastes.
  await page.getByTestId('tool-paste').click()
  await expect(status).toContainText('Pasting 3 entities')
  await page.mouse.move(...screen(6.5))
  await expect.poll(pasteState).toBe('3@7,1')
  // The clipboard's red wire is drawn with its ghost.
  await expect(page.locator('[data-testid="blueprint-canvas"] canvas')).toHaveAttribute(
    'data-paste-wires',
    '1'
  )
  await expect(page.locator('[data-testid="blueprint-canvas"] canvas')).toHaveAttribute(
    'data-paste-drawn',
    '3'
  )
  await page.keyboard.press('r')
  await page.keyboard.press('Shift+r')
  await page.mouse.move(...screen(6.6))
  await expect.poll(pasteState).toBe('3@7,1')
  await page.mouse.click(...screen(6.5))
  await expect(page.getByTestId('entity-count')).toHaveText('7 entities')
  await expect(undoTitle).toHaveAttribute('title', /Undo paste 3 entities/)
  // It stays in hand, now over what it pasted; Escape drops it.
  await expect.poll(pasteState).toBe('3@7,1 replaces 3')

  // Dragging lays copies along a line, a footprint apart, as one undo step.
  const view = (await page.getByTestId('blueprint-canvas').boundingBox())!
  const tile = Math.min((view.width - 96) / 11, (view.height - 96) / 1, 64)
  const below = (rows: number): [number, number] => {
    const [x, y] = screen(6.5)
    return [x, y + rows * tile]
  }
  await page.mouse.move(...below(2))
  await expect.poll(pasteState).toBe('3@7,3')
  await page.mouse.down()
  await page.mouse.move(...below(3), { steps: 4 })
  await page.mouse.move(...below(4), { steps: 4 })
  await page.mouse.up()
  await expect(page.getByTestId('entity-count')).toHaveText('16 entities')
  await page.keyboard.press('Control+z')
  await expect(page.getByTestId('entity-count')).toHaveText('7 entities')
  await page.keyboard.press('Escape')
  await expect(status).toBeHidden()
  await expect.poll(pasteState).toBe('')

  // A pasted string with a blueprint goes into hand too (Ctrl+V), instead of importing.
  const documents = page.getByRole('navigation', { name: 'Open documents' }).getByRole('button')
  const before = await documents.count()
  await app.evaluate(({ clipboard }, s) => clipboard.writeText(s), text)
  await page.keyboard.press('Control+v')
  await expect(status).toContainText('Pasting 4 entities')
  await expect(documents).toHaveCount(before)
  await page.keyboard.press('v')
  await expect(status).toBeHidden()

  // Cut the pole: it goes to the clipboard and out of the blueprint.
  await page.mouse.click(...screen(10.5))
  await page.keyboard.press('Control+x')
  await expect(page.getByTestId('entity-count')).toHaveText('6 entities')
  await expect(undoTitle).toHaveAttribute('title', /Undo cut 1 entity/)
  expect(rootPayload(decode(await clipboard()))['entities']).toHaveLength(1)

  // New blueprint: the selection opens as a new document; the source is unchanged.
  await page.mouse.click(...screen(0.5))
  await page.getByTestId('tool-extract').click()
  await expect(documents).toHaveCount(before + 2)
  await expect(page.getByTestId('entity-count')).toHaveText('1 entities')
  await page.getByRole('button', { name: 'Close Blueprint' }).click()

  await documents.filter({ hasText: 'Clipboard' }).first().click()
  for (let i = 0; i < 2; i++) await page.keyboard.press('Control+z')
  await expect(undoTitle).toBeDisabled()
  await page.getByTestId('export-button').click()
  await expect(page.getByTestId('export-text')).toHaveValue(encode(decode(text)))
  await page.keyboard.press('Escape')
})

/** M5 step 7: export closes the gaps a delete leaves (05 § Export). */
test('renumbers entities and wires on export after a delete', async () => {
  const pole = (n: number, x: number): JsonObject => ({
    entity_number: n,
    name: 'small-electric-pole',
    position: { x, y: 0.5 }
  })
  const text = encode({
    blueprint: {
      item: 'blueprint',
      label: 'Renumber',
      entities: [pole(1, 0.5), pole(2, 5.5), pole(3, 10.5)],
      wires: [
        [1, 5, 2, 5],
        [2, 5, 3, 5]
      ],
      version: 562954250027018
    }
  })
  await importString(text, 3)

  const canvas = page.getByTestId('blueprint-canvas')
  const screen = await rowScreen()
  await page.mouse.click(...screen(0.5))
  await expect(page.getByTestId('selection-count')).toHaveText('1 selected')
  await canvas.press('Delete')
  await expect(page.getByTestId('entity-count')).toHaveText('2 entities')

  await page.getByTestId('export-button').click()
  const payload = rootPayload(decode(await page.getByTestId('export-text').inputValue()))
  await page.keyboard.press('Escape')
  const entities = payload['entities'] as JsonObject[]
  expect(entities.map((e) => [e['entity_number'], (e['position'] as JsonObject)['x']])).toEqual([
    [1, 5.5],
    [2, 10.5]
  ])
  expect(payload['wires']).toEqual([[1, 5, 2, 5]])

  // Undo: the original numbers are back, and the export is the imported string.
  await page.keyboard.press('Control+z')
  await page.getByTestId('export-button').click()
  await expect(page.getByTestId('export-text')).toHaveValue(encode(decode(text)))
  await page.keyboard.press('Escape')
})

test('the tile brush lays tiles in a drag (one undo step) and Shift removes them', async () => {
  const chest = (n: number, x: number): JsonObject => ({
    entity_number: n,
    name: 'iron-chest',
    position: { x, y: 0.5 }
  })
  await importString(
    encode({
      blueprint: {
        item: 'blueprint',
        label: 'Tiles',
        entities: [chest(1, 0.5), chest(2, 10.5)],
        tiles: [{ position: { x: 5, y: 0 }, name: 'stone-path' }],
        version: 562954250027018
      }
    }),
    2
  )
  const at = await rowScreen()
  const canvas = page.locator('[data-testid="blueprint-canvas"] canvas')
  const tiles = async (): Promise<number[]> => {
    await page.getByTestId('export-button').click()
    const exported = await page.getByTestId('export-text').inputValue()
    await page.keyboard.press('Escape')
    const list = (rootPayload(decode(exported))['tiles'] ?? []) as { position: { x: number } }[]
    return list.map((t) => t.position.x).sort((a, b) => a - b)
  }

  // Without game data, T takes the tile the blueprint uses.
  await page.mouse.move(...at(3.5))
  await page.keyboard.press('t')
  await expect(page.getByTestId('tool-status')).toContainText('Tiles: stone-path')
  await page.mouse.move(...at(3.6))
  await expect(canvas).toHaveAttribute('data-tile-brush', '3,0 1 paint')

  await page.mouse.move(...at(2.5))
  await page.mouse.down()
  await page.mouse.move(...at(4.5), { steps: 4 })
  await page.mouse.up()
  expect(await tiles()).toEqual([2, 3, 4, 5])
  await page.keyboard.press('Control+z')
  expect(await tiles()).toEqual([5])
  await page.keyboard.press('Control+y')
  expect(await tiles()).toEqual([2, 3, 4, 5])

  await page.keyboard.down('Shift')
  await page.mouse.move(...at(3.5))
  await page.mouse.down()
  await page.mouse.up()
  await page.keyboard.up('Shift')
  expect(await tiles()).toEqual([2, 4, 5])

  await page.keyboard.press('+')
  await page.mouse.move(...at(7.5))
  await expect(canvas).toHaveAttribute('data-tile-brush', /^\S+ 2 paint$/)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('tool-status')).toBeHidden()
  await expect(canvas).toHaveAttribute('data-tile-brush', '')
})
