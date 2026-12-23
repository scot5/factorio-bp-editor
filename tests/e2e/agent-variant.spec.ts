import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { encode } from '../../src/core/codec'
import { launchWithFakeAgent, sendMessage } from './fake-agent'
import { openPanel } from './launch'

/**
 * Agent writes on a variant (docs/spec/10-variants.md § Agent access): the
 * fake agent proposes a value and an exclusion; Accept changes the variant's
 * Parameters section, as one undo step.
 */

const BASE = '0d2c5b1e-4a7f-4c3b-9e8d-1f2a3b4c5d6e'
const VARIANT = '1d2c5b1e-4a7f-4c3b-9e8d-1f2a3b4c5d6e'

const STATION = encode({
  blueprint: {
    item: 'blueprint',
    label: 'Station',
    entities: [
      { entity_number: 1, name: 'steel-chest', position: { x: 4.5, y: 0.5 } },
      {
        entity_number: 2,
        name: 'train-stop',
        position: { x: 1, y: 1 },
        manual_trains_limit: 3
      }
    ],
    parameters: [{ type: 'number', number: '3', name: 'Train limit' }],
    version: 562954250027018
  }
})

/** A library with a base and its variant. */
function seededUserData(): string {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  const library = join(userData, 'library')
  mkdirSync(join(library, 'entries'), { recursive: true })
  const now = '2026-12-23T00:00:00.000Z'
  const entry = { folder: null, createdAt: now, updatedAt: now }
  writeFileSync(
    join(library, 'index.json'),
    JSON.stringify({
      version: 2,
      folders: [],
      entries: [
        { id: BASE, title: 'Station', kind: 'blueprint', ...entry },
        { id: VARIANT, title: 'Iron station', kind: 'variant', base: BASE, ...entry }
      ]
    })
  )
  writeFileSync(join(library, 'entries', `${BASE}.txt`), STATION)
  writeFileSync(
    join(library, 'entries', `${VARIANT}.variant.json`),
    JSON.stringify({ version: 1, base: BASE, values: [] })
  )
  return userData
}

let app: ElectronApplication
let page: Page

test.beforeAll(async () => {
  ;({ app, page } = await launchWithFakeAgent(
    {
      turns: [
        {
          steps: [
            {
              mcpCall: {
                tool: 'propose_edits',
                args: {
                  summary: 'Fewer trains, no chest.',
                  ops: [
                    { op: 'delete', entities: [1] },
                    { op: 'set_parameter', index: 0, change: { number: 2 } },
                    { op: 'move', entities: [2], dx: 2, dy: 0 }
                  ]
                }
              }
            },
            { mcpCall: { tool: 'get_parameters', args: { draft: true } } },
            { message: 'Proposed.' }
          ]
        }
      ]
    },
    { noticeAccepted: true },
    seededUserData()
  ))
  await openPanel(page, 'library')
  await page.getByTestId('library-variants-toggle').click()
  await page.getByTestId('library-variant').dblclick()
  await expect(page.getByTestId('variant-bar')).toContainText('Station')
  await expect(page.getByTestId('entity-count')).toHaveText('2 entities')
  await openPanel(page, 'agent')
})

test.afterAll(async () => {
  await app?.close()
})

test('the agent proposes a variant value; Accept changes the Parameters section', async () => {
  await sendMessage(page, 'Allow fewer trains')
  const messages = page.getByTestId('agent-message')
  await expect(messages.first()).toContainText('"excluded":[1]')
  await expect(messages.first()).toContainText('"number":"2"')
  await expect(page.getByTestId('proposal-op-0')).toHaveText(/Exclude entity 1/)
  await expect(page.getByTestId('proposal-op-1')).toHaveText(/Set Train limit/)
  await expect(page.getByTestId('proposal-op-2')).toContainText('Cannot apply: This is a variant')
  const canvas = page.locator('[data-testid="blueprint-canvas"] canvas')
  await expect(canvas).toHaveAttribute('data-diff', '0,1,1')
  await expect(page.getByTestId('entity-count')).toHaveText('2 entities')

  await page.getByTestId('proposal-accept').click()
  await expect(page.getByTestId('proposal-card')).toBeHidden()
  await expect(page.getByTestId('entity-count')).toHaveText('1 entities')
  await openPanel(page, 'inspector')
  const row = page.locator('[data-testid="parameter-row"][data-index="0"]')
  await expect(row).toHaveAttribute('data-set', 'true')
  await expect(page.getByTestId('parameter-value-0')).toHaveValue('2')
  await expect(page.getByTestId('variant-excluded-row')).toHaveCount(1)

  // One undo step: the variant follows the base again.
  await page.keyboard.press('Control+z')
  await expect(page.getByTestId('entity-count')).toHaveText('2 entities')
  await expect(row).toHaveAttribute('data-set', 'false')
})
