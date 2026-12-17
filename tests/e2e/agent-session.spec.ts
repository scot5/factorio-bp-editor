import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { FakeTurn } from '../fake-agent/fake-acp-agent.mts'
import { importCorpus, launchWithFakeAgent, sendMessage } from './fake-agent'
import { openPanel } from './launch'

/**
 * M7 step 2: agent session controls. The model and reasoning choice reaches
 * the agent through `session/set_config_option`, the instructions go as the
 * system prompt, and New chat archives the chat in the document's history.
 */

let app: ElectronApplication
let page: Page
let userData: string

const report: FakeTurn = { steps: [{ reportSession: true }, { reportConfig: true }] }

test.beforeAll(async () => {
  ;({ app, page, userData } = await launchWithFakeAgent(
    {
      sessionCapabilities: { systemPrompt: 'override', close: true },
      configOptions: [
        {
          type: 'select',
          id: 'model',
          name: 'Model',
          category: 'model',
          currentValue: 'default',
          options: [
            { value: 'default', name: 'Default (Sonnet)' },
            { value: 'sonnet', name: 'Sonnet' },
            { value: 'opus', name: 'Opus' },
            { value: 'haiku', name: 'Haiku' }
          ]
        },
        {
          type: 'select',
          id: 'effort',
          name: 'Effort',
          category: 'thought_level',
          currentValue: 'medium',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
            { value: 'max', name: 'Max' }
          ]
        }
      ],
      // Turns count per session: New chat starts again at the first one.
      turns: [report, { steps: [{ reportConfig: true }, { reportClosed: true }] }]
    },
    { noticeAccepted: true }
  ))
  await importCorpus(page, 'roboport.txt', '9 entities')
  await openPanel(page, 'agent')
})

test.afterAll(async () => {
  await app?.close()
})

function agentSettings(): Record<string, unknown> {
  const file = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')) as {
    agent?: Record<string, unknown>
  }
  return file.agent ?? {}
}

test('the chosen model reaches the new session, and the instructions go as the system prompt', async () => {
  await page.getByTestId('agent-settings-button').click()
  const model = page.getByTestId('agent-choice-model')
  // No session yet: the family aliases.
  await expect(model.locator('option')).toHaveText(['Agent default', 'Haiku', 'Sonnet', 'Opus'])
  await model.selectOption('opus')
  await expect.poll(() => agentSettings()['model']).toBe('opus')

  await sendMessage(page, 'Hello')
  const message = page.getByTestId('agent-message').last()
  await expect(message).toContainText('"systemPrompt":{"mode":"override"')
  await expect(message).toContainText('You are helping the user with a Factorio blueprint')
  await expect(message).toContainText(
    'config: {"calls":["model=opus"],"current":{"model":"opus","effort":"medium"}}'
  )
  await expect(page.getByTestId('agent-model')).toHaveText('Opus')
  // Now the list is the agent's own.
  await expect(model.locator('option')).toHaveText([
    'Agent default',
    'Default (Sonnet)',
    'Sonnet',
    'Opus',
    'Haiku'
  ])
})

test('a new reasoning level applies to the open chat', async () => {
  await page.getByTestId('agent-choice-effort').selectOption('high')
  await expect.poll(() => agentSettings()['effort']).toBe('high')
  await sendMessage(page, 'Again')
  await expect(page.getByTestId('agent-message').last()).toContainText(
    'config: {"calls":["model=opus","effort=high"],"current":{"model":"opus","effort":"high"}}'
  )
  await page.getByTestId('agent-settings-button').click()
})

test('New chat archives the chat; History shows it read only', async () => {
  await expect(page.getByTestId('agent-history-button')).toHaveText('History (0)')
  await page.getByTestId('agent-new-chat').click()
  await expect(page.getByTestId('agent-user')).toHaveCount(0)
  await expect(page.getByTestId('agent-history-button')).toHaveText('History (1)')

  // The fresh session starts again with the first turn and the saved choices.
  await sendMessage(page, 'Fresh start')
  await expect(page.getByTestId('agent-user')).toHaveCount(1)
  await expect(page.getByTestId('agent-message').last()).toContainText(
    'config: {"calls":["model=opus","effort=high"]'
  )

  await page.getByTestId('agent-history-button').click()
  await expect(page.getByTestId('agent-history-item')).toHaveCount(1)
  await expect(page.getByTestId('agent-history-item')).toContainText('Hello')
  await expect(page.getByTestId('agent-history-item')).toContainText('2 messages')
  await page.getByTestId('agent-history-item').click()
  const archived = page.getByTestId('agent-archived-chat')
  await expect(archived.getByTestId('agent-user')).toHaveText(['Hello', 'Again'])
  await expect(page.getByTestId('agent-user')).toHaveCount(2) // the current chat is hidden

  await page.getByTestId('agent-history-button').click() // Back to chat
  await expect(page.getByTestId('agent-archived-chat')).toBeHidden()
  await expect(page.getByTestId('agent-user')).toHaveText(['Fresh start'])
})

test('the old session was closed', async () => {
  await sendMessage(page, 'Which sessions are closed?')
  await expect(page.getByTestId('agent-message').last()).toContainText('closed: fake-session-1')
})
