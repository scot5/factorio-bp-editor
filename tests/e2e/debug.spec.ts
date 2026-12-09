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

/** Enters debug mode and fits the view again, since the timeline takes room from the canvas. */
async function startDebug(): Promise<void> {
  await page.getByTestId('debug-button').click()
  await expect(page.getByTestId('timeline')).toBeVisible()
  await page.getByRole('button', { name: 'Fit', exact: true }).click()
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

  await startDebug()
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
  await page.getByRole('button', { name: 'Fit', exact: true }).click()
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
  await startDebug()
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

test('a crossing breakpoint pauses on its tick; a tracepoint logs; step back rewinds hits', async () => {
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(clock())
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText('3 entities')
  await startDebug()
  await page.getByTestId('debug-step-n').fill('5')
  await page.getByTestId('debug-step-forward-n').click()
  await expectTick(5)

  // Probe the decider, then "Break when…" its output C crosses 30 upwards.
  await page.mouse.click(...(await tileScreen(4.5)))
  await page.getByTestId('probe-break').click()
  await page.getByTestId('breakpoint-kind').selectOption('crosses')
  await page.getByTestId('breakpoint-threshold').fill('30')
  await page.getByTestId('breakpoint-save').click()
  await expect(page.getByTestId('breakpoint-row')).toHaveCount(1)

  await page.locator('body').press('F5')
  await expectTick(31)
  await expect(page.getByTestId('debug-hit')).toContainText('crossed 30 upwards: 29 → 30')
  await expect(page.getByTestId('breakpoint-hits')).toHaveText('1')
  await expect(canvas()).toHaveAttribute('data-sim-hits', '1')

  // A tracepoint: C > 57 logs and does not pause; the crossing one is switched off.
  await page.getByTestId('breakpoint-enabled').uncheck()
  await page.getByTestId('probe-break').click()
  await page.getByTestId('breakpoint-value').fill('57')
  await page.getByTestId('breakpoint-log').fill('C is {[virtual-signal=signal-C]}')
  await page.getByTestId('breakpoint-save').click()
  await page.getByTestId('debug-until').fill('70')
  await page.getByTestId('debug-run-to').click()
  await expectTick(70)
  await expect(page.getByTestId('debug-log-line')).toHaveText(['59C is 58', '60C is 59'])
  await expect(page.getByTestId('breakpoint-hits').nth(1)).toHaveText('2')

  // Back to tick 40: the hits after it are undone.
  await page.getByTestId('debug-step-n').fill('30')
  await page.getByTestId('debug-step-back-n').click()
  await expectTick(40)
  await expect(page.getByTestId('breakpoint-hits').first()).toHaveText('1')
  await expect(page.getByTestId('breakpoint-hits').nth(1)).toHaveText('0')
})

test('hovering a circuit wire shows its network', async () => {
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(clock())
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText('3 entities')
  await startDebug()
  await page.getByTestId('debug-step-n').fill('5')
  await page.getByTestId('debug-step-forward-n').click()
  await expectTick(5)

  // The red wire from the constant combinator (x 2.5) to the decider (x 4.5) crosses x = 3.5,
  // between them; its height there depends on the connectors, so scan down that column.
  const view = (await page.getByTestId('blueprint-canvas').boundingBox())!
  const scale = Math.min((view.width - 96) / 5, (view.height - 96) / 2, 64)
  const [x, y] = await tileScreen(3.5)
  const tooltip = page.getByTestId('wire-tooltip')
  for (let dy = -1; dy <= 1.5 && (await tooltip.count()) === 0; dy += 0.05)
    await page.mouse.move(x, y + dy * scale)
  await expect(tooltip).toContainText('Red network')
  await expect(page.getByTestId('wire-tooltip-signals')).toContainText(/\d/)
  await expect(page.getByTestId('hover-tooltip')).toHaveCount(0)
  await page.mouse.move(view.x + 4, view.y + 4)
  await expect(tooltip).toHaveCount(0)
  await page.getByTestId('debug-button').click()
})

test('a watch follows a signal on the timeline; clicking the timeline seeks', async () => {
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(clock())
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText('3 entities')
  await startDebug()
  await expect(page.getByTestId('timeline')).toBeVisible()
  await page.getByTestId('debug-step-n').fill('5')
  await page.getByTestId('debug-step-forward-n').click()
  await expectTick(5)

  // Watch the decider's output C from the probe.
  await page.mouse.click(...(await tileScreen(4.5)))
  await page.getByTestId('probe-watch').click()
  await page.getByTestId('watch-label').fill('Clock')
  await page.getByTestId('watch-save').click()
  await expect(page.getByTestId('watch-value')).toHaveText('4')
  await expect(page.getByTestId('timeline')).toHaveAttribute('data-rows', '1')
  await expect(page.getByTestId('timeline-row')).toContainText('Clock')

  await page.getByTestId('debug-until').fill('100')
  await page.getByTestId('debug-run-to').click()
  await expectTick(100)
  await expect(page.getByTestId('watch-value')).toHaveText('39')
  await expect(page.getByTestId('timeline')).toHaveAttribute('data-to', '100')

  // Click the middle of the plot: tick 50 (the axis spans 0…100).
  const plot = (await page.getByTestId('timeline-plot').boundingBox())!
  await page.mouse.click(plot.x + plot.width / 2, plot.y + plot.height / 2)
  await expectTick(50)
  await expect(page.getByTestId('watch-value')).toHaveText('49')

  // The strip resizes from its top edge.
  const before = (await page.getByTestId('timeline').boundingBox())!.height
  await page.getByTestId('timeline-resizer').focus()
  await page.keyboard.press('ArrowUp')
  await expect
    .poll(async () => (await page.getByTestId('timeline').boundingBox())!.height)
    .toBe(before + 16)
  await page.getByTestId('watch-remove').click()
  await expect(page.getByTestId('timeline')).toHaveAttribute('data-rows', '0')

  // The inspector's Debug section opens the same forms in the Debug tool window.
  await openPanel(page, 'inspector')
  await page.getByTestId('inspector-debug-watch').click()
  await expect(page.getByTestId('debug-panel')).toBeVisible()
  await page.getByTestId('watch-label').fill('From the inspector')
  await page.getByTestId('watch-save').click()
  await expect(page.getByTestId('timeline-row')).toContainText('From the inspector')
  await openPanel(page, 'inspector')
  await page.getByTestId('inspector-debug-break').click()
  await page.getByTestId('breakpoint-save').click()
  await expect(page.getByTestId('breakpoint-row')).toHaveCount(1)
  await page.getByTestId('watch-remove').click()
})

/** An iron chest (1) reading its contents onto a green wire to a lamp (2) that lights while iron > 10. */
function chestAndLamp(): string {
  const b = new CircuitBuilder()
  const chest = b.add('iron-chest')
  const lamp = b.add('small-lamp', {
    control_behavior: {
      circuit_enabled: true,
      circuit_condition: {
        first_signal: { type: 'item', name: 'iron-plate' },
        comparator: '>',
        constant: 10
      }
    }
  })
  b.wire('green', chest, 'in', lamp, 'in')
  return encode({ blueprint: b.blueprint() as unknown as JsonObject })
}

test('a chest override shows on the probe and the timeline, and saves into the scenario', async () => {
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(chestAndLamp())
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText('2 entities')
  await startDebug()

  // The chest is at x 2.5 of a fitted 2..5 × 0..1 view.
  const view = (await page.getByTestId('blueprint-canvas').boundingBox())!
  const scale = Math.min((view.width - 96) / 3, view.height - 96, 64)
  await page.mouse.click(view.x + view.width / 2 - scale, view.y + view.height / 2)
  await expect(page.getByTestId('probe-entity')).toContainText('#1')

  // Watch all of the chest's signals, then set its contents to 20 iron.
  await page.getByTestId('probe-watch').click()
  await page.getByTestId('watch-save').click()
  await page.getByTestId('probe-set').click()
  await page.getByTestId('override-signals-add').click()
  await page.getByTestId('override-signals-signal').fill('iron-plate')
  await page.getByTestId('override-signals-count').fill('20')
  await page.getByTestId('override-set').click()
  await expect(page.getByTestId('scenario-manual')).toContainText('tick 1')

  await page.locator('body').press('F10')
  await expectTick(1)
  await expect(probe('output')).toHaveText(/20/)
  await expect(page.getByTestId('watch-value')).toHaveText('1')
  await expect(page.getByTestId('timeline-value')).toHaveText('1')
  await page.locator('body').press('F10')
  await expect(canvas()).toHaveAttribute('data-sim-lamps', '1')

  // Save to scenario: a new scenario holds it, and a reset replays it.
  await page.getByTestId('scenario-save-manual').click()
  await expect(page.getByTestId('scenario-select')).not.toHaveValue('')
  await expect(page.getByTestId('scenario-override')).toHaveCount(1)
  await expect(page.getByTestId('scenario-manual')).toContainText('Nothing')
  await page.locator('body').press('Control+F5')
  await expectTick(0)
  await page.locator('body').press('F10')
  await expect(probe('output')).toHaveText(/20/)

  // A source from the probe joins the scenario.
  await page.getByTestId('probe-source').click()
  await page.getByTestId('track-signals-count').fill('5')
  await page.getByTestId('scenario-part-save').click()
  await expect(page.getByTestId('scenario-source')).toContainText('contents: iron-plate 5')

  // Set value… and Inject… from the inspector open the same forms in the Debug tool window.
  await openPanel(page, 'inspector')
  await page.getByTestId('inspector-debug-set').click()
  await expect(page.getByTestId('override-editor')).toBeVisible()
  await expect(page.getByTestId('override-reading')).toBeVisible()
  await openPanel(page, 'inspector')
  await page.getByTestId('inspector-debug-inject').click()
  await expect(page.getByTestId('override-connector')).toBeVisible()
})

/** A constant combinator (1) sending L = 1 to a train stop "Iron" (2) that reads its trains. */
function station(): string {
  const b = new CircuitBuilder()
  const k = b.constant([[sig('L'), 1]])
  const stop = b.add('train-stop', {
    station: 'Iron',
    control_behavior: { set_trains_limit: true, read_stopped_train: true, read_trains_count: true }
  })
  b.wire('red', k, 'in', stop, 'in')
  return encode({ blueprint: b.blueprint() as unknown as JsonObject })
}

test('a scenario train stops at its station, leaves on a click, and breaks on arrival', async () => {
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(station())
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText('2 entities')
  await startDebug()

  // A train with cargo, and an arrival at tick 5 that waits for Leave.
  await page.getByTestId('scenario-new').click()
  await page.getByTestId('scenario-train-add').click()
  await page.getByTestId('train-name').fill('Ore')
  await page.getByTestId('train-cargo-add').click()
  await page.getByTestId('train-cargo-signal').fill('iron-plate')
  await page.getByTestId('train-cargo-count').fill('40')
  await page.getByTestId('scenario-train-save').click()
  await expect(page.getByTestId('scenario-train')).toContainText('#1 Ore')
  await page.getByTestId('scenario-arrival-add').click()
  await expect(page.getByTestId('arrival-station')).toHaveValue('Iron')
  await page.getByTestId('arrival-tick').fill('5')
  await page.getByTestId('leave-kind').selectOption('manual')
  await page.getByTestId('scenario-train-save').click()
  await expect(page.getByTestId('scenario-arrival')).toContainText('tick 5: #1 Ore to Iron')

  const train = page.getByTestId('debug-train')
  await expect(train).toHaveAttribute('data-phase', 'idle')
  for (let i = 0; i < 5; i++) await page.locator('body').press('F10')
  await expectTick(5)
  await expect(train).toHaveAttribute('data-phase', 'stopped')
  await expect(page.getByTestId('debug-train-status')).toHaveText('stopped at Iron since tick 5')
  await expect(page.getByTestId('debug-train-events')).toContainText('Train #1 arrived at Iron')

  // Leave: recorded at the next tick; the train leaves the tick after.
  await page.getByTestId('debug-train-leave').click()
  await expect(page.getByTestId('scenario-manual')).toContainText('train #1 told to leave')
  await page.locator('body').press('F10')
  await page.locator('body').press('F10')
  await expect(train).toHaveAttribute('data-phase', 'idle')
  await expect(page.getByTestId('debug-train-events')).toContainText('Train #1 left at Iron')

  // A breakpoint on arrival pauses the run at tick 5 after a reset.
  await page.getByTestId('debug-train-break').click()
  await expect(page.getByTestId('breakpoint-kind')).toHaveValue('train')
  await page.getByTestId('breakpoint-save').click()
  await expect(page.getByTestId('breakpoint-row')).toContainText('train arrives')
  await page.locator('body').press('Control+F5')
  await expectTick(0)
  await page.locator('body').press('F5')
  await expectTick(5)
  await expect(page.getByTestId('debug-hit')).toHaveText('Train #1 arrived at Iron')

  // A source for the stop's train count asks only for a value: the signal is the stop's (C).
  // The stop (2×2, centre x 4.5) is right of the fitted view's centre (x 3.75).
  const view = (await page.getByTestId('blueprint-canvas').boundingBox())!
  const scale = Math.min((view.width - 96) / 3.5, (view.height - 96) / 2, 64)
  await page.mouse.click(view.x + view.width / 2 + scale, view.y + view.height / 2)
  await expect(page.getByTestId('probe-entity')).toContainText('#2')
  await page.getByTestId('probe-source').click()
  await page.getByTestId('scenario-reading').selectOption('trains-on-the-way')
  await expect(page.getByTestId('track-signals-fixed')).toHaveText('signal-C')
  await expect(page.getByTestId('track-signals-add')).toHaveCount(0)
  await page.getByTestId('track-signals-count').fill('2')
  await page.getByTestId('scenario-part-save').click()
  await expect(page.getByTestId('scenario-source')).toContainText('trains-on-the-way')
  await expect(page.getByTestId('scenario-source')).toContainText('signal-C 2')
})
