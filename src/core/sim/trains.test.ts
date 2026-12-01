import { describe, expect, it } from 'vitest'
import { DebugSession } from './debugger'
import { evaluateBreakpoints, type Breakpoint } from './breakpoints'
import { CircuitBuilder, item, scenario, sig, simulate, type Simulation } from './test-circuits'
import { trainEventText, type TrainEvent } from './trains'

const IRON = item('iron-plate')
const L = sig('L')
const P = sig('P')
const T = sig('T')
const C = sig('C')

/** A train stop that reads its stopped train (T), its train count (C) and the train's cargo. */
function stop(
  b: CircuitBuilder,
  station: string,
  cb: Record<string, unknown> = {},
  fields: Record<string, unknown> = {}
): number {
  return b.add('train-stop', {
    ...fields,
    station,
    control_behavior: {
      read_stopped_train: true,
      read_trains_count: true,
      read_from_train: true,
      ...cb
    }
  })
}

/** Stops wired on green to a constant combinator that sends `values` (limits, priorities, enable). */
function stations(
  stops: readonly {
    station: string
    cb?: Record<string, unknown>
    fields?: Record<string, unknown>
  }[],
  values: readonly (readonly [ReturnType<typeof sig>, number])[] = []
): { blueprint: ReturnType<CircuitBuilder['blueprint']>; stops: number[]; constant: number } {
  const b = new CircuitBuilder()
  const constant = b.constant(values)
  const out = stops.map((s) => {
    const e = stop(b, s.station, s.cb, s.fields)
    b.wire('green', constant, 'in', e, 'in')
    return e
  })
  return { blueprint: b.blueprint(), stops: out, constant }
}

const train = (id: number, cargo: number = 0): Record<string, unknown> => ({
  id,
  cargo: cargo ? [{ signal: IRON, count: cargo }] : []
})

/** What a stop outputs on a signal after tick `t`. */
function read(sim: Simulation, entity: number, signal: ReturnType<typeof sig>, t: number): number {
  const m = sim.graph.modelOf.get(entity)!
  const id = sim.graph.signals.find(signal)
  return id === undefined ? 0 : (sim.states[t]!.out[m]!.get(id) ?? 0)
}

const phase = (sim: Simulation, id: number, t: number): string =>
  sim.states[t]!.trains.find((x) => x.id === id)!.phase

const events = (sim: Simulation): string[] =>
  sim.states.flatMap((s) => s.events.map((e) => `${e.tick} ${trainEventText(e)}`))

