import { GENERATED_BALANCER_TEMPLATES } from '../generated/balancer-templates'

/**
 * The balancer templates `find_balancer` picks from (docs/spec/06-analysis.md
 * § 9 Balancer generation). Laid out by the SAT encoder with
 * `pnpm gen:balancers` (scripts/gen-balancers.mts) into
 * src/core/generated/balancer-templates.ts, not drawn by hand and not copied
 * from community books; each one is checked with check_balancer in
 * templates.test.ts, which also confirms `tu`.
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

export const BALANCER_TEMPLATES: readonly BalancerTemplate[] = GENERATED_BALANCER_TEMPLATES
