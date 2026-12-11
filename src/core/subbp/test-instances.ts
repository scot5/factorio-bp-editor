import type { Instance } from './types'

/** A bare instance record for tests: `entities` are its members' entity numbers. */
export const instance = (
  id: string,
  entities: number[],
  tiles: Instance['tiles'] = []
): Instance => ({
  id,
  source: 's',
  title: id,
  placement: { turns: 0, mirror: false, offset: { x: 0, y: 0 } },
  members: entities.map((entity) => ({ entity, src: entity, name: 'x', at: { x: 0, y: 0 } })),
  tiles,
  parameters: [],
  hash: ''
})