describe('trains', () => {
  it('set off, arrive after travel, stop and leave on the tick after their condition', () => {
    const { blueprint, stops } = stations([{ station: 'Iron' }])
    const sim = simulate(blueprint, 20, {
      scenario: scenario({
        trains: [train(7, 40)],
        arrivals: [
          {
            train: 7,
            station: 'Iron',
            tick: 5,
            travel: 3,
            leave: [{ kind: 'time', ticks: 4 }]
          }
        ]
      })
    })
    expect(events(sim)).toEqual([
      '5 Train #7 set off to Iron',
      '8 Train #7 arrived at Iron',
      '13 Train #7 left at Iron'
    ])
    const s = stops[0]!
    // On the way it counts; stopped, the stop reads its id and cargo.
    expect(read(sim, s, C, 5)).toBe(1)
    expect(read(sim, s, T, 7)).toBe(0)
    expect(read(sim, s, T, 8)).toBe(7)
    expect(read(sim, s, IRON, 8)).toBe(40)
    // Condition met at 12 (4 ticks after arriving), gone at 13.
    expect(phase(sim, 7, 12)).toBe('leaving')
    expect(read(sim, s, T, 12)).toBe(7)
    expect(read(sim, s, T, 13)).toBe(0)
    expect(read(sim, s, C, 13)).toBe(0)
  })

  it('are held while every stop is full, and retry every tick', () => {
    // Limit 1 from the circuit: the second train is held until the first leaves.
    const { blueprint, stops } = stations(
      [{ station: 'Iron', cb: { set_trains_limit: true } }],
      [[L, 1]]
    )
    const sim = simulate(blueprint, 30, {
      scenario: scenario({
        trains: [train(1), train(2)],
        arrivals: [
          { train: 1, station: 'Iron', tick: 5, leave: [{ kind: 'time', ticks: 10 }] },
          { train: 2, station: 'Iron', tick: 6, leave: [{ kind: 'time', ticks: 10 }] }
        ]
      })
    })
    expect(events(sim).slice(0, 4)).toEqual([
      '5 Train #1 set off to Iron',
      '5 Train #1 arrived at Iron',
      '6 Train #2 held at Iron: no free slot',
      '16 Train #1 left at Iron'
    ])
    expect(phase(sim, 2, 15)).toBe('held')
    expect(read(sim, stops[0]!, C, 15)).toBe(1)
    // A held train does not count; it sets off in the tick the slot frees up.
    expect(events(sim)[4]).toBe('16 Train #2 set off to Iron')
  })

  it('use the saved manual limit when the circuit does not set one', () => {
    const { blueprint } = stations([{ station: 'Iron', fields: { manual_trains_limit: 0 } }])
    const sim = simulate(blueprint, 10, {
      scenario: scenario({
        trains: [train(1)],
        arrivals: [{ train: 1, station: 'Iron', tick: 5, leave: [] }]
      })
    })
    expect(phase(sim, 1, 10)).toBe('held')
  })

  it('are held while every stop is disabled', () => {
    const { blueprint } = stations([
      {
        station: 'Iron',
        cb: {
          circuit_enabled: true,
          circuit_condition: { first_signal: sig('E'), comparator: '>', constant: 0 }
        }
      }
    ])
    const sim = simulate(blueprint, 10, {
      scenario: scenario({
        trains: [train(1)],
        arrivals: [{ train: 1, station: 'Iron', tick: 5, leave: [] }]
      })
    })
    expect(events(sim)).toEqual(['5 Train #1 held at Iron: every stop is disabled'])
  })

  it('go to a stop named by entity even while it is disabled, but not past its limit', () => {
    const off = {
      circuit_enabled: true,
      circuit_condition: { first_signal: sig('E'), comparator: '>', constant: 0 },
      set_trains_limit: true
    }
    const { blueprint, stops } = stations(
      [
        { station: 'Iron', cb: off },
        { station: 'Iron', cb: off }
      ],
      [[L, 1]]
    )
    const pinned = (id: number, tick: number): Record<string, unknown> => ({
      train: id,
      station: 'Iron',
      stop: { entity: stops[1]! },
      tick,
      leave: [{ kind: 'time', ticks: 20 }]
    })
    const sim = simulate(blueprint, 10, {
      scenario: scenario({ trains: [train(1), train(2)], arrivals: [pinned(1, 5), pinned(2, 6)] })
    })
    expect(events(sim)).toEqual([
      '5 Train #1 set off to Iron',
      '5 Train #1 arrived at Iron',
      '6 Train #2 held at Iron: no free slot'
    ])
    expect(sim.states[5]!.trains.find((t) => t.id === 1)!.stop).toBe(stops[1])
  })

  it('pick the enabled stop with a free slot and the highest priority, then the lowest number', () => {
    const { blueprint, stops } = stations(
      [
        { station: 'Iron', fields: { priority: 50 } },
        { station: 'Iron', cb: { set_priority: true } },
        { station: 'Iron', fields: { priority: 80 } },
        { station: 'Iron', fields: { priority: 80 } }
      ],
      [[P, 200]]
    )
    const sim = simulate(blueprint, 12, {
      scenario: scenario({
        trains: [train(1), train(2), train(3)],
        arrivals: [1, 2, 3].map((id) => ({
          train: id,
          station: 'Iron',
          tick: 5,
          travel: 2,
          leave: []
        }))
      })
    })
    const dest = (id: number): number | undefined =>
      sim.states[5]!.trains.find((x) => x.id === id)!.stop
    // Stops have no limit: priority 200 (circuit) wins for all three.
    expect([dest(1), dest(2), dest(3)]).toEqual([stops[1], stops[1], stops[1]])
  })

  it('fill stops by priority as slots run out, ties going to the lowest entity number', () => {
    const { blueprint, stops } = stations([
      { station: 'Iron', fields: { priority: 50, manual_trains_limit: 1 } },
      { station: 'Iron', fields: { priority: 80, manual_trains_limit: 1 } },
      { station: 'Iron', fields: { priority: 80, manual_trains_limit: 1 } }
    ])
    const sim = simulate(blueprint, 8, {
      scenario: scenario({
        trains: [train(1), train(2), train(3), train(4)],
        arrivals: [1, 2, 3, 4].map((id) => ({
          train: id,
          station: 'Iron',
          tick: 5,
          travel: 10,
          leave: []
        }))
      })
    })
    const t = sim.states[5]!.trains
    expect(t.map((x) => x.stop)).toEqual([stops[1], stops[2], stops[0], undefined])
    expect(t[3]!.phase).toBe('held')
  })

  it('go to the stop an arrival names', () => {
    const { blueprint, stops } = stations([{ station: 'Iron' }, { station: 'Iron' }])
    const sim = simulate(blueprint, 6, {
      scenario: scenario({
        trains: [train(1)],
        arrivals: [{ train: 1, station: 'Iron', stop: { entity: stops[1] }, tick: 5, leave: [] }]
      })
    })
    expect(sim.states[5]!.trains[0]!.stop).toBe(stops[1])
  })

  it('wait in front of a busy stop: they count, but the stop reads only the stopped one', () => {
    const { blueprint, stops } = stations([{ station: 'Iron', fields: { manual_trains_limit: 2 } }])
    const sim = simulate(blueprint, 30, {
      scenario: scenario({
        trains: [train(1), train(2)],
        arrivals: [
          { train: 1, station: 'Iron', tick: 5, leave: [{ kind: 'time', ticks: 5 }] },
          {
            train: 2,
            station: 'Iron',
            tick: 6,
            approach: 3,
            entering: 0,
            leave: [{ kind: 'time', ticks: 5 }]
          }
        ]
      })
    })
    const s = stops[0]!
    expect(phase(sim, 2, 8)).toBe('waiting')
    expect(read(sim, s, C, 8)).toBe(2)
    expect(read(sim, s, T, 8)).toBe(1)
    // Train 1 leaves at 11; the stop reads no train until train 2 has pulled in, 3 ticks later.
    expect(events(sim)).toContain('11 Train #1 left at Iron')
    expect(read(sim, s, T, 11)).toBe(0)
    expect(read(sim, s, C, 11)).toBe(1)
    expect(read(sim, s, T, 13)).toBe(0)
    expect(events(sim)).toContain('14 Train #2 arrived at Iron')
    expect(read(sim, s, T, 14)).toBe(2)
  })

  it('keep going to a stop that is disabled or loses its slot on the way (checked in game)', () => {
    // E turns the stop off from tick 2 on (the constant writes in tick 1, the stop decides in 2).
    const { blueprint, stops } = stations(
      [
        {
          station: 'Iron',
          cb: {
            circuit_enabled: true,
            circuit_condition: { first_signal: sig('E'), comparator: '=', constant: 0 }
          }
        }
      ],
      [[sig('E'), 1]]
    )
    const sim = simulate(blueprint, 12, {
      scenario: scenario({
        trains: [train(1)],
        // Sets off in tick 1, before the stop has read E.
        arrivals: [{ train: 1, station: 'Iron', tick: 1, travel: 8, leave: [{ kind: 'manual' }] }]
      })
    })
    expect(events(sim)).toEqual(['1 Train #1 set off to Iron', '9 Train #1 arrived at Iron'])
    expect(read(sim, stops[0]!, T, 9)).toBe(1)
  })

  it('run their arrivals in tick order, each after the last one left', () => {
    const { blueprint } = stations([{ station: 'Iron' }, { station: 'Copper' }])
    const sim = simulate(blueprint, 20, {
      scenario: scenario({
        trains: [train(1)],
        arrivals: [
          { train: 1, station: 'Copper', tick: 6, travel: 2, leave: [] },
          { train: 1, station: 'Iron', tick: 5, leave: [{ kind: 'time', ticks: 3 }] }
        ]
      })
    })
    expect(events(sim)).toEqual([
      '5 Train #1 set off to Iron',
      '5 Train #1 arrived at Iron',
      '9 Train #1 left at Iron',
      '9 Train #1 set off to Copper',
      '11 Train #1 arrived at Copper',
      '12 Train #1 left at Copper'
    ])
  })

  it('list arrivals for unknown trains or stations as unbound', () => {
    const { blueprint } = stations([{ station: 'Iron' }])
    const sim = simulate(blueprint, 1, {
      scenario: scenario({
        trains: [train(1)],
        arrivals: [
          { train: 2, station: 'Iron', tick: 1, leave: [] },
          { train: 1, station: 'Gold', tick: 1, leave: [] },
          { train: 1, station: 'Iron', stop: { slot: 'a' }, tick: 1, leave: [] }
        ]
      })
    })
    expect(sim.bound!.unbound).toEqual([
      { part: 'arrival', index: 0, reason: 'no-train' },
      { part: 'arrival', index: 1, reason: 'no-stop' },
      { part: 'arrival', index: 2, reason: 'slot' }
    ])
  })

  it('stop readings need no source', () => {
    const { blueprint } = stations([{ station: 'Iron' }])
    const sim = simulate(blueprint, 1, { scenario: scenario() })
    expect(sim.bound!.noSource).toEqual([])
  })
})

