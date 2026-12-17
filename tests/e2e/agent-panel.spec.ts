import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { corpus, importCorpus, launchWithFakeAgent } from './fake-agent'
import { openPanel } from './launch'

/**
 * M6 step 3: the agent chat panel with the fake scripted agent: streaming,
 * markdown, tool cards, the permission prompt, quick actions and Stop.
 */

let app: ElectronApplication
let page: Page

test.beforeAll(async () => {
  ;({ app, page } = await launchWithFakeAgent(
    {
      agentInfo: { name: 'fake-acp-agent', version: '1.0.0', title: 'Fake Agent' },
      turns: [
        {
          steps: [
            { reportPrompt: true },
            { thought: 'Looking at the roboports' },
            { message: '**Nine** roboports in a `3×3` grid:\n\n- even spacing\n- no poles' },
            {
              toolCall: {
                toolCallId: 't1',
                title: 'get_blueprint_summary',
                kind: 'read',
                status: 'in_progress',
                rawInput: { path: [] }
              }
            },
            {
              toolCallUpdate: {
                toolCallId: 't1',
                status: 'completed',
                content: [
                  { type: 'content', content: { type: 'text', text: '{"entity_count":9}' } }
                ]
              }
            },
            {
              permission: {
                toolCall: { toolCallId: 'p1', title: 'Fetch the Factorio wiki', kind: 'fetch' },
                options: [
                  { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
                  { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
                ]
              }
            }
          ]
        },
        { steps: [{ reportPrompt: true }, { waitForCancel: true }] }
      ]
    },
    { noticeAccepted: true }
  ))
  await importCorpus(page, 'roboport.txt', '9 entities')
})

test.afterAll(async () => {
  await app?.close()
})

test('chats with the agent: context, markdown, tool cards and permissions', async () => {
  await openPanel(page, 'agent')
  await expect(page.getByTestId('agent-status')).toHaveText(
    'Not started: sending a message starts the agent'
  )
  await page.getByTestId('agent-input').fill('What is this?')
  await page.getByTestId('agent-input').press('Enter')
  await expect(page.getByTestId('agent-input')).toHaveValue('')
  await expect(page.getByTestId('agent-user')).toHaveText('What is this?')

  // The first prompt carries the instructions and the context block.
  const prompt = page.getByTestId('agent-message').first()
  await expect(prompt).toContainText('prompt: You are helping the user')
  await expect(prompt).toContainText('Document: "Roboports" (blueprint, 9 entities')
  await expect(prompt).toContainText('Selection: none')
  await expect(prompt).toContainText('What is this?')

  await expect(page.locator('strong', { hasText: 'Nine' })).toBeVisible()
  await expect(page.locator('code', { hasText: '3×3' })).toBeVisible()
  await expect(page.locator('li', { hasText: 'even spacing' })).toBeVisible()

  const card = page.getByTestId('tool-card')
  await expect(card).toContainText('get_blueprint_summary')
  await expect(card).toContainText('completed')
  await card.locator('summary').click()
  await expect(card).toContainText('{"entity_count":9}')

  await expect(page.getByTestId('permission-card')).toContainText('Fetch the Factorio wiki')
  await expect(page.getByTestId('agent-stop')).toBeVisible()
  await page.getByTestId('permission-option-allow').click()
  await expect(page.getByTestId('permission-answer')).toHaveText('Allow once')
  await expect(page.getByTestId('agent-message').last()).toHaveText('permission: allow')
  await expect(page.getByTestId('agent-send')).toBeVisible()
  await expect(page.getByTestId('agent-status')).toHaveText('Connected: Fake Agent 1.0.0')
})

test('quick actions send a prompt, and Stop cancels the turn', async () => {
  await page.getByTestId('agent-quick-1').click()
  await expect(page.getByTestId('agent-user').last()).toHaveText('Find bottlenecks')
  const prompt = page.getByTestId('agent-message').last()
  await expect(prompt).toContainText('Find bottlenecks')
  await expect(prompt).not.toContainText('You are helping the user') // only on the first prompt
  await expect(page.getByTestId('agent-thinking')).toHaveCount(0) // the last item is a message
  await page.getByTestId('agent-stop').click()
  await expect(page.getByTestId('agent-stopped')).toHaveText('Stopped.')
  await expect(page.getByTestId('agent-send')).toBeVisible()
})

test('the transcript belongs to the document', async () => {
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(corpus('quality_assembler.txt'))
  await page.getByTestId('import-submit').click()
  await openPanel(page, 'agent')
  await expect(page.getByTestId('agent-user')).toHaveCount(0)
})

test('quick actions follow the selection: splitters offer the balancer check', async () => {
  await importCorpus(page, '4_4_tu_balancer.txt', '32 entities')
  await openPanel(page, 'agent')
  await expect(page.getByTestId('agent-quick-4')).toHaveCount(0)
  const box = (await page.getByTestId('blueprint-canvas').boundingBox())!
  await page.mouse.move(box.x + 2, box.y + 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 2, box.y + box.height - 2, { steps: 4 })
  await page.mouse.up()
  await expect(page.getByTestId('agent-quick-4')).toHaveText('Check this balancer')
  await page.getByTestId('agent-quick-4').click()
  await expect(page.getByTestId('agent-user').last()).toContainText('check_balancer')
})
