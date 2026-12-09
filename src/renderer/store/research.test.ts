import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResearchBonuses } from '@core/analysis'

const saved: ResearchBonuses[] = []
let stored: ResearchBonuses = {}
vi.stubGlobal('window', {
  api: {
    ui: {
      getResearch: () => Promise.resolve(stored),
      setResearch: (research: ResearchBonuses) => {
        saved.push(research)
        return Promise.resolve()
      }
    }
  }
})

vi.mock('../analysis/client', () => ({
  currentWorkerDb: () => null,
  onWorkerError: () => undefined,
  requestAnalysis: () => 1
}))

const { loadResearch, useAnalysis } = await import('./analysis')

describe('saved research levels', () => {
  beforeEach(() => {
    saved.length = 0
  })

  it('loads the saved levels into the settings at startup', async () => {
    stored = { beltStackSize: 3 }
    await loadResearch()
    expect(useAnalysis.getState().settings.research).toEqual({ beltStackSize: 3 })
    expect(saved).toEqual([])
  })

  it('saves a change, and a late load does not undo it', async () => {
    useAnalysis.getState().setResearch({ beltStackSize: 2, bulkInserterCapacityBonus: 4 })
    expect(saved).toEqual([{ beltStackSize: 2, bulkInserterCapacityBonus: 4 }])
    stored = { beltStackSize: 4 }
    await loadResearch()
    expect(useAnalysis.getState().settings.research).toEqual({
      beltStackSize: 2,
      bulkInserterCapacityBonus: 4
    })
  })
})
