import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { launchApp } from './launch'

/**
 * Resizable side panels (docs/spec/04-visualization.md § Side panel widths).
 * Expectations follow the real window width: CI's display is about 1000 px wide.
 */

const CANVAS_MIN = 320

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
    await dragBy(page, 'panel-resizer-right', -100)
    expect(await width(page, 'side-panel-right')).toBe(420)
    await expect.poll(() => canvasWidth(page)).toBe(canvasBefore - 100)
    await expect.poll(() => savedWidths(userData)).toEqual({ right: 420 })

    // Arrow keys step it, in the arrow's direction (Shift: large steps).
    const handle = page.getByTestId('panel-resizer-right')
    await handle.focus()
    await page.keyboard.press('Shift+ArrowRight')
    await expect(handle).toHaveAttribute('data-width', '356')
    await expect(handle).toHaveAccessibleName('Resize the right panel (356 px)')
    await page.keyboard.press('ArrowLeft')
    expect(await width(page, 'side-panel-right')).toBe(372)

    // The canvas keeps its minimum: a huge drag stops short of the left panel.
    await dragBy(page, 'panel-resizer-right', -3000)
    expect(await width(page, 'side-panel-right')).toBe(windowWidth - 256 - CANVAS_MIN)

    // Double-click resets; the left panel resizes the same way.
    await handle.dblclick()
    expect(await width(page, 'side-panel-right')).toBe(320)
    await dragBy(page, 'panel-resizer-left', 80)
    expect(await width(page, 'side-panel-left')).toBe(336)
    await dragBy(page, 'panel-resizer-right', -150)
    expected = { left: 336, right: Math.min(470, windowWidth - 336 - CANVAS_MIN) }
    expect(await width(page, 'side-panel-right')).toBe(expected.right)
    await expect.poll(() => savedWidths(userData)).toEqual(expected)
  })

  await withApp(userData, async (page) => {
    await expect.poll(() => width(page, 'side-panel-right')).toBe(expected.right)
    expect(await width(page, 'side-panel-left')).toBe(expected.left)
  })
})
