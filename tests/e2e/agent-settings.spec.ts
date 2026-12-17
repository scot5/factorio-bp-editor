import { readFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { importCorpus, launchWithFakeAgent, sendMessage } from './fake-agent'
import { openPanel } from './launch'

/**
 * M6 step 5: agent settings. The privacy notice gates the chat, screenshots
 * and web search are off until the user turns them on, and the choices are
 * saved in settings.json.
 */

let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  ;({ app, page, userData } = await launchWithFakeAgent({
    turns: [
      { steps: [{ reportSession: true }, { mcpCall: { tool: 'render_snapshot' } }] },
      { steps: [{ mcpCall: { tool: 'render_snapshot' } }] }
    ]
  }))
  await importCorpus(page, 'roboport.txt', '9 entities')
  await openPanel(page, 'agent')
})

test.afterAll(async () => {
  await app?.close()
})

function settings(): { agent?: Record<string, unknown> } {
  return JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')) as {
    agent?: Record<string, unknown>
  }
}

const send = (text: string): Promise<void> => sendMessage(page, text)

test('the privacy notice comes first and is remembered', async () => {
  await expect(page.getByTestId('agent-notice')).toContainText('No game files are sent')
  await expect(page.getByTestId('agent-input')).toBeHidden()
  await page.getByTestId('agent-notice-accept').click()
  await expect(page.getByTestId('agent-notice')).toBeHidden()
  await expect(page.getByTestId('agent-input')).toBeVisible()
  await expect.poll(() => settings().agent?.['noticeAccepted']).toBe(true)
})

test('web search and screenshots are off by default', async () => {
  await send('Look')
  // Both reports arrive as chunks of one agent message.
  const message = page.getByTestId('agent-message').last()
  // The report is shown as markdown, which takes the underscores of `_meta` and the tool pattern for emphasis.
  await expect(message).toContainText('{"claudeCode":{"options":{"tools":[],"allowedTools":[')
  await expect(message).toContainText('],"settingSources":[],"strictMcpConfig":true}}}')
  await expect(message).toContainText(
    'mcp error: disabled: Screenshots to the agent are turned off'
  )
})

test('allowing screenshots sends a PNG of the canvas', async () => {
  await page.getByTestId('agent-settings-button').click()
  await expect(page.getByTestId('agent-allow-screenshots')).not.toBeChecked()
  await page.getByTestId('agent-allow-screenshots').check()
  await page.getByTestId('agent-allow-web').check()
  await expect
    .poll(() => settings().agent)
    .toMatchObject({
      allowScreenshots: true,
      allowWebSearch: true,
      noticeAccepted: true,
      command: process.execPath // the custom command is kept
    })
  await send('Look again')
  await expect(page.getByTestId('agent-message').last()).toHaveText(
    'mcp: {"note":"The canvas as the user sees it now (view, zoom and overlays included)."}[image]'
  )
})
