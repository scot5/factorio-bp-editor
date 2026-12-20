/**
 * The balancer templates `find_balancer` picks from (docs/spec/06-analysis.md
 * § 9 Balancer generation). Drawn for this project from the building blocks of
 * the `balancers` guide, not copied from community books; each one is checked
 * with check_balancer in templates.test.ts, which also confirms `tu`.
 * Grid format: grid.ts. Items flow north, inputs at the bottom.
 */

export interface BalancerTemplate {
  id: string
  inputs: number
  outputs: number
  /** Throughput-unlimited: any k inputs fill any k outputs. */
  tu: boolean
  grid: readonly string[]
}

export const BALANCER_TEMPLATES: readonly BalancerTemplate[] = [
  {
    id: '1-2',
    inputs: 1,
    outputs: 2,
    tu: true,
    grid: ['b^ b^', 's^ s^', 'b^ ..']
  },
  {
    id: '2-1',
    inputs: 2,
    outputs: 1,
    tu: true,
    grid: ['b^ ..', 's^ s^', 'b^ b^']
  },
  {
    id: '2-2',
    inputs: 2,
    outputs: 2,
    tu: true,
    grid: ['b^ b^', 's^ s^', 'b^ b^']
  },
  {
    // A 1 → 4 whose fourth output loops back into the first splitter beside
    // the input (onto the input belt itself it would need 4/3 of a belt).
    id: '1-3',
    inputs: 1,
    outputs: 3,
    tu: true,
    grid: ['b^ b^ b^ b> bv', 's^ s^ s^ s^ bv', '.. s^ s^ .. bv', '.. b^ b^ b< b<', '.. b^ .. .. ..']
  },
  {
    id: '3-1',
    inputs: 3,
    outputs: 1,
    tu: true,
    grid: ['.. b^ ..', '.. s^ s^', 's^ s^ b^', 'b^ b^ b^']
  },
  {
    id: '1-4',
    inputs: 1,
    outputs: 4,
    tu: true,
    grid: ['b^ b^ b^ b^', 's^ s^ s^ s^', '.. s^ s^ ..', '.. b^ .. ..']
  },
  {
    id: '4-1',
    inputs: 4,
    outputs: 1,
    tu: true,
    grid: ['.. b^ .. ..', '.. s^ s^ ..', 's^ s^ s^ s^', 'b^ b^ b^ b^']
  },
  {
    id: '2-4',
    inputs: 2,
    outputs: 4,
    tu: false,
    grid: ['b^ b^ b^ b^', 's^ s^ s^ s^', '.. s^ s^ ..', '.. b^ b^ ..']
  },
  {
    id: '4-2',
    inputs: 4,
    outputs: 2,
    tu: false,
    grid: ['.. b^ b^ ..', '.. s^ s^ ..', 's^ s^ s^ s^', 'b^ b^ b^ b^']
  },
  {
    id: '4-4',
    inputs: 4,
    outputs: 4,
    tu: false,
    grid: [
      'b^ b^ b^ b^',
      'b^ s^ s^ b^',
      'b^ o^ o^ b^',
      'b^ b< b> b^',
      '.. s^ s^ ..',
      'b> b^ b^ b<',
      'b^ i^ i^ b^',
      's^ s^ s^ s^',
      'b^ b^ b^ b^'
    ]
  },
  {
    // The 4 → 4 above, then a middle splitter and a last pair of splitters.
    id: '4-4-tu',
    inputs: 4,
    outputs: 4,
    tu: true,
    grid: [
      'b^ b^ b^ b^',
      's^ s^ s^ s^',
      'b^ s^ s^ b^',
      'b^ o^ o^ b^',
      'b^ b< b> b^',
      '.. s^ s^ ..',
      'b> b^ b^ b<',
      'b^ i^ i^ b^',
      's^ s^ s^ s^',
      'b^ b^ b^ b^'
    ]
  },
  {
    // The 4 → 4 above with its fourth output looped back to the fourth input.
    id: '3-3',
    inputs: 3,
    outputs: 3,
    tu: true,
    grid: [
      'b^ b^ b^ b> bv',
      'b^ s^ s^ b^ bv',
      'b^ o^ o^ b^ bv',
      'b^ b< b> b^ bv',
      '.. s^ s^ .. bv',
      'b> b^ b^ b< bv',
      'b^ i^ i^ b^ bv',
      's^ s^ s^ s^ bv',
      'b^ b^ b^ b^ b<'
    ]
  }
]
