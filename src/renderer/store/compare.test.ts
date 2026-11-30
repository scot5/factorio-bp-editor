import { beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import type { AnalysisSettings, DiffReport } from '@core/analysis'
import type { Blueprint } from '@core/model'
import type { AnalysisResponse } from '../analysis/protocol'
import { compareSlice, type CompareState } from './compare'

const sent: { id: number; onResponse: (r: AnalysisResponse) => void }[] = []
const failures: ((message: string) => void)[] = []

vi.mock('../analysis/client', () => ({
  requestAnalysis: (_req: unknown, _db: unknown, onResponse: (r: AnalysisResponse) => void) => {
    const id = sent.length + 1
    sent.push({ id, onResponse })
    return id
  },
  onWorkerError: (listener: (message: string) => void) => {
    failures.push(listener)
    return () => undefined
  }
}))

const settings = {} as AnalysisSettings
const bp = (label: string): Blueprint => ({ item: 'blueprint', label }) as unknown as Blueprint
const report = (added: number): DiffReport => ({ counts: { added } }) as unknown as DiffReport
const answer = (id: number, diff: DiffReport): AnalysisResponse =>
  ({ id, ok: true, kind: 'diff', diff }) as unknown as AnalysisResponse

describe('compareSlice', () => {
  beforeEach(() => {
    sent.length = 0
    failures.length = 0
  })

  it('keeps only the latest answer and skips repeated inputs', () => {
    const store = create<CompareState>()((set) => compareSlice<CompareState>(set))
    const a = bp('a')
    const b = bp('b')
    const c = bp('c')
    store.getState().run(a, b, null, settings)
    store.getState().run(a, b, null, settings)
    expect(sent).toHaveLength(1)
    expect(store.getState()).toMatchObject({ status: 'running', after: b })

    store.getState().run(a, c, null, settings)
    sent[0]!.onResponse(answer(1, report(1)))
    expect(store.getState().status).toBe('running')
    sent[1]!.onResponse(answer(2, report(2)))
    expect(store.getState()).toMatchObject({ status: 'done', after: c, report: report(2) })
  })

  it('clears the report when a side is missing, and reports worker failures', () => {
    const store = create<CompareState>()((set) => compareSlice<CompareState>(set))
    store.getState().run(bp('a'), bp('b'), null, settings)
    failures[0]!('boom')
    expect(store.getState()).toMatchObject({ status: 'error', error: 'boom' })
    store.getState().run(null, bp('b'), null, settings)
    expect(store.getState()).toMatchObject({ status: 'idle', report: null, after: null })
    failures[0]!('ignored')
    expect(store.getState().status).toBe('idle')
  })

  it('stores an error answer', () => {
    const store = create<CompareState>()((set) => compareSlice<CompareState>(set))
    store.getState().run(bp('a'), bp('b'), null, settings)
    sent[0]!.onResponse({ id: 1, ok: false, message: 'bad' } as AnalysisResponse)
    expect(store.getState()).toMatchObject({ status: 'error', error: 'bad', report: null })
  })
})
