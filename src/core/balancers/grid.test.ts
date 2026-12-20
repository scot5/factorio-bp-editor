import { describe, expect, it } from 'vitest'
import { parseGrid } from './grid'

describe('parseGrid', () => {
  it('reads belts, splitters and underground pairs', () => {
    const grid = parseGrid(['b^ s^ s^', 'o^ .. b<', 'i^ .. ..'])
    expect(grid).toMatchObject({ width: 3, length: 3, longestUnderground: 1 })
    expect(grid.entities).toEqual([
      { role: 'belt', position: { x: 0.5, y: 0.5 }, direction: 0 },
      { role: 'splitter', position: { x: 2, y: 0.5 }, direction: 0 },
      { role: 'underground', position: { x: 0.5, y: 1.5 }, direction: 0, type: 'output' },
      { role: 'belt', position: { x: 2.5, y: 1.5 }, direction: 12 },
      { role: 'underground', position: { x: 0.5, y: 2.5 }, direction: 0, type: 'input' }
    ])
  })

  it('pairs east and west splitter halves down the column', () => {
    expect(parseGrid(['s> s> ..', 's> s> ..']).entities).toEqual([
      { role: 'splitter', position: { x: 0.5, y: 1 }, direction: 4 },
      { role: 'splitter', position: { x: 1.5, y: 1 }, direction: 4 }
    ])
  })

  it('pairs an entrance with the nearest exit ahead of it', () => {
    expect(parseGrid(['o^', 'o^', '..', 'i^']).longestUnderground).toBe(2)
    expect(parseGrid(['i>  .. o> i> o>']).longestUnderground).toBe(2)
  })

  it('refuses broken grids', () => {
    expect(() => parseGrid(['x^'])).toThrow('Bad cell')
    expect(() => parseGrid(['s^ b^'])).toThrow('no second half')
    expect(() => parseGrid(['i^', 'o>'])).toThrow('no exit')
  })
})
