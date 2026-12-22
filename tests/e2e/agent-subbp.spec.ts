import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { encode } from '../../src/core/codec'
import { importText, launchWithFakeAgent, sendMessage } from './fake-agent'
import { openPanel } from './launch'

/**
 * Agent writes for sub-blueprints (docs/spec/07-agent-acp.md § Write tools):
 * the fake agent finds a library blueprint with search_library and proposes
 * placing it; Accept adds the instance with its outline, as one undo step.
 */

const ENTRY = '0d2c5b1e-4a7f-4c3b-9e8d-1f2a3b4c5d6e'
const VERSION = 562954250027018

const POLES = encode({
  blueprint: {
    item: 'blueprint',
    label: 'Pole pair',
    entities: [
      { entity_number: 1, name: 'small-electric-pole', position: { x: 0.5, y: 0.5 } },
      { entity_number: 2, name: 'small-electric-pole', position: { x: 5.5, y: 0.5 } }
    ],
    version: VERSION
  }
})

const GRID = encode({
  blueprint: {
    item: 'blueprint',
    label: 'Grid',
    entities: [
      { entity_number: 1, name: 'small-electric-pole', position: { x: 0.5, y: 0.5 } },
      { entity_number: 2, name: 'small-electric-pole', position: { x: 0.5, y: 6.5 } }
    ],
    version: VERSION
  }
})

/** A library with one blueprint entry whose id the script can name. */
function seededUserData(): string {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  const library = join(userData, 'library')
  mkdirSync(join(library, 'entries'), { recursive: true })
  const now = '2026-12-23T00:00:00.000Z'
  writeFileSync(
    join(library, 'index.json'),
    JSON.stringify({
      version: 2,
      folders: [],
      entries: [
        {
          id: ENTRY,
          title: 'Pole pair',
          kind: 'blueprint',
          folder: null,
          createdAt: now,
          updatedAt: now
        }
      ]
    })
  )
  writeFileSync(join(library, 'entries', `${ENTRY}.txt`), POLES)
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
            { mcpCall: { tool: 'search_library', args: { query: 'pole' } } },
            {
              mcpCall: {
                tool: 'propose_edits',
                args: {
                  summary: 'Place the pole pair.',
                  ops: [{ op: 'place_instance', entry: ENTRY, x: 10, y: 4 }]
                }
              }
            },
            { message: 'Proposed.' }
          ]
        }
      ]
    },
    { noticeAccepted: true },
    seededUserData()
  ))
  await importText(page, GRID, '2 entities')
  await openPanel(page, 'agent')
})

test.afterAll(async () => {
  await app?.close()
})

test('the agent places a library blueprint as a sub-blueprint; Accept adds it with its outline', async () => {
  await sendMessage(page, 'Add the pole pair')
  const messages = page.getByTestId('agent-message')
  await expect(messages.first()).toContainText(`"id":"${ENTRY}","title":"Pole pair"`)
  await expect(messages.first()).toContainText('"size":{"width":6,"height":1}')
  await expect(messages.first()).toContainText('"instance":"')
  await expect(messages.first()).toContainText('"created_entities":[3,4]')

  await expect(page.getByTestId('proposal-op-0')).toHaveText(/Place "Pole pair" at 10, 4/)
  const canvas = page.locator('[data-testid="blueprint-canvas"] canvas')
  await expect(canvas).toHaveAttribute('data-diff', '2,0,0')
  await expect(page.getByTestId('entity-count')).toHaveText('2 entities')
  await page.getByTestId('proposal-op-0').hover()
  await expect(canvas).toHaveAttribute('data-selected', '2')

  await page.getByTestId('proposal-accept').click()
  await expect(page.getByTestId('proposal-card')).toBeHidden()
  await expect(page.getByTestId('entity-count')).toHaveText('4 entities')
  await expect(canvas).toHaveAttribute('data-instances', '1 stale 0 missing 0')
  await page.getByTitle('Fit (F)').click()
  await expect(canvas).toHaveAttribute('data-outlines', '1')

  // One undo step takes the instance and its link away.
  await page.keyboard.press('Control+z')
  await expect(page.getByTestId('entity-count')).toHaveText('2 entities')
  await expect(canvas).toHaveAttribute('data-instances', '0 stale 0 missing 0')
})
