import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { importCorpus } from './fake-agent'
import { launchApp, openPanel } from './launch'

/**
 * Circuit debugger step 10 (docs/spec/09-circuit-debugger.md § Scenario
 * library): share a scenario from one station blueprint, then apply it to
 * another through the slot mapping.
 */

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

test('a shared scenario applies to another station through the slot mapping', async () => {
  await importCorpus(page, 'provider_station.txt', /entities/)
  await page.getByTestId('debug-button').click()
  await expect(page.getByTestId('timeline')).toBeVisible()

  // A scenario whose arrival names the stop: one slot.
  await page.getByTestId('scenario-new').click()
  await page.getByTestId('scenario-name').fill('Provider run')
  await page.getByTestId('scenario-name').blur()
  await page.getByTestId('scenario-train-add').click()
  await page.getByTestId('scenario-train-save').click()
  await page.getByTestId('scenario-arrival-add').click()
  await page.getByTestId('arrival-stop').selectOption({ index: 1 })
  await page.getByTestId('scenario-train-save').click()
  await expect(page.getByTestId('scenario-arrival')).toContainText('stop #')

  await page.getByTestId('scenario-share').click()
  await expect(page.getByTestId('share-slot-label')).toHaveCount(1)
  await page.getByTestId('share-slot-label').fill('Provider stop')
  await page.getByTestId('share-save').click()
  await expect(page.getByTestId('scenario-share-note')).toContainText('Saved “Provider run”')

  // Another station: the stop slot matches by station name.
  await importCorpus(page, 'station_provider_with_quality.txt', /entities/)
  await openPanel(page, 'library')
  const entry = page.getByTestId('shared-entry')
  await expect(entry).toContainText('Provider run')
  await expect(entry).toContainText('1 slot')
  await entry.getByTestId('shared-apply').click()
  await expect(page.getByTestId('slot-mapping')).toContainText('Provider stop')
  await expect(page.getByTestId('slot-pick')).not.toHaveValue('')
  await page.getByTestId('slot-apply').click()
  await expect(page.getByTestId('shared-note')).toHaveText('Applied “Provider run”.')

  await openPanel(page, 'debug')
  await page.getByTestId('debug-button').click()
  await expect(page.getByTestId('scenario-select').locator('option:checked')).toHaveText(
    'Provider run'
  )
  await expect(page.getByTestId('scenario-from')).toBeVisible()
  await expect(page.getByTestId('scenario-arrival')).not.toContainText('target missing')

  // The Debug window's scenario picker applies shared scenarios too: a second copy.
  await page.getByTestId('scenario-select').selectOption({ label: 'Provider run', index: 2 })
  await expect(page.getByTestId('slot-mapping')).toContainText('Provider stop')
  await page.getByTestId('slot-apply').click()
  await expect(page.getByTestId('debug-shared-note')).toHaveText('Applied “Provider run”.')
  await expect(page.getByTestId('scenario-select').locator('option')).toHaveCount(4)
})
