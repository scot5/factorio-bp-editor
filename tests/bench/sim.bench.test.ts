import { describe, expect, it } from 'vitest'
import { decode } from '@core/codec'
import { migrate1to2 } from '@core/migrate'
import { findAll, type Blueprint } from '@core/model'
import { DebugSession } from '@core/sim'
import { benchBlueprint } from '@core/sim/bench/fixtures'
import { loadCorpus } from '../unit/corpus'

/**
 * The simulator's performance target (docs/spec/09-circuit-debugger.md
 * § History and step back): 2,000 simulated entities at ≥ 6,000 ticks/s and
 * 20,000 at ≥ 600 ticks/s, with history kept, when about 10 % of the
 * entities change each tick. When all of them do, it must still keep up
 * with real time (60 ticks/s). Not run in CI: `pnpm bench` prints ticks/s
 * per case (`--silent=false`) and fails a case that misses its target.
 */

/** Ticks per second over `ticks` ticks after a warm-up, best of three runs. */
function ticksPerSecond(blueprint: Blueprint, ticks: number): number {
  let best = 0
  for (let i = 0; i < 3; i++) {
    const session = new DebugSession(blueprint)
    session.forward(60)
    const start = performance.now()
    session.forward(ticks)
    best = Math.max(best, (ticks * 1000) / (performance.now() - start))
  }
  return best
}

const stations = loadCorpus()
  .filter((f) => /station/.test(f.name))
  .map((f) => ({
    name: f.name,
    blueprint: findAll(migrate1to2(decode(f.text)).envelope, 'blueprint')[0]!.payload as Blueprint
  }))

describe('simulator speed', () => {
  it.each([
    { size: 2_000, busy: 1, target: 60, ticks: 3_000 },
    { size: 20_000, busy: 1, target: 60, ticks: 600 },
    { size: 2_000, busy: 0.1, target: 6_000, ticks: 6_000 },
    { size: 20_000, busy: 0.1, target: 600, ticks: 1_200 }
  ])('$size entities, $busy busy: at least $target ticks/s', ({ size, busy, target, ticks }) => {
    const rate = ticksPerSecond(benchBlueprint(size, 1, busy), ticks)
    console.log(
      `${size} entities, ${busy * 100}% busy: ${Math.round(rate)} ticks/s (target ${target})`
    )
    expect(rate).toBeGreaterThanOrEqual(target)
  })

  it.each(stations)('$name', ({ name, blueprint }) => {
    const rate = ticksPerSecond(blueprint, 6_000)
    console.log(`${name}: ${Math.round(rate)} ticks/s`)
    expect(rate).toBeGreaterThan(0)
  })
})
