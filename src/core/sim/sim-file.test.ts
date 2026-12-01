import { describe, expect, it } from 'vitest'
import { parseScenario } from './scenario'
import {
  MAX_SIM_FILE_BYTES,
  pathKey,
  pathOfKey,
  readScenarioFile,
  readSimFile,
  scenarioFileText,
  simFileOf,
  type SimConfig
} from './sim-file'

const scenario = (id: string): SimConfig['scenarios'][number] => {
  const parsed = parseScenario({ version: 1, id, name: id, seed: 0 })
  if (!parsed.ok) throw new Error(parsed.message)
  return parsed.scenario
}

const config = (c: Partial<SimConfig> = {}): SimConfig => ({
  scenarios: [],
  active: null,
  breakpoints: [],
  watches: [],
  ...c
})

describe('book path keys', () => {
  it('round-trip, and reject anything else', () => {
    expect(pathKey([])).toBe('')
    expect(pathKey([0, 2])).toBe('0/2')
    expect(pathOfKey('')).toEqual([])
    expect(pathOfKey('0/2')).toEqual([0, 2])
    for (const bad of ['/', '0/', 'a', '-1', '0//1', '__proto__'])
      expect(pathOfKey(bad)).toBeUndefined()
  })
})

describe('sim files', () => {
  it('keep each blueprint’s config, dropping empty ones', () => {
    const file = simFileOf({
      '': config({ scenarios: [scenario('a')], active: 'a' }),
      '0/1': config()
    })
    expect(Object.keys(file.blueprints)).toEqual([''])
    const read = readSimFile(JSON.parse(JSON.stringify(file)))
    expect(read).toEqual({ ok: true, file })
  })

  it('read an unknown active id as circuits only, and fill missing lists', () => {
    const read = readSimFile({
      version: 1,
      blueprints: { '': { scenarios: [scenario('a')], active: 'gone' } }
    })
    expect(read.ok && read.file.blueprints['']).toEqual(
      config({ scenarios: [scenario('a')], active: null })
    )
  })

  it('refuse a wrong version, bad keys and bad parts', () => {
    expect(readSimFile({ version: 2, blueprints: {} }).ok).toBe(false)
    expect(readSimFile({ version: 1, blueprints: { x: config() } }).ok).toBe(false)
    const bad = readSimFile({
      version: 1,
      blueprints: { '': { ...config(), watches: [{ id: 'w', target: 3, color: 0 }] } }
    })
    expect(bad).toMatchObject({ ok: false, message: expect.stringContaining('watches') })
    expect(readSimFile(null).ok).toBe(false)
  })
})

describe('scenario files', () => {
  it('round-trip a scenario', () => {
    const s = scenario('a')
    expect(readScenarioFile(scenarioFileText(s))).toEqual({ ok: true, scenario: s })
  })

  it('refuse text that is not JSON, not a scenario, or too large', () => {
    expect(readScenarioFile('{')).toEqual({ ok: false, message: 'The file is not JSON.' })
    expect(readScenarioFile('{"version":1}')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^Not a scenario/)
    })
    expect(readScenarioFile(' '.repeat(MAX_SIM_FILE_BYTES + 1))).toEqual({
      ok: false,
      message: 'The file is too large.'
    })
  })
})
