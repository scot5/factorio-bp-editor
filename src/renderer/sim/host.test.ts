import { describe, expect, it } from 'vitest'
import { CircuitBuilder, sig } from '@core/sim/test-circuits'
import { SimHost } from './host'
import type { SimFrame, SimRequest, SimResponse } from './protocol'

const C = sig('C')

/** A clock (C counts 1…60) wired to a lamp. */
function clock(): { blueprint: ReturnType<CircuitBuilder['blueprint']>; d: number; lamp: number } {
  const b = new CircuitBuilder()
  const k = b.constant([[C, 1]])
  const d = b.decider({
    conditions: [{ first_signal: C, comparator: '<', constant: 60 }],
    outputs: [{ signal: C }]
  })
  const lamp = b.add('small-lamp', {
    control_behavior: {
      circuit_enabled: true,
      circuit_condition: { first_signal: C, comparator: '>', constant: 30 }
    }
  })
  b.wire('red', k, 'in', d, 'in').wire('red', d, 'out', d, 'in').wire('red', d, 'out', lamp, 'in')
  return { blueprint: b.blueprint(), d, lamp }
}

/** A host with a clock that moves 1 ms per read (`advance` moves it further) and a task queue. */
function harness(): {
  host: SimHost
  sent: SimResponse[]
  send: (r: SimRequest) => void
  advance: (ms: number) => void
  pump: (max?: number) => void
  frame: () => SimFrame
} {
  let time = 0
  const tasks: { at: number; fn: () => void }[] = []
  const sent: SimResponse[] = []
  const host = new SimHost({
    post: (m) => sent.push(m),
    now: () => time++,
    later: (fn, ms) => tasks.push({ at: time + ms, fn })
  })
  return {
    host,
    sent,
    send: (r) => host.handle(r),
    advance: (ms) => {
      time += ms
    },
    pump: (max = 10_000) => {
      for (let i = 0; i < max && tasks.length > 0; i++) {
        tasks.sort((a, b) => a.at - b.at)
        const task = tasks.shift()!
        time = Math.max(time, task.at)
        task.fn()
      }
    },
    frame: () => sent.findLast((m): m is SimFrame => m.kind === 'frame')!
  }
}

