import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { launchApp } from './launch'

/**
 * Side panels (docs/spec/04-visualization.md § Side panels): tool window
 * stripes that open and collapse a side, and resizable widths.
 * Expectations follow the real window width: CI's display is about 1000 px wide.
 */

const CANVAS_MIN = 320
/** Both icon stripes (32 px each) sit outside the panels. */
const STRIPES = 64

async function width(page: Page, testId: string): Promise<number> {
  const box = await page.getByTestId(testId).boundingBox()
  return Math.round(box?.width ?? 0)
}

/** The Pixi canvas element itself, so the test sees the renderer resize, not only its host. */
async function canvasWidth(page: Page): Promise<number> {
  const box = await page.getByTestId('blueprint-canvas').locator('canvas').boundingBox()
  return Math.round(box?.width ?? 0)
}

async function dragBy(page: Page, testId: string, dx: number): Promise<void> {
  const box = await page.getByTestId(testId).boundingBox()
  if (!box) throw new Error(`${testId} is not visible`)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y)
  await page.mouse.move(x + dx, y)
  await page.mouse.up()
}

const savedWidths = (userData: string): unknown =>
  JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).panels

async function withApp(userData: string, run: (page: Page) => Promise<void>): Promise<void> {
  const app: ElectronApplication = await launchApp(userData)
  try {
    await run(await app.firstWindow())
  } finally {
    await app.close()
  }
}

test('side panels resize, keep the canvas in step and remember their width', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  let expected = { left: 0, right: 0 }

  await withApp(userData, async (page) => {
    await expect(page.getByTestId('side-panel-right')).toBeVisible()
    const windowWidth = await page.evaluate(() => window.innerWidth)
    expect(await width(page, 'side-panel-left')).toBe(256)
    expect(await width(page, 'side-panel-right')).toBe(320)
    await expect.poll(() => canvasWidth(page)).toBeGreaterThan(0)
    const canvasBefore = await canvasWidth(page)

    // Dragging the right panel's handle to the left widens it; the canvas narrows with it.
    // (40 px: CI's window leaves the right panel only about 48 px to grow.)
    await dragBy(page, 'panel-resizer-right', -40)
    expect(await width(page, 'side-panel-right')).toBe(360)
    await expect.poll(() => canvasWidth(page)).toBe(canvasBefore - 40)
    await expect.poll(() => savedWidths(userData)).toEqual({ right: 360 })

    // Arrow keys step it, in the arrow's direction (Shift: large steps).
    const handle = page.getByTestId('panel-resizer-right')
    await handle.focus()
    await page.keyboard.press('Shift+ArrowRight')
    await expect(handle).toHaveAttribute('data-width', '296')
    await expect(handle).toHaveAccessibleName('Resize the right panel (296 px)')
    await page.keyboard.press('ArrowLeft')
    expect(await width(page, 'side-panel-right')).toBe(312)

    // The canvas keeps its minimum: a huge drag stops short of the left panel.
    await dragBy(page, 'panel-resizer-right', -3000)
    expect(await width(page, 'side-panel-right')).toBe(windowWidth - STRIPES - 256 - CANVAS_MIN)

    // Double-click resets; the left panel resizes the same way.
    await handle.dblclick()
    expect(await width(page, 'side-panel-right')).toBe(320)
    await dragBy(page, 'panel-resizer-left', 80)
    const left = Math.min(336, windowWidth - STRIPES - 320 - CANVAS_MIN)
    expect(await width(page, 'side-panel-left')).toBe(left)
    await dragBy(page, 'panel-resizer-right', -150)
    expected = { left, right: Math.min(470, windowWidth - STRIPES - left - CANVAS_MIN) }
    expect(await width(page, 'side-panel-right')).toBe(expected.right)
    await expect.poll(() => savedWidths(userData)).toEqual(expected)
  })

  await withApp(userData, async (page) => {
    await expect.poll(() => width(page, 'side-panel-right')).toBe(expected.right)
    expect(await width(page, 'side-panel-left')).toBe(expected.left)
  })
})

test('the stripes switch tool windows and collapse a side, remembered on relaunch', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))

  await withApp(userData, async (page) => {
    const inspector = page.getByTestId('tab-inspector')
    await expect(inspector).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => canvasWidth(page)).toBeGreaterThan(0)
    const canvasBefore = await canvasWidth(page)

    // Another tool replaces the open one; a click on the open one collapses the side.
    await page.getByTestId('tab-analysis').click()
    await expect(page.getByTestId('tab-analysis')).toHaveAttribute('aria-pressed', 'true')
    await expect(inspector).toHaveAttribute('aria-pressed', 'false')
    await page.getByTestId('tab-analysis').click()
    await expect(page.getByTestId('side-panel-right')).toBeHidden()
    await expect.poll(() => canvasWidth(page)).toBe(canvasBefore + 320)

    // The left side collapses the same way.
    await page.getByTestId('tab-blueprint').click()
    await expect(page.getByTestId('side-panel-left')).toBeHidden()
    await expect.poll(() => canvasWidth(page)).toBe(canvasBefore + 320 + 256)
    await expect.poll(() => savedWidths(userData)).toEqual({ open: { right: null, left: null } })
  })

  await withApp(userData, async (page) => {
    await expect(page.getByTestId('stripe-left')).toBeVisible()
    await expect(page.getByTestId('side-panel-left')).toBeHidden()
    await expect(page.getByTestId('side-panel-right')).toBeHidden()
    await page.getByTestId('tab-agent').click()
    await expect(page.getByTestId('side-panel-right')).toBeVisible()
    expect(await width(page, 'side-panel-right')).toBe(320)
  })
})
