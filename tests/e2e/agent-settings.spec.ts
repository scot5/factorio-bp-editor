import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { FakeScript } from '../fake-agent/fake-acp-agent.mts'
import { launchApp } from './launch'

/**
 * M6 step 5: agent settings. The privacy notice gates the chat, screenshots
 * and web search are off until the user turns them on, and the choices are
 * saved in settings.json.
 */

const FAKE_AGENT = resolve(__dirname, '..', 'fake-agent', 'fake-acp-agent.mts')
const corpus = (name: string): string => readFileSync(join(__dirname, '..', 'corpus', name), 'utf8')

let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  const script: FakeScript = {
    turns: [
      { steps: [{ reportSession: true }, { mcpCall: { tool: 'render_snapshot' } }] },
      { steps: [{ mcpCall: { tool: 'render_snapshot' } }] }
    ]
  }
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({
      agent: { command: process.execPath, args: [FAKE_AGENT, JSON.stringify(script)] }
    })
  )
  app = await launchApp(userData)
  page = await app.firstWindow()
  await page.waitForSelector('[data-testid="blueprint-canvas"] canvas')
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(corpus('roboport.txt'))
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText('9 entities')
  await page.getByTestId('tab-agent').click()
})

test.afterAll(async () => {
  await app?.close()
})

function settings(): { agent?: Record<string, unknown> } {
  return JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')) as {
    agent?: Record<string, unknown>
  }
}

async function send(text: string): Promise<void> {
  await page.getByTestId('agent-input').fill(text)
  await page.getByTestId('agent-input').press('Enter')
  await expect(page.getByTestId('agent-send')).toBeVisible()
}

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
  await expect(message).toContainText(
    '"_meta":{"claudeCode":{"options":{"disallowedTools":["WebSearch","WebFetch"]}}}'
  )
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
    'mcp: {"path":[],"note":"The canvas as the user sees it now (view, zoom and overlays included)."}[image]'
  )
})