describe('SimHost', () => {
  it('opens a session at tick 0 and reports what it compiled', () => {
    const h = harness()
    h.send({ kind: 'open', session: 's', blueprint: clock().blueprint })
    const compiled = h.sent.find((m) => m.kind === 'compiled')
    expect(compiled).toMatchObject({ kind: 'compiled', session: 's', notSimulated: [] })
    expect(compiled && 'networks' in compiled && compiled.networks).toHaveLength(1)
    expect(compiled && 'wireNets' in compiled && compiled.wireNets).toEqual([0, 0, 0])
    expect(h.frame()).toMatchObject({ tick: 0, head: 0, running: false, replayed: false })
    expect(h.frame().active).toEqual([])
    h.send({ kind: 'step', session: 's', ticks: 1 })
    expect(h.frame().active).toEqual([0])
  })

  it('steps forward and back, and carries subscribed values', () => {
    const h = harness()
    const { blueprint, d, lamp } = clock()
    h.send({ kind: 'open', session: 's', blueprint })
    h.send({
      kind: 'subscribe',
      session: 's',
      entities: [d, lamp, 99],
      nets: [
        { entity: { entity: d }, connector: 3 },
        { entity: { entity: 99 }, connector: 1 }
      ]
    })
    h.send({ kind: 'step', session: 's', ticks: 40 })
    let f = h.frame()
    expect(f.tick).toBe(40)
    expect(f.entities.map((e) => e.entity)).toEqual([d, lamp])
    expect(f.entities[0]!.output).toEqual([{ signal: C, count: 39 }])
    expect(f.entities[1]).toMatchObject({ state: { enabled: true } })
    expect(f.nets[0]!.values).toEqual([{ signal: C, count: 40 }])
    expect(f.nets[1]!.values).toBeUndefined()
    h.send({ kind: 'step', session: 's', ticks: -15 })
    f = h.frame()
    expect(f.tick).toBe(25)
    expect(f.head).toBe(40)
    expect(f.entities[1]).toMatchObject({ state: { enabled: false } })
    h.send({ kind: 'seek', session: 's', tick: 30 })
    expect(h.frame().tick).toBe(30)
  })

  it('runs in real time at the chosen speed', () => {
    const h = harness()
    h.send({ kind: 'open', session: 's', blueprint: clock().blueprint })
    h.send({ kind: 'control', session: 's', op: 'run', speed: 1 })
    expect(h.frame().running).toBe(true)
    h.pump(200)
    // Each 16 ms wait owes about one tick at 60 ticks/s.
    const t = h.frame().tick
    expect(t).toBeGreaterThan(100)
    h.send({ kind: 'control', session: 's', op: 'pause' })
    expect(h.frame()).toMatchObject({ running: false, tick: t })
    h.pump()
    expect(h.frame().tick).toBe(t)
  })

  it('runs at max speed until a tick, then pauses and says why', () => {
    const h = harness()
    h.send({ kind: 'open', session: 's', blueprint: clock().blueprint })
    h.send({ kind: 'control', session: 's', op: 'run', speed: 'max', until: 1000 })
    h.pump()
    expect(h.frame()).toMatchObject({ tick: 1000, running: false, pause: 'until' })
    h.send({ kind: 'control', session: 's', op: 'reset' })
    expect(h.frame()).toMatchObject({ tick: 0, head: 0 })
    expect(h.frame().pause).toBeUndefined()
  })

  it('pauses a run when stepping', () => {
    const h = harness()
    h.send({ kind: 'open', session: 's', blueprint: clock().blueprint })
    h.send({ kind: 'control', session: 's', op: 'run', speed: 'max' })
    h.pump(3)
    h.send({ kind: 'step', session: 's', ticks: 1 })
    const t = h.frame().tick
    expect(h.frame().running).toBe(false)
    h.pump()
    expect(h.frame().tick).toBe(t)
  })

  it('hot reloads an edit and keeps the tick', () => {
    const h = harness()
    const { blueprint } = clock()
    h.send({ kind: 'open', session: 's', blueprint })
    h.send({ kind: 'step', session: 's', ticks: 10 })
    h.send({ kind: 'edit', session: 's', blueprint: { ...blueprint, wires: [] } })
    expect(h.sent.filter((m) => m.kind === 'compiled')).toHaveLength(2)
    expect(h.frame()).toMatchObject({ tick: 10, edits: [10] })
  })

  it('reports an invalid scenario and an unknown session', () => {
    const h = harness()
    h.send({ kind: 'open', session: 's', blueprint: clock().blueprint, scenario: { version: 2 } })
    expect(h.sent.at(-1)).toMatchObject({ kind: 'error', session: 's' })
    h.send({ kind: 'step', session: 'nope', ticks: 1 })
    expect(h.sent.at(-1)).toMatchObject({ kind: 'error', message: 'No debug session nope' })
  })

  it('applies a scenario and closes', () => {
    const h = harness()
    h.send({ kind: 'open', session: 's', blueprint: clock().blueprint })
    h.send({
      kind: 'scenario',
      session: 's',
      scenario: { version: 1, id: 'x', name: 'X', seed: 3, sources: [] }
    })
    expect(h.sent.at(-2)).toMatchObject({ kind: 'compiled', unbound: [] })
    h.send({ kind: 'close', session: 's' })
    h.send({ kind: 'step', session: 's', ticks: 1 })
    expect(h.sent.at(-1)).toMatchObject({ kind: 'error' })
  })

  it('pauses a run on a breakpoint, says why, and counts hits', () => {
    const h = harness()
    const { blueprint, d } = clock()
    const at = { entity: { entity: d }, side: 'output', wires: 'both' } as const
    h.send({
      kind: 'open',
      session: 's',
      blueprint,
      breakpoints: [
        {
          id: 'up',
          enabled: true,
          when: { kind: 'crosses', value: { signal: C, at }, direction: 'up', threshold: 30 }
        }
      ]
    })
    h.send({ kind: 'control', session: 's', op: 'run', speed: 'max' })
    h.pump()
    expect(h.frame()).toMatchObject({
      tick: 31,
      running: false,
      pause: 'breakpoint',
      breakpoints: [{ id: 'up', hits: 1, bound: true }]
    })
    expect(h.frame().hits?.[0]?.reason).toContain('crossed 30 upwards: 29 → 30')
    // Running on clears the pause; a step that hits pauses again.
    h.send({ kind: 'control', session: 's', op: 'run', speed: 'max', until: 40 })
    h.pump()
    expect(h.frame()).toMatchObject({ tick: 40, pause: 'until' })
    expect(h.frame().hits).toBeUndefined()
    h.send({ kind: 'step', session: 's', ticks: 1000 })
    expect(h.frame()).toMatchObject({ tick: 91, pause: 'breakpoint' })
  })

  it('sends tracepoint lines once, and the whole log after a new branch', () => {
    const h = harness()
    const { blueprint, d } = clock()
    const at = { entity: { entity: d }, side: 'output', wires: 'both' } as const
    h.send({ kind: 'open', session: 's', blueprint })
    expect(h.frame()).toMatchObject({ log: [], logReplace: true })
    h.send({
      kind: 'breakpoints',
      session: 's',
      breakpoints: [
        {
          id: 't',
          enabled: true,
          when: { kind: 'compare', left: { signal: C, at }, op: '>', right: 7 },
          log: 'C={[virtual-signal=signal-C]}'
        }
      ]
    })
    h.send({ kind: 'step', session: 's', ticks: 10 })
    expect(h.frame()).toMatchObject({ tick: 10, logReplace: false })
    expect(h.frame().pause).toBeUndefined()
    expect(h.frame().log.map((l) => l.text)).toEqual(['C=8', 'C=9'])
    h.send({ kind: 'step', session: 's', ticks: 1 })
    expect(h.frame().log.map((l) => l.text)).toEqual(['C=10'])
    h.send({ kind: 'step', session: 's', ticks: -2 })
    expect(h.frame().log).toEqual([])
    h.send({ kind: 'step', session: 's', ticks: 1 })
    expect(h.frame()).toMatchObject({ logReplace: true })
    expect(h.frame().log.map((l) => l.text)).toEqual(['C=8', 'C=9'])
    h.send({ kind: 'breakpoints', session: 's', breakpoints: [{ id: 'x' }] })
    expect(h.sent.at(-1)).toMatchObject({ kind: 'error' })
  })

  it('sends watch values and their series as deltas', () => {
    const h = harness()
    const { blueprint, d } = clock()
    const at = { entity: { entity: d }, side: 'output', wires: 'both' } as const
    h.send({
      kind: 'open',
      session: 's',
      blueprint,
      watches: [{ id: 'w', target: { signal: C, at }, color: 0 }]
    })
    expect(h.frame().series.replace).toBe(true)
    expect(h.frame().series.data).toContainEqual({ id: 'w', ticks: [0], values: [0] })
    h.send({ kind: 'step', session: 's', ticks: 3 })
    expect(h.frame().watches).toEqual([{ id: 'w', value: 2 }])
    expect(h.frame().series).toMatchObject({
      replace: false,
      data: [{ id: 'w', ticks: [2, 3], values: [1, 2] }]
    })
    h.send({
      kind: 'watches',
      session: 's',
      watches: [{ id: 'all', target: { signal: 'everything', at }, color: 1 }]
    })
    expect(h.frame().series.replace).toBe(true)
    expect(h.frame().watches).toEqual([{ id: 'all', value: 1, values: [{ signal: C, count: 2 }] }])
    h.send({ kind: 'watches', session: 's', watches: [{ id: 'x' }] })
    expect(h.sent.at(-1)).toMatchObject({ kind: 'error' })
  })

  it('sets overrides, reports them in frames, and clears them when saved into the scenario', () => {
    const h = harness()
    const { blueprint, d } = clock()
    h.send({ kind: 'open', session: 's', blueprint })
    const network = { network: { entity: { entity: d }, connector: 1 } }
    h.send({
      kind: 'override',
      session: 's',
      target: network,
      signals: [{ signal: C, count: 100 }]
    })
    expect(h.frame().manual).toEqual([
      { tick: 1, target: network, signals: [{ signal: C, count: 100 }] }
    ])
    h.send({
      kind: 'scenario',
      session: 's',
      scenario: { version: 1, id: 'x', name: 'X', seed: 0, overrides: h.frame().manual },
      saved: h.frame().manual
    })
    expect(h.frame().manual).toEqual([])
    h.send({ kind: 'step', session: 's', ticks: 1 })
    h.send({ kind: 'subscribe', session: 's', entities: [], nets: [network.network] })
    // The injection adds to the constant combinator's C = 1.
    expect(h.frame().nets[0]!.values).toEqual([{ signal: C, count: 101 }])
    h.send({ kind: 'override', session: 's', target: { network: 3 }, signals: null })
    expect(h.sent.at(-1)).toMatchObject({ kind: 'error' })
  })

  it('lists the readings of each entity that has any', () => {
    const h = harness()
    const { blueprint, lamp } = clock()
    h.send({ kind: 'open', session: 's', blueprint })
    const compiled = h.sent.find((m) => m.kind === 'compiled')
    expect(compiled && 'readings' in compiled && compiled.readings).not.toContainEqual(
      expect.objectContaining({ entity: lamp })
    )
  })

  it("sends the one signal a reading's settings choose", () => {
    const h = harness()
    const b = new CircuitBuilder()
    const stop = b.add('train-stop', {
      station: 'Iron',
      control_behavior: {
        read_stopped_train: true,
        read_trains_count: true,
        trains_count_signal: { type: 'virtual', name: 'signal-N' },
        read_from_train: true
      }
    })
    const k = b.constant([[C, 1]])
    b.wire('red', k, 'in', stop, 'in')
    h.send({ kind: 'open', session: 's', blueprint: b.blueprint() })
    const compiled = h.sent.find((m) => m.kind === 'compiled')
    expect(compiled && 'readings' in compiled && compiled.readings).toContainEqual({
      entity: stop,
      readings: ['train-contents', 'stopped-train', 'trains-on-the-way'],
      // The stopped train on the default signal-T; the train contents keep their signals.
      signals: {
        'stopped-train': { type: 'virtual', name: 'signal-T' },
        'trains-on-the-way': { type: 'virtual', name: 'signal-N' }
      }
    })
  })

  it('sends the trains, their events and the stops, and takes Leave clicks', () => {
    const h = harness()
    const b = new CircuitBuilder()
    const k = b.constant([[C, 1]])
    const stop = b.add('train-stop', {
      station: 'Iron',
      control_behavior: { read_stopped_train: true }
    })
    b.wire('red', k, 'in', stop, 'in')
    h.send({
      kind: 'open',
      session: 's',
      blueprint: b.blueprint(),
      scenario: {
        version: 1,
        id: 'x',
        name: 'X',
        seed: 0,
        trains: [{ id: 4, name: 'Ore', cargo: [] }],
        arrivals: [{ train: 4, station: 'Iron', tick: 2, leave: [{ kind: 'manual' }] }]
      }
    })
    const compiled = h.sent.find((m) => m.kind === 'compiled')
    expect(compiled && 'stops' in compiled && compiled.stops).toEqual([
      { entity: stop, station: 'Iron' }
    ])
    expect(h.frame().trains).toEqual([
      { id: 4, name: 'Ore', phase: 'idle', since: 0, cargo: [], manual: false }
    ])
    h.send({ kind: 'step', session: 's', ticks: 2 })
    expect(h.frame().events).toEqual(['Train #4 set off to Iron', 'Train #4 arrived at Iron'])
    expect(h.frame().trains[0]).toMatchObject({
      phase: 'stopped',
      station: 'Iron',
      stop,
      since: 2,
      manual: true
    })
    h.send({ kind: 'override', session: 's', target: { leave: 4 }, signals: null })
    h.send({ kind: 'step', session: 's', ticks: 2 })
    expect(h.frame().events).toEqual(['Train #4 left at Iron'])
    expect(h.frame().series.data).toContainEqual(
      expect.objectContaining({ id: '#trains', ticks: [3, 4], values: [0, 1] })
    )
  })
})
