import { describe, expect, it } from 'vitest'
import {
  breakpointToDraft,
  draftToBreakpoint,
  draftToWatch,
  newDraft,
  watchToDraft,
  type Draft
} from './breakpoint-draft'

const C = { type: 'virtual', name: 'signal-C' }

const made = (d: Partial<Draft>): ReturnType<typeof draftToBreakpoint> =>
  draftToBreakpoint({ ...newDraft(7, C), ...d }, 'b1')

describe('draftToBreakpoint', () => {
  it('makes each condition kind on each place', () => {
    expect(made({ value: '10' })).toEqual({
      ok: true,
      breakpoint: {
        id: 'b1',
        enabled: true,
        when: {
          kind: 'compare',
          left: { signal: C, at: { entity: { entity: 7 }, side: 'output', wires: 'both' } },
          op: '>',
          right: 10
        }
      }
    })
    expect(made({ kind: 'changed', place: 'input-green', signalMode: 'anything' })).toMatchObject({
      breakpoint: {
        when: {
          kind: 'changed',
          value: {
            signal: 'anything',
            at: { entity: { entity: 7 }, side: 'input', wires: 'green' }
          }
        }
      }
    })
    expect(
      made({ kind: 'crosses', place: 'net-3', threshold: '-5', direction: 'down' })
    ).toMatchObject({
      breakpoint: {
        when: {
          kind: 'crosses',
          value: { at: { network: { entity: { entity: 7 }, connector: 3 } } },
          direction: 'down',
          threshold: -5
        }
      }
    })
    expect(made({ kind: 'state', state: 'on', stateTo: 'false' })).toMatchObject({
      breakpoint: { when: { kind: 'state', entity: { entity: 7 }, state: 'on', to: false } }
    })
  })

  it('adds the hit mode, label and tracepoint message', () => {
    expect(
      made({ hitMode: 'multiple', hitN: '3', log: ' C={[virtual-signal=signal-C]} ', label: 'x' })
    ).toMatchObject({
      breakpoint: {
        hit: { mode: 'multiple', n: 3 },
        log: 'C={[virtual-signal=signal-C]}',
        label: 'x'
      }
    })
  })

  it('explains what is missing', () => {
    expect(made({ signal: undefined })).toEqual({ ok: false, message: 'Pick a signal.' })
    expect(made({ value: '1.5' })).toMatchObject({ ok: false })
    expect(made({ value: '9999999999' })).toMatchObject({ ok: false })
    expect(made({ kind: 'crosses', signalMode: 'everything' })).toMatchObject({ ok: false })
    expect(made({ hitMode: 'nth', hitN: '0' })).toMatchObject({ ok: false })
  })
})

describe('breakpointToDraft', () => {
  it('round-trips what the form makes', () => {
    for (const d of [
      { value: '10', label: 'L', hitMode: 'from', hitN: '4' },
      { kind: 'changed', place: 'input', signalMode: 'everything' },
      { kind: 'crosses', place: 'net-2', threshold: '30', direction: 'either', log: 'm' },
      { kind: 'state', state: 'enabled', stateTo: 'true' },
      { kind: 'train', trainEvent: 'held', train: '3', station: 'Iron' },
      { kind: 'train', trainEvent: 'leaves' }
    ] as Partial<Draft>[]) {
      const result = made(d)
      if (!result.ok) throw new Error(result.message)
      const back = breakpointToDraft(result.breakpoint)!
      expect(draftToBreakpoint(back, 'b1')).toEqual(result)
    }
  })

  it('makes train event conditions, any train and station by default', () => {
    const any = made({ kind: 'train', trainEvent: 'arrives' })
    expect(any.ok && any.breakpoint.when).toEqual({ kind: 'train', event: 'arrives' })
    const one = made({ kind: 'train', trainEvent: 'held', train: '3', station: 'Iron' })
    expect(one.ok && one.breakpoint.when).toEqual({
      kind: 'train',
      event: 'held',
      train: 3,
      station: 'Iron'
    })
    expect(made({ kind: 'train', train: 'x' })).toEqual({
      ok: false,
      message: 'The train id must be a whole number, 1 or more.'
    })
  })

  it('leaves groups to other editors', () => {
    expect(
      breakpointToDraft({ id: 'g', enabled: true, when: { kind: 'all', of: [] } })
    ).toBeUndefined()
  })
})

describe('watches', () => {
  it('make a watch from the form and back', () => {
    const d = { ...newDraft(7, C), place: 'net-2' as const, label: ' Iron ' }
    const made = draftToWatch(d, 'w', 3)
    expect(made).toEqual({
      ok: true,
      watch: {
        id: 'w',
        color: 3,
        label: 'Iron',
        target: { signal: C, at: { network: { entity: { entity: 7 }, connector: 2 } } }
      }
    })
    if (!made.ok) return
    expect(draftToWatch(watchToDraft(made.watch)!, 'w', 3)).toEqual(made)
    expect(draftToWatch({ ...d, signal: undefined }, 'w', 0)).toMatchObject({ ok: false })
    expect(
      draftToWatch({ ...d, signalMode: 'everything', signal: undefined }, 'w', 0)
    ).toMatchObject({ ok: true })
  })
})