describe('leave conditions', () => {
  /** When train 1 leaves (its `leaves` event tick), stopped at tick 5 at a stop fed `values`. */
  function leavesAt(
    leave: unknown[],
    opts: {
      cargo?: number
      capacity?: number
      load?: Record<string, unknown>
      values?: readonly (readonly [ReturnType<typeof sig>, number])[]
      cb?: Record<string, unknown>
    } = {}
  ): number | undefined {
    const { blueprint } = stations([{ station: 'Iron', cb: opts.cb }], opts.values)
    const sim = simulate(blueprint, 40, {
      scenario: scenario({
        trains: [
          {
            ...train(1, opts.cargo),
            ...(opts.capacity ? { capacity: opts.capacity } : {})
          }
        ],
        arrivals: [
          {
            train: 1,
            station: 'Iron',
            tick: 5,
            leave,
            ...(opts.load ? { load: opts.load } : {})
          }
        ]
      })
    })
    return sim.states.flatMap((s) => s.events).find((e: TrainEvent) => e.event === 'leaves')?.tick
  }

  it('none: leaves on the next tick', () => {
    expect(leavesAt([])).toBe(6)
  })

  it('time since arrival', () => {
    expect(leavesAt([{ kind: 'time', ticks: 10 }])).toBe(16)
  })

  it('inactivity: no cargo change for that long', () => {
    // Loads 10 per tick up to 50: changes until tick 10, then inactive for 5.
    expect(
      leavesAt([{ kind: 'inactivity', ticks: 5 }], {
        load: { perTick: [{ signal: IRON, count: 10 }], max: 50 }
      })
    ).toBe(16)
  })

  it('full: against the capacity, never without one', () => {
    const load = { perTick: [{ signal: IRON, count: 10 }] }
    expect(leavesAt([{ kind: 'full' }], { load, capacity: 30 })).toBe(9)
    expect(leavesAt([{ kind: 'full' }], { load })).toBeUndefined()
  })

  it('empty', () => {
    const load = { perTick: [{ signal: IRON, count: -10 }], min: 0 }
    expect(leavesAt([{ kind: 'empty' }], { cargo: 30, load })).toBe(9)
  })

  it('item and fluid conditions on the cargo', () => {
    const condition = { first_signal: IRON, comparator: '≥', constant: 20 }
    const load = { perTick: [{ signal: IRON, count: 5 }] }
    expect(leavesAt([{ kind: 'item', condition }], { load })).toBe(10)
    // A fluid condition sees no items.
    expect(leavesAt([{ kind: 'fluid', condition }], { load })).toBeUndefined()
  })

  it('circuit conditions on the signals the stop sends to the train', () => {
    const condition = { first_signal: sig('G'), comparator: '>', constant: 0 }
    expect(
      leavesAt([{ kind: 'circuit', condition }], {
        values: [[sig('G'), 1]],
        cb: { send_to_train: true }
      })
    ).toBe(6)
    expect(leavesAt([{ kind: 'circuit', condition }], { values: [[sig('G'), 1]] })).toBeUndefined()
  })

  it('AND binds before OR', () => {
    const time = (ticks: number, compare_type?: string): Record<string, unknown> => ({
      kind: 'time',
      ticks,
      ...(compare_type ? { compare_type } : {})
    })
    // (2 and 9) or 4: the second group holds first, at 4 ticks.
    expect(leavesAt([time(2), time(9, 'and'), time(4, 'or')])).toBe(10)
    // 2 or (9 and 4): 2 holds alone.
    expect(leavesAt([time(2), time(9), time(4, 'and')])).toBe(8)
    // 6 and 3 (no OR): the later one.
    expect(leavesAt([time(6), time(3, 'and')])).toBe(12)
  })
})

