import { expect, test } from '@playwright/test'
import type { FakeScript } from '../fake-agent/fake-acp-agent.mts'
import { importCorpus, launchWithFakeAgent, sendMessage } from './fake-agent'
import { openPanel } from './launch'

/**
 * A library entry's agent chat persists (docs/spec/08-library.md § Agent
 * chat): reopened after a relaunch it shows the old transcript, and the next
 * prompt resumes the saved ACP session.
 */

const script: FakeScript = {
  sessionCapabilities: { resume: true },
  turns: [{ steps: [{ reportResumed: true }] }]
}

test('the chat of a library entry comes back after a relaunch and resumes its session', async () => {
  const first = await launchWithFakeAgent(script, { noticeAccepted: true })
  const { userData } = first
  try {
    const { page } = first
    await importCorpus(page, 'roboport.txt', '9 entities')
    await page.keyboard.press('Control+s')
    await page.getByTestId('save-title').fill('Chatty')
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('save-dialog')).toBeHidden()
    await openPanel(page, 'agent')
    await sendMessage(page, 'Hello there')
    await expect(page.getByTestId('agent-message').last()).toHaveText('resumed: none')
  } finally {
    await first.app.close()
  }

  const second = await launchWithFakeAgent(script, { noticeAccepted: true }, userData)
  try {
    const { page } = second
    await openPanel(page, 'library')
    await page.getByTestId('library-entry').dblclick()
    await expect(page.getByTestId('entity-count')).toHaveText('9 entities')
    await openPanel(page, 'agent')
    await expect(page.getByTestId('agent-panel')).toContainText('Hello there')
    await expect(page.getByTestId('agent-message').last()).toHaveText('resumed: none')

    // The next prompt continues the saved session.
    await sendMessage(page, 'Still there?')
    await expect(page.getByTestId('agent-message').last()).toHaveText(/^resumed: fake-session-\d+$/)
  } finally {
    await second.app.close()
  }
})
