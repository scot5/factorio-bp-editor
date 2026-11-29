import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PanelWidths } from '@core/panels'

const saved: PanelWidths[] = []
let stored: PanelWidths = {}
vi.stubGlobal('window', {
  api: {
    ui: {
      getPanels: () => Promise.resolve(stored),
      setPanels: (widths: PanelWidths) => {
        saved.push(widths)
        return Promise.resolve()
      }
    }
  }
})

const { loadPanels, usePanels } = await import('./panels')

beforeEach(() => {
  saved.length = 0
  stored = {}
  usePanels.setState({ widths: {} })
})

describe('panels store', () => {
  it('saves a drag once, on commit', () => {
    const s = usePanels.getState()
    s.resize('right', 400)
    s.resize('right', 480)
    expect(saved).toEqual([])
    usePanels.getState().commit()
    expect(saved).toEqual([{ right: 480 }])
  })

  it('resets a side to its default and saves that', () => {
    usePanels.setState({ widths: { left: 300, right: 500 } })
    usePanels.getState().reset('right')
    expect(usePanels.getState().widths).toEqual({ left: 300 })
    expect(saved).toEqual([{ left: 300 }])
  })

  it('loads the saved widths; a side resized before they arrive wins', async () => {
    stored = { left: 300, right: 600 }
    usePanels.getState().resize('right', 420)
    await loadPanels()
    expect(usePanels.getState().widths).toEqual({ left: 300, right: 420 })
  })
})
