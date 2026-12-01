import { describe, expect, it, vi } from 'vitest'
import { emptySharedIndex, parseScenario } from '@core/sim'

const listShared = vi.fn()
vi.stubGlobal('window', { api: { library: { listShared } } })

const { applyShared, doubleBound, useShared } = await import('./shared-scenarios')

describe('the shared scenario store', () => {
  it('keeps why the library could not be listed, until a list succeeds', async () => {
    listShared.mockResolvedValueOnce({
      ok: false,
      message: 'The scenario library could not be read.'
    })
    await useShared.getState().refresh()
    expect(useShared.getState()).toMatchObject({
      loaded: false,
      error: 'The scenario library could not be read.'
    })
    listShared.mockResolvedValueOnce({ ok: true, value: emptySharedIndex() })
    await useShared.getState().refresh()
    expect(useShared.getState()).toMatchObject({ loaded: true, error: null })
  })
})

describe('the slot mapping', () => {
  it('finds a slot whose entity another slot already has', () => {
    expect(
      doubleBound(
        new Map([
          ['a', 3],
          ['b', undefined],
          ['c', 4]
        ])
      )
    ).toBeUndefined()
    expect(
      doubleBound(
        new Map([
          ['a', 3],
          ['b', undefined],
          ['c', 3]
        ])
      )
    ).toBe('c')
  })

  it('refuses to apply a mapping that binds one entity to two slots', () => {
    const parsed = parseScenario({
      version: 1,
      id: 'run',
      name: 'Run',
      seed: 0,
      slots: [
        { id: 's1', label: 'a', match: {} },
        { id: 's2', label: 'b', match: {} }
      ]
    })
    if (!parsed.ok) throw new Error(parsed.message)
    const outcome = applyShared(
      parsed.scenario,
      'shared',
      new Map([
        ['s1', 5],
        ['s2', 5]
      ]),
      'doc',
      [],
      []
    )
    expect(outcome).toMatchObject({ ok: false, message: expect.stringContaining('same entity') })
  })
})
