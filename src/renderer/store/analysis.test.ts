import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Blueprint } from '@core/model'

const requests: Blueprint[] = []

vi.mock('../analysis/client', () => ({
  currentWorkerDb: () => null,
  onWorkerError: () => undefined,
  requestAnalysis: (request: { blueprint: Blueprint }) => {
    requests.push(request.blueprint)
    return requests.length
  }
}))

const { DEBOUNCE_MS, useAnalysis } = await import('./analysis')

const bp = (label: string): Blueprint => ({ item: 'blueprint', label }) as Blueprint

describe('analysis store debounce', () => {
  // Each test starts well after the last one's requests.
  let clock = Date.now()
  beforeEach(() => {
    vi.useFakeTimers()
    clock += DEBOUNCE_MS * 100
    vi.setSystemTime(clock)
    requests.length = 0
  })
  afterEach(() => vi.useRealTimers())

  it('runs a single edit at once', () => {
    const a = bp('a')
    useAnalysis.getState().run(a, null)
    expect(requests).toEqual([a])
    expect(useAnalysis.getState().blueprint).toBe(a)
  })

  it('coalesces quick edits into one run of the newest blueprint', () => {
    const [a, b, c] = [bp('a'), bp('b'), bp('c')]
    const { run } = useAnalysis.getState()
    run(a, null)
    run(b, null)
    run(c, null)
    // Until the wait ends, the store keeps the blueprint its result belongs to.
    expect(requests).toEqual([a])
    expect(useAnalysis.getState().blueprint).toBe(a)
    run(c, null)
    vi.advanceTimersByTime(DEBOUNCE_MS)
    expect(requests).toEqual([a, c])
    expect(useAnalysis.getState().blueprint).toBe(c)
  })

  it('clears at once, dropping a waiting run', () => {
    const { run } = useAnalysis.getState()
    run(bp('a'), null)
    run(bp('b'), null)
    run(null, null)
    vi.advanceTimersByTime(DEBOUNCE_MS)
    expect(requests).toHaveLength(1)
    expect(useAnalysis.getState()).toMatchObject({ status: 'idle', blueprint: null })
  })
})