describe('trains in a debug session', () => {
  function session(): { s: DebugSession; stop: number } {
    const { blueprint, stops } = stations([{ station: 'Iron' }])
    const s = new DebugSession(blueprint, {
      scenario: scenario({
        trains: [{ ...train(1), name: 'Ore 1' }],
        arrivals: [{ train: 1, station: 'Iron', tick: 2, leave: [{ kind: 'manual' }] }]
      })
    })
    return { s, stop: stops[0]! }
  }

  it('leave by hand on the tick after the click, and replay it', () => {
    const { s } = session()
    s.forward(10)
    expect(s.state.trains[0]!.phase).toBe('stopped')
    s.leave(1)
    expect(s.manual).toEqual([{ tick: 11, target: { leave: 1 }, signals: null }])
    s.forward(2)
    expect(s.state.events).toEqual([
      { tick: 12, train: 1, event: 'leaves', station: 'Iron', stop: expect.any(Number) }
    ])
    // Stepping back and forward replays the click.
    s.seek(5)
    expect(s.state.trains[0]!.phase).toBe('stopped')
    s.seek(12)
    expect(s.state.trains[0]!.phase).toBe('idle')
    // A reset forgets it.
    s.reset()
    s.forward(12)
    expect(s.state.trains[0]!.phase).toBe('stopped')
  })

  it('mark the ticks with train events', () => {
    const { s } = session()
    s.forward(5)
    expect([...s.trainEvents.ticks]).toEqual([0, 2, 3])
    expect([...s.trainEvents.values]).toEqual([0, 2, 0])
  })

  it('trigger train breakpoints', () => {
    const { s } = session()
    const bp: Breakpoint = {
      id: 'a',
      enabled: true,
      when: { kind: 'train', event: 'arrives', station: 'Iron' }
    }
    s.setBreakpoints([bp])
    const hits = s.forward(10, true)
    expect(s.tick).toBe(2)
    expect(hits.map((h) => h.reason)).toEqual(['Train #1 arrived at Iron'])
    const other = evaluateBreakpoints(
      [{ ...bp, when: { kind: 'train', event: 'arrives', train: 2 } }],
      s.graph,
      s.state,
      s.state,
      true
    )
    expect(other.hits).toEqual([])
  })
})

