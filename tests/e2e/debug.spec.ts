import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { launchApp, openPanel } from './launch'
import { encode, type JsonObject } from '../../src/core/codec'
import { CircuitBuilder, sig } from '../../src/core/sim/test-circuits'

/** Circuit debugger step 4: debug mode, controls, probe and overlays (docs/spec/09-circuit-debugger.md). */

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

/**
 * A clock (C counts 1…60: a constant combinator feeding a decider that feeds
 * itself) and a lamp that lights while C > 30. Entities 1–3 sit at x = 2.5,
 * 4.5 and 6.5, so the decider is in the middle of the fitted view.
 */
function clockBlueprint(): JsonObject {
  const C = sig('C')
  const b = new CircuitBuilder()
  const k = b.constant([[C, 1]])
  const d = b.decider({
    conditions: [{ first_signal: C, comparator: '<', constant: 60 }],
    outputs: [{ signal: C }]
  })
  const lamp = b.add('small-lamp', {
    control_behavior: {
      circuit_enabled: true,
      circuit_condition: { first_signal: C, comparator: '>', constant: 30 }
    }
  })
  b.wire('red', k, 'in', d, 'in').wire('red', d, 'out', d, 'in').wire('red', d, 'out', lamp, 'in')
  return b.blueprint() as unknown as JsonObject
}

const clock = (): string => encode({ blueprint: clockBlueprint() })

const canvas = (): ReturnType<Page['locator']> =>
  page.locator('[data-testid="blueprint-canvas"] canvas')

/** A row of the Probe section (the hover tooltip has the same rows). */
const probe = (row: string): ReturnType<Page['locator']> =>
  page.getByTestId('section-debug.probe').getByTestId(`probe-${row}`)

async function expectTick(tick: number): Promise<void> {
  await expect(page.getByTestId('debug-tick')).toHaveAttribute('data-tick', String(tick))
  await expect(canvas()).toHaveAttribute('data-sim-tick', String(tick))
}

/** Screen point of tile x (on y = 0.5) in the fitted view of the clock (bounds 2..7 × -0.5..1.5). */
async function tileScreen(x: number): Promise<[number, number]> {
  const view = (await page.getByTestId('blueprint-canvas').boundingBox())!
  const scale = Math.min((view.width - 96) / 5, (view.height - 96) / 2, 64)
  return [view.x + view.width / 2 + (x - 4.5) * scale, view.y + view.height / 2]
}

test('debug mode steps, probes, runs to a tick, steps back and resets', async () => {
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(clock())
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText('3 entities')

  await page.getByTestId('debug-button').click()
  await expect(page.getByTestId('debug-panel')).toBeVisible()
  await expectTick(0)
  // Everything is simulated, so that section starts collapsed.
  await expect(page.getByTestId('section-debug.not-simulated')).toHaveAttribute(
    'data-open',
    'false'
  )

  // F10 steps one tick; Step N the rest.
  await page.locator('body').press('F10')
  await expectTick(1)
  await page.getByTestId('debug-step-n').fill('9')
  await page.getByTestId('debug-step-forward-n').click()
  await expectTick(10)
  await expect(canvas()).not.toHaveAttribute('data-sim-active-wires', '0')
  await expect(canvas()).toHaveAttribute('data-sim-lamps', '0')

  // Clicking the decider pins it to the probe: it wrote 9 at the end of tick 10.
  await page.mouse.click(...(await tileScreen(4.5)))
  await expect(page.getByTestId('probe-entity')).toContainText('#2')
  await expect(probe('output')).toHaveText(/9/)
  await expect(probe('red')).toHaveText(/10/)

  // Hovering the lamp shows its signals and state in the tooltip.
  await page.mouse.move(...(await tileScreen(6.5)))
  await expect(page.getByTestId('hover-tooltip')).toContainText('disabled')

  // Back N, then F9 for one more.
  await page.getByTestId('debug-step-n').fill('4')
  await page.getByTestId('debug-step-back-n').click()
  await expectTick(6)
  await page.locator('body').press('F9')
  await expectTick(5)
  await expect(probe('output')).toHaveText(/4/)

  // Run to tick 40: the lamp is lit.
  await page.getByTestId('debug-until').fill('40')
  await page.getByTestId('debug-run-to').click()
  await expectTick(40)
  await expect(page.getByTestId('debug-pause-reason')).toBeVisible()
  await expect(canvas()).toHaveAttribute('data-sim-lamps', '1')

  // The inspector shows the selected entity's live signals.
  await openPanel(page, 'inspector')
  await expect(page.getByTestId('inspector-debug')).toContainText('39')
  await openPanel(page, 'debug')

  // Ctrl+F5 resets; Stop leaves debug mode.
  await page.locator('body').press('Control+F5')
  await expectTick(0)
  await page.getByTestId('debug-stop').click()
  await expect(page.getByTestId('debug-idle')).toBeVisible()
  await expect(canvas()).toHaveAttribute('data-sim-tick', '')
})

test('an edit hot-reloads the running session and keeps the tick', async () => {
  await page.locator('body').press('F5')
  await expect(page.getByTestId('debug-panel')).toBeVisible()
  await page.getByTestId('debug-step-n').fill('20')
  await page.getByTestId('debug-step-forward-n').click()
  await expectTick(20)
  // Delete the lamp (selected by clicking it): the session keeps its tick.
  await page.mouse.click(...(await tileScreen(6.5)))
  await page.locator('body').press('Delete')
  await expect(page.getByTestId('entity-count')).toHaveText('2 entities')
  await expectTick(20)
  await page.locator('body').press('F10')
  await expectTick(21)
  await page.locator('body').press('Shift+F5')
  await expect(page.getByTestId('debug-idle')).toBeVisible()
})

test('switching book items asks first, then ends the session', async () => {
  const book = {
    item: 'blueprint-book',
    active_index: 0,
    version: 562954250027018,
    blueprints: [
      { index: 0, blueprint: clockBlueprint() },
      { index: 1, blueprint: clockBlueprint() }
    ]
  }
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(encode({ blueprint_book: book }))
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText('3 entities')
  const row = (path: string): ReturnType<Page['locator']> =>
    page.locator(`[data-testid="book-tree"] [data-path="${path}"]`)
  await openPanel(page, 'blueprint')
  await page.getByTestId('debug-button').click()
  await page.locator('body').press('F10')
  await expectTick(1)

  await row('1').click()
  await expect(page.getByTestId('debug-switch-confirm')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expectTick(1)

  await row('1').click()
  await page.getByTestId('debug-switch-confirm-ok').click()
  await expect(page.getByTestId('debug-idle')).toBeVisible()
})
