import { describe, expect, it } from 'vitest'
import {
  CANVAS_MIN_WIDTH,
  MAX_PANEL_WIDTH,
  PANEL_DEFAULT_WIDTH,
  PANEL_MIN_WIDTH,
  DEFAULT_TOOLS,
  clampPanelWidth,
  openTools,
  panelWidths,
  sanitizePanelWidths,
  sanitizePanels,
  TIMELINE_DEFAULT_HEIGHT,
  TIMELINE_MIN_HEIGHT,
  timelineHeight
} from './panels'

describe('sanitizePanelWidths', () => {
  it('keeps finite widths, rounded and within limits', () => {
    expect(sanitizePanelWidths({ left: 300.4, right: 640 })).toEqual({ left: 300, right: 640 })
    expect(sanitizePanelWidths({ left: 10, right: 1e9 })).toEqual({
      left: PANEL_MIN_WIDTH.left,
      right: MAX_PANEL_WIDTH
    })
  })

  it('drops anything else', () => {
    expect(sanitizePanelWidths(null)).toEqual({})
    expect(sanitizePanelWidths([300])).toEqual({})
    expect(sanitizePanelWidths('wide')).toEqual({})
    expect(sanitizePanelWidths({ left: '300', right: Number.NaN, middle: 400 })).toEqual({})
    expect(sanitizePanelWidths({ right: Infinity })).toEqual({})
  })
})

describe('clampPanelWidth', () => {
  it('passes widths that fit', () => {
    expect(clampPanelWidth('right', 600, 1400, 256)).toBe(600)
  })

  it('keeps the minimum width', () => {
    expect(clampPanelWidth('right', 50, 1400, 256)).toBe(PANEL_MIN_WIDTH.right)
    expect(clampPanelWidth('left', 50, 1400, 320)).toBe(PANEL_MIN_WIDTH.left)
  })

  it('leaves the canvas its minimum next to the other panel', () => {
    expect(clampPanelWidth('right', 5000, 1400, 256)).toBe(1400 - 256 - CANVAS_MIN_WIDTH)
    expect(clampPanelWidth('left', 5000, 1400, 500)).toBe(1400 - 500 - CANVAS_MIN_WIDTH)
  })

  it('never goes below the minimum, even when nothing fits', () => {
    expect(clampPanelWidth('right', 600, 500, 400)).toBe(PANEL_MIN_WIDTH.right)
  })
})

describe('panelWidths', () => {
  it('uses the defaults when nothing is saved', () => {
    expect(panelWidths({}, 1400)).toEqual(PANEL_DEFAULT_WIDTH)
  })

  it('uses saved widths that fit', () => {
    expect(panelWidths({ left: 300, right: 700 }, 1400)).toEqual({ left: 300, right: 700 })
  })

  it('shrinks the panel with more room first on a narrow window', () => {
    // 256 + 700 + 320 = 1276 > 1000: the right panel gives up 276 px.
    expect(panelWidths({ right: 700 }, 1000)).toEqual({ left: 256, right: 424 })
    expect(panelWidths({ left: 700 }, 1000)).toEqual({ left: 360, right: 320 })
  })

  it('then shrinks the other panel, down to both minimums', () => {
    // Over by 220: the left panel has 200 px to give, the right the last 20.
    expect(panelWidths({ left: 400, right: 400 }, 900)).toEqual({ left: 200, right: 380 })
    expect(panelWidths({ left: 400, right: 400 }, 600)).toEqual(PANEL_MIN_WIDTH)
  })
})

describe('sanitizePanels and openTools', () => {
  it('keeps widths and known tool ids per side, null for a collapsed side', () => {
    expect(sanitizePanels({ left: 300, open: { left: null, right: 'agent' } })).toEqual({
      left: 300,
      open: { left: null, right: 'agent' }
    })
    expect(sanitizePanels({ open: { right: 'debug' } })).toEqual({ open: { right: 'debug' } })
    expect(sanitizePanels({ timeline: 10 })).toEqual({ timeline: TIMELINE_MIN_HEIGHT })
    expect(sanitizePanels({ timeline: 240.6 })).toEqual({ timeline: 241 })
    expect(sanitizePanels({ timeline: 'x' })).toEqual({})
  })

  it('drops unknown tools, tools of the other side and a bad open value', () => {
    expect(sanitizePanels({ open: { left: 'agent', right: 'nope', x: 'inspector' } })).toEqual({})
    expect(sanitizePanels({ right: 400, open: 'agent' })).toEqual({ right: 400 })
    expect(sanitizePanels(null)).toEqual({})
  })

  it('fills sides never changed with the defaults', () => {
    expect(openTools({})).toEqual(DEFAULT_TOOLS)
    expect(openTools({ open: { right: null } })).toEqual({ left: 'blueprint', right: null })
  })
})

describe('panelWidths with a collapsed side', () => {
  it('gives a collapsed side no width and leaves the open one its saved width', () => {
    expect(panelWidths({ left: 300, right: 500 }, 1000, { left: true })).toEqual({
      left: 0,
      right: 500
    })
  })

  it('shrinks only the open side when the window is narrow', () => {
    const right = 800 - CANVAS_MIN_WIDTH
    expect(panelWidths({ left: 300, right: 600 }, 800, { left: true })).toEqual({ left: 0, right })
  })
})

describe('timelineHeight', () => {
  it('uses the default, and keeps the canvas its minimum', () => {
    expect(timelineHeight(undefined, 900)).toBe(TIMELINE_DEFAULT_HEIGHT)
    expect(timelineHeight(800, 500)).toBe(340)
    expect(timelineHeight(800, 100)).toBe(TIMELINE_MIN_HEIGHT)
  })
})