describe('trains across edits', () => {
  type Blueprint = ReturnType<CircuitBuilder['blueprint']>
  /** The blueprint without one entity and its wires. */
  const without = (bp: Blueprint, entity: number): Blueprint => ({
    ...bp,
    entities: bp.entities!.filter((e) => e.entity_number !== entity),
    wires: (bp.wires ?? []).filter((w) => w[0] !== entity && w[2] !== entity)
  })
  const at = (s: DebugSession, id: number): Record<string, unknown> => {
    const t = s.state.trains.find((x) => x.id === id)!
    return { phase: t.phase, stop: t.stop }
  }

  it('pick again when their stop is deleted on the way, or go idle when none is left', () => {
    const { blueprint, stops } = stations([{ station: 'Iron' }, { station: 'Iron' }])
    const run = scenario({
      trains: [train(1)],
      arrivals: [{ train: 1, station: 'Iron', tick: 2, travel: 50, leave: [] }]
    })
    const s = new DebugSession(blueprint, { scenario: run })
    s.forward(5)
    expect(at(s, 1)).toEqual({ phase: 'travelling', stop: stops[0] })
    s.edit(without(blueprint, stops[0]!))
    s.forward(1)
    expect(at(s, 1)).toEqual({ phase: 'travelling', stop: stops[1] })
    // With no stop of the station left, the arrival no longer binds: the train is idle.
    s.edit(without(without(blueprint, stops[0]!), stops[1]!))
    s.forward(1)
    expect(at(s, 1)).toEqual({ phase: 'idle', stop: undefined })
  })

  it('go idle when the stop they stopped at is deleted', () => {
    const { blueprint, stops } = stations([{ station: 'Iron' }, { station: 'Iron' }])
    const s = new DebugSession(blueprint, {
      scenario: scenario({
        trains: [train(1)],
        arrivals: [{ train: 1, station: 'Iron', tick: 2, leave: [{ kind: 'manual' }] }]
      })
    })
    s.forward(5)
    expect(at(s, 1)).toEqual({ phase: 'stopped', stop: stops[0] })
    s.edit(without(blueprint, stops[0]!))
    s.forward(1)
    expect(at(s, 1)).toEqual({ phase: 'idle', stop: undefined })
  })

  it('run their next arrival after an edit unbinds one they already ran', () => {
    const { blueprint, stops } = stations([{ station: 'Iron' }, { station: 'Copper' }])
    const s = new DebugSession(blueprint, {
      scenario: scenario({
        trains: [train(1)],
        arrivals: [
          { train: 1, station: 'Iron', tick: 2, leave: [] },
          { train: 1, station: 'Copper', tick: 20, leave: [{ kind: 'manual' }] }
        ]
      })
    })
    s.forward(10)
    expect(at(s, 1)).toEqual({ phase: 'idle', stop: undefined })
    s.edit(without(blueprint, stops[0]!))
    s.forward(15)
    expect(at(s, 1)).toEqual({ phase: 'stopped', stop: stops[1] })
  })

  it('end the arrival they run when it is removed, without taking on the next one', () => {
    const { blueprint, stops } = stations([{ station: 'Iron' }])
    const second = { train: 1, station: 'Iron', tick: 20, leave: [{ kind: 'manual' }] }
    const both = scenario({
      trains: [train(1)],
      arrivals: [{ train: 1, station: 'Iron', tick: 2, leave: [{ kind: 'manual' }] }, second]
    })
    const s = new DebugSession(blueprint, { scenario: both })
    s.forward(5)
    expect(at(s, 1)).toEqual({ phase: 'stopped', stop: stops[0] })
    // The second arrival moves to index 0: the train ends the first, and runs the second at 20.
    s.setScenario({ ...both, arrivals: [both.arrivals[1]!] })
    s.forward(1)
    expect(at(s, 1)).toEqual({ phase: 'idle', stop: undefined })
    s.forward(15)
    expect(at(s, 1)).toEqual({ phase: 'stopped', stop: stops[0] })
    expect(s.tick).toBe(21)
  })

  it('keep their state when the same scenario changes, and start again with another one', () => {
    const { blueprint, stops } = stations([{ station: 'Iron' }])
    const first = scenario({
      trains: [train(1, 40)],
      arrivals: [
        {
          train: 1,
          station: 'Iron',
          tick: 2,
          leave: [{ kind: 'manual' }],
          load: { perTick: [{ signal: IRON, count: 1 }] }
        }
      ]
    })
    const s = new DebugSession(blueprint, { scenario: first })
    s.forward(10)
    const cargo = s.state.trains[0]!.cargo
    // An edited copy (another object, same id): the stopped train goes on loading.
    s.setScenario({ ...first, name: 'Renamed', seed: 3 })
    s.forward(1)
    expect(at(s, 1)).toEqual({ phase: 'stopped', stop: stops[0] })
    expect(s.state.events).toEqual([])
    expect(s.state.trains[0]!.cargo.get(s.graph.signals.find(IRON)!)).toBe(
      cargo.get(s.graph.signals.find(IRON)!)! + 1
    )
    // Another scenario starts its trains again.
    s.setScenario({ ...first, id: 'other' })
    s.forward(1)
    expect(s.state.events.map((e) => e.event)).toEqual(['sets-off', 'arrives'])
  })

  it('keep the events of the tick a Leave click is set on', () => {
    const { blueprint } = stations([{ station: 'Iron' }])
    const s = new DebugSession(blueprint, {
      scenario: scenario({
        trains: [train(1)],
        arrivals: [{ train: 1, station: 'Iron', tick: 2, leave: [{ kind: 'manual' }] }]
      })
    })
    s.forward(2)
    s.leave(1)
    expect(s.state.events.map((e) => e.event)).toEqual(['sets-off', 'arrives'])
  })
})

