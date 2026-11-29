import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { corpus, importCorpus, launchWithFakeAgent, sendMessage } from './fake-agent'
import { openPanel } from './launch'

/**
 * M6 step 4: agent proposals. The fake agent calls propose_edits and
 * propose_import; the user previews, accepts some edits as one undo step, or
 * rejects, and the agent hears the outcome with the next prompt.
 */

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
                  summary: 'Remove one roboport and add a **pole**.',
                  ops: [
                    { op: 'delete', entities: [1] },
                    { op: 'place', name: 'small-electric-pole', position: { x: 30.5, y: 30.5 } },
                    { op: 'delete', entities: [999] }
                  ]
                }
              }
            },
            { message: 'Proposed.' }
          ]
        },
        { steps: [{ reportPrompt: true }] },
        {
          steps: [
            {
              mcpCall: {
                tool: 'propose_import',
                args: {
                  summary: 'A different design.',
                  string: corpus('quality_assembler.txt').trim()
                }
              }
            }
          ]
        },
        { steps: [{ reportPrompt: true }] }
      ]
    },
    { noticeAccepted: true }
  ))
  await importCorpus(page, 'roboport.txt', '9 entities')
  await openPanel(page, 'agent')
})

test.afterAll(async () => {
  await app?.close()
})

const send = (text: string): Promise<void> => sendMessage(page, text)

test('the agent proposes edits; the user previews and accepts some as one undo step', async () => {
  await send('Improve it')
  const result = page.getByTestId('agent-message').first()
  await expect(result).toContainText('mcp: {"proposal":{"path":[],"kind":"edits","ops":3}')
  await expect(result).toContainText('"created":10')
  await expect(result).toContainText('Nothing is applied until the user accepts')

  const card = page.getByTestId('proposal-card')
  await expect(card).toContainText('Remove one roboport and add a pole.')
  await expect(page.getByTestId('proposal-op-0')).toHaveText(/Delete entity 1/)
  await expect(page.getByTestId('proposal-op-1')).toHaveText(
    /Place small-electric-pole at 30.5, 30.5/
  )
  await expect(page.getByTestId('proposal-op-2')).toContainText('Cannot apply')
  await expect(page.getByTestId('proposal-counts')).toContainText('+1 −1 ') // its wire goes too
  // The material deltas come from the analysis worker (no game data: no power or production).
  const materials = page.getByTestId('proposal-materials-row')
  await expect(materials).toHaveCount(2)
  await expect(materials.filter({ hasText: 'big-electric-pole' })).toContainText('−1')
  await expect(materials.filter({ hasText: 'small-electric-pole' })).toContainText('+1')
  await expect(page.getByTestId('proposal-power')).toHaveCount(0)

  // The canvas previews the draft; the document itself is unchanged.
  await expect(page.getByTestId('proposal-banner')).toBeVisible()
  const canvas = page.locator('[data-testid="blueprint-canvas"] canvas')
  await expect(canvas).toHaveAttribute('data-diff', '1,1,1') // added, changed, removed
  await expect(page.getByTestId('entity-count')).toHaveText('9 entities')
  // Pointing at an op highlights its entities in the preview (none for a delete).
  await page.getByTestId('proposal-op-1').hover()
  await expect(canvas).toHaveAttribute('data-selected', '1')
  await page.getByTestId('proposal-op-0').hover()
  await expect(canvas).toHaveAttribute('data-selected', '0')
  await page.getByTestId('proposal-op-1').hover()
  await expect(canvas).toHaveAttribute('data-selected', '1')
  await page.getByTestId('proposal-counts').hover()
  await expect(canvas).toHaveAttribute('data-selected', '0')
  await page.getByTestId('proposal-preview').uncheck()
  await expect(page.getByTestId('proposal-banner')).toBeHidden()
  await expect(canvas).toHaveAttribute('data-diff', '')
  await page.getByTestId('proposal-preview').check()

  await page.getByTestId('proposal-op-check-1').uncheck()
  await page.getByTestId('proposal-accept-selected').click()
  await expect(page.getByTestId('proposal-card')).toBeHidden()
  await expect(page.getByTestId('proposal-banner')).toBeHidden()
  await expect(page.getByTestId('entity-count')).toHaveText('8 entities')

  // One undo step brings the roboport back.
  await page.keyboard.press('Control+z')
  await expect(page.getByTestId('entity-count')).toHaveText('9 entities')
  await page.keyboard.press('Control+y')
  await expect(page.getByTestId('entity-count')).toHaveText('8 entities')

  await send('What happened?')
  await expect(page.getByTestId('agent-message').last()).toContainText(
    'The user accepted 1 of 3 proposed edits'
  )
})

test('a proposed replacement can be rejected, and the agent hears it', async () => {
  await send('Redesign it')
  await expect(page.getByTestId('proposal-import')).toContainText('Replace the blueprint')
  await expect(page.getByTestId('proposal-banner')).toBeVisible()
  await expect(page.getByTestId('agent-message').last()).toContainText('"kind":"import"')
  await page.getByTestId('proposal-reject').click()
  await expect(page.getByTestId('proposal-card')).toBeHidden()
  await expect(page.getByTestId('entity-count')).toHaveText('8 entities')
  await send('And now?')
  const prompt = page.getByTestId('agent-message').last()
  await expect(prompt).toContainText('The user rejected the proposal (replacement blueprint)')
})
