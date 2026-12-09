import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, type ElectronApplication, type Page } from '@playwright/test'
import type { FakeScript } from '../fake-agent/fake-acp-agent.mts'
import { launchApp } from './launch'

/** Shared setup for the agent e2e tests: the app with the fake scripted ACP agent. */

const FAKE_AGENT = resolve(__dirname, '..', 'fake-agent', 'fake-acp-agent.mts')

export const corpus = (name: string): string =>
  readFileSync(join(__dirname, '..', 'corpus', name), 'utf8')

export interface AgentApp {
  app: ElectronApplication
  page: Page
  userData: string
}

/**
 * Launches the app with `settings.json` pointing the agent at the fake agent
 * (run by this Node, script inline). `agent` adds agent settings such as
 * `noticeAccepted`. Pass `userData` to relaunch on the same settings and library.
 */
export async function launchWithFakeAgent(
  script: FakeScript,
  agent: Record<string, unknown> = {},
  userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
): Promise<AgentApp> {
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({
      agent: { command: process.execPath, args: [FAKE_AGENT, JSON.stringify(script)], ...agent }
    })
  )
  const app = await launchApp(userData)
  const page = await app.firstWindow()
  await page.waitForSelector('[data-testid="blueprint-canvas"] canvas')
  return { app, page, userData }
}

/** Imports a corpus string through the dialog and waits for its entity count. */
export async function importCorpus(
  page: Page,
  name: string,
  entities: string | RegExp
): Promise<void> {
  await importText(page, corpus(name), entities)
}

/** Imports a blueprint string through the dialog and waits for its entity count. */
export async function importText(
  page: Page,
  text: string,
  entities: string | RegExp
): Promise<void> {
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(text)
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText(entities)
}

/** Sends a chat message and waits until the turn ends. */
export async function sendMessage(page: Page, text: string): Promise<void> {
  await page.getByTestId('agent-input').fill(text)
  await page.getByTestId('agent-input').press('Enter')
  await expect(page.getByTestId('agent-send')).toBeVisible()
}