describe('train limits', () => {
  const run = (cargo: number, perTick: number, capacity?: number): Simulation => {
    const { blueprint } = stations([{ station: 'Iron' }])
    return simulate(blueprint, 8, {
      scenario: scenario({
        trains: [{ ...train(1, cargo), ...(capacity ? { capacity } : {}) }],
        arrivals: [
          {
            train: 1,
            station: 'Iron',
            tick: 2,
            leave: [{ kind: 'full' }],
            load: { perTick: [{ signal: IRON, count: perTick }], min: 0 }
          }
        ]
      })
    })
  }

  it('cargo stops at the largest count instead of wrapping', () => {
    const sim = run(2147483640, 5)
    const id = sim.graph.signals.find(IRON)!
    expect(sim.states[8]!.trains[0]!.cargo.get(id)).toBe(2147483647)
  })

  it('full compares the whole cargo, beyond 32 bits', () => {
    const { blueprint } = stations([{ station: 'Iron' }])
    const sim = simulate(blueprint, 4, {
      scenario: scenario({
        trains: [
          {
            id: 1,
            capacity: 2000000000,
            cargo: [
              { signal: IRON, count: 1500000000 },
              { signal: item('copper-plate'), count: 1500000000 }
            ]
          }
        ],
        arrivals: [{ train: 1, station: 'Iron', tick: 2, leave: [{ kind: 'full' }] }]
      })
    })
    expect(sim.states[2]!.trains[0]!.phase).toBe('leaving')
  })

  it('train ids are positive 32-bit numbers, and Leave clicks carry no signals', () => {
    expect(() => scenario({ trains: [{ id: 2147483648, cargo: [] }] })).toThrow()
    expect(() => scenario({ overrides: [{ tick: 1, target: { leave: 1 }, signals: [] }] })).toThrow(
      /signals/
    )
    expect(
      scenario({ overrides: [{ tick: 1, target: { leave: 1 }, signals: null }] }).overrides
    ).toHaveLength(1)
  })
})

