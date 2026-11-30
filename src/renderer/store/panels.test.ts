import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedPanels } from '@core/panels'

const saved: SavedPanels[] = []
let stored: SavedPanels = {}
vi.stubGlobal('window', {
  api: {
    ui: {
      getPanels: () => Promise.resolve(stored),
      setPanels: (panels: SavedPanels) => {
        saved.push(panels)
        return Promise.resolve()
      }
    }
  }
})

const { loadPanels, usePanels } = await import('./panels')

beforeEach(() => {
  saved.length = 0
  stored = {}
  usePanels.setState({ widths: {}, open: {} })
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

  it('loads the saved layout; a side changed before it arrives wins', async () => {
    stored = { left: 300, right: 600, open: { left: null, right: 'analysis' } }
    usePanels.getState().resize('right', 420)
    usePanels.getState().show('right', 'agent')
    await loadPanels()
    expect(usePanels.getState().widths).toEqual({ left: 300, right: 420 })
    expect(usePanels.getState().open).toEqual({ left: null, right: 'agent' })
  })

  it('toggles a tool window: another tool opens, the open one collapses the side', () => {
    const s = usePanels.getState()
    s.toggle('right', 'analysis')
    expect(usePanels.getState().open).toEqual({ right: 'analysis' })
    s.toggle('right', 'analysis')
    expect(usePanels.getState().open).toEqual({ right: null })
    s.toggle('left', 'blueprint') // open by default, so this collapses it
    expect(saved.at(-1)).toEqual({ open: { right: null, left: null } })
  })

  it('show opens a tool window and never collapses', () => {
    usePanels.getState().show('right', 'inspector') // already open by default
    expect(saved).toEqual([])
    usePanels.setState({ open: { right: null } })
    usePanels.getState().show('right', 'inspector')
    expect(usePanels.getState().open).toEqual({ right: 'inspector' })
  })
})
