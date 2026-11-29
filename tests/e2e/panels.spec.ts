import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { launchApp } from './launch'

/** Resizable side panels (docs/spec/04-visualization.md § Side panel widths). */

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

test('side panels resize, keep the canvas in step and remember their width', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  let app = await launchApp(userData)
  let page = await app.firstWindow()
  const right = page.getByTestId('side-panel-right')
  await expect(right).toBeVisible()
  expect(await width(page, 'side-panel-right')).toBe(320)
  await expect.poll(() => canvasWidth(page)).toBeGreaterThan(0)
  const canvasBefore = await canvasWidth(page)

  // Dragging the right panel's handle to the left widens it; the canvas narrows with it.
  await dragBy(page, 'panel-resizer-right', -200)
  expect(await width(page, 'side-panel-right')).toBe(520)
  await expect.poll(() => canvasWidth(page)).toBe(canvasBefore - 200)
  await expect.poll(() => savedWidths(userData)).toEqual({ right: 520 })

  // Arrow keys step it; on the right panel, ArrowLeft widens.
  await page.getByTestId('panel-resizer-right').focus()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByTestId('panel-resizer-right')).toHaveAttribute('aria-valuenow', '536')
  expect(await width(page, 'side-panel-right')).toBe(536)
  await page.keyboard.press('Shift+ArrowRight')
  expect(await width(page, 'side-panel-right')).toBe(472)

  // The canvas keeps its minimum: a huge drag stops short of the left panel.
  const windowWidth = await page.evaluate(() => window.innerWidth)
  await dragBy(page, 'panel-resizer-right', -3000)
  expect(await width(page, 'side-panel-right')).toBe(windowWidth - 256 - 320)

  // Double-click resets; the left panel resizes the same way.
  await page.getByTestId('panel-resizer-right').dblclick()
  expect(await width(page, 'side-panel-right')).toBe(320)
  await dragBy(page, 'panel-resizer-left', 100)
  expect(await width(page, 'side-panel-left')).toBe(356)
  await dragBy(page, 'panel-resizer-right', -150)
  await expect.poll(() => savedWidths(userData)).toEqual({ left: 356, right: 470 })
  await app.close()

  app = await launchApp(userData)
  page = await app.firstWindow()
  await expect.poll(() => width(page, 'side-panel-right')).toBe(470)
  expect(await width(page, 'side-panel-left')).toBe(356)
  await app.close()
})