describe('entry signals', () => {
  const RED = sig('signal-red')
  const GREEN = sig('signal-green')
  /**
   * An eastbound stop "Iron" at (20, -2) with its entry signal 10 tiles back
   * (1) and a decoy facing the other way (2); both read their state.
   */
  function line(): {
    blueprint: ReturnType<CircuitBuilder['blueprint']>
    signal: number
    decoy: number
    stop: number
  } {
    const b = new CircuitBuilder()
    const read = { control_behavior: { circuit_read_signal: true } }
    const signal = b.add('rail-signal', { ...read, position: { x: 10.5, y: -1.5 }, direction: 4 })
    const decoy = b.add('rail-signal', { ...read, position: { x: 14.5, y: 1.5 }, direction: 12 })
    const stop = b.add('train-stop', {
      station: 'Iron',
      position: { x: 20, y: -2 },
      direction: 4,
      control_behavior: { read_trains_count: true }
    })
    // Only wired entities are simulated.
    b.wire('red', signal, 'in', stop, 'in')
    b.wire('green', decoy, 'in', stop, 'in')
    return { blueprint: b.blueprint(), signal, decoy, stop }
  }

  it('are guessed: the nearest signal facing the stop’s way, behind it on its line', () => {
    const { blueprint, signal, stop } = line()
    const sim = simulate(blueprint, 1)
    expect(sim.graph.stops.find((s) => s.entity === stop)!.entrySignal).toBe(signal)
  })

  it('read red from when the train starts entering until the stop’s count drops', () => {
    const { blueprint, signal } = line()
    const sim = simulate(blueprint, 40, {
      scenario: scenario({
        trains: [train(1)],
        arrivals: [
          { train: 1, station: 'Iron', tick: 5, travel: 15, leave: [{ kind: 'time', ticks: 5 }] }
        ]
      })
    })
    // Arrives at 20; starts entering 10 ticks before (default); leaves at 26.
    expect(read(sim, signal, GREEN, 9)).toBe(1)
    expect(read(sim, signal, RED, 9)).toBe(0)
    expect(read(sim, signal, RED, 10)).toBe(1)
    expect(read(sim, signal, GREEN, 10)).toBe(0)
    expect(events(sim)).toContain('26 Train #1 left at Iron')
    expect(read(sim, signal, RED, 25)).toBe(1)
    expect(read(sim, signal, GREEN, 26)).toBe(1)
  })

  it('show green for `approach` ticks before a waiting train moves in', () => {
    const { blueprint, signal } = line()
    const sim = simulate(blueprint, 60, {
      scenario: scenario({
        trains: [train(1), train(2)],
        arrivals: [
          { train: 1, station: 'Iron', tick: 0, entering: 0, leave: [{ kind: 'time', ticks: 4 }] },
          {
            train: 2,
            station: 'Iron',
            tick: 1,
            approach: 6,
            entering: 3,
            leave: [{ kind: 'manual' }]
          }
        ]
      })
    })
    expect(events(sim)).toEqual([
      '1 Train #1 set off to Iron',
      '1 Train #1 arrived at Iron',
      '1 Train #2 set off to Iron',
      '6 Train #1 left at Iron',
      '15 Train #2 arrived at Iron'
    ])
    // Free at 6: green 6..11, moves in at 12 (red), stops 3 ticks later.
    expect(read(sim, signal, RED, 5)).toBe(1)
    for (const t of [6, 11]) expect(read(sim, signal, GREEN, t)).toBe(1)
    expect(read(sim, signal, RED, 12)).toBe(1)
  })

  it('can be chosen, or switched off, in the scenario', () => {
    const { blueprint, signal, decoy, stop } = line()
    const run = (entrySignals: unknown[]): Simulation =>
      simulate(blueprint, 3, {
        scenario: scenario({
          trains: [train(1)],
          arrivals: [{ train: 1, station: 'Iron', tick: 1, leave: [{ kind: 'manual' }] }],
          entrySignals
        })
      })
    const chosen = run([{ stop: { entity: stop }, signal: { entity: decoy } }])
    expect(read(chosen, decoy, RED, 2)).toBe(1)
    expect(read(chosen, signal, GREEN, 2)).toBe(1)
    const none = run([{ stop: { entity: stop }, signal: null }])
    expect(read(none, signal, GREEN, 2)).toBe(1)
    expect(read(none, decoy, GREEN, 2)).toBe(1)
  })
})
