/**
 * The quick actions under the agent input (docs/spec/07-agent-acp.md § UI):
 * four for any blueprint, plus ones that fit what is selected.
 */

export interface QuickAction {
  label: string
  /** The message sent; the label when absent. */
  prompt?: string
}

export const BASE_ACTIONS: readonly QuickAction[] = [
  { label: 'Explain this blueprint' },
  { label: 'Find bottlenecks' },
  { label: 'Suggest improvements' },
  { label: 'Explain selection' }
]

const COMBINATORS: ReadonlySet<string> = new Set([
  'arithmetic-combinator',
  'decider-combinator',
  'selector-combinator',
  'constant-combinator'
])

/** Actions for a selection, by the prototype types of the selected entities. */
export function selectionActions(types: Iterable<string>): QuickAction[] {
  const seen = new Set(types)
  const out: QuickAction[] = []
  if ([...seen].some((t) => COMBINATORS.has(t))) {
    out.push({
      label: 'Explain this circuit',
      prompt:
        'Explain what the selected circuit does, signal by signal: start with explain_network on its combinators. Check it with sim_run where it helps, and point out anything that looks wrong.'
    })
  }
  if (seen.has('splitter')) {
    out.push({
      label: 'Check this balancer',
      prompt:
        'Check the selected splitters and belts as a balancer with check_balancer: is it balanced and throughput-unlimited? Explain the result and what limits it.'
    })
  }
  if (seen.has('train-stop')) {
    out.push({
      label: 'Check this station',
      prompt:
        'Check the selected train station: stop and signal placement, the loading or unloading layout, and its circuit control (train limit, enable condition).'
    })
  }
  return out
}

export function quickActions(types: Iterable<string>): QuickAction[] {
  return [...BASE_ACTIONS, ...selectionActions(types)]
}
