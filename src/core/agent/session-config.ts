import type { AgentChoice, AgentConfigChoice, AgentConfigOption } from './types'

/**
 * The model and reasoning choices of an agent session
 * (docs/spec/07-agent-acp.md § Model and reasoning). The agent reports its
 * options in `session/new`; these helpers find the two the app offers and
 * decide what to send with `session/set_config_option`.
 */

/** ACP option categories, and the ids Claude Code uses, for each choice. */
const CHOICE_KEYS: Record<AgentChoice, { category: string; id: string }> = {
  model: { category: 'model', id: 'model' },
  effort: { category: 'thought_level', id: 'effort' }
}

/**
 * Shown before any session has reported its options. The model values are
 * the Claude Code family aliases, which its model option accepts.
 */
export const FALLBACK_CHOICES: Record<AgentChoice, readonly AgentConfigChoice[]> = {
  model: [
    { value: 'haiku', name: 'Haiku' },
    { value: 'sonnet', name: 'Sonnet' },
    { value: 'opus', name: 'Opus' }
  ],
  effort: [
    { value: 'low', name: 'Low' },
    { value: 'medium', name: 'Medium' },
    { value: 'high', name: 'High' }
  ]
}

/** The option for `choice`: by ACP category first, then by id. */
export function findChoiceOption(
  options: readonly AgentConfigOption[],
  choice: AgentChoice
): AgentConfigOption | undefined {
  const { category, id } = CHOICE_KEYS[choice]
  return options.find((o) => o.category === category) ?? options.find((o) => o.id === id)
}

/** What to offer for `choice`: the reported values, else the fallback list. */
export function choicesFor(
  options: readonly AgentConfigOption[] | undefined,
  choice: AgentChoice
): readonly AgentConfigChoice[] {
  const option = options && findChoiceOption(options, choice)
  return option ? option.choices : FALLBACK_CHOICES[choice]
}

/** The display name of the option's current value. */
export function currentChoiceName(option: AgentConfigOption): string {
  return option.choices.find((c) => c.value === option.currentValue)?.name ?? option.currentValue
}

/**
 * The `session/set_config_option` to send so the session uses `wanted`, or
 * null when nothing is wanted, the agent has no such option, it already has
 * that value, or the value is not one the option lists.
 */
export function configChange(
  options: readonly AgentConfigOption[],
  choice: AgentChoice,
  wanted: string | null
): { configId: string; value: string } | null {
  if (wanted === null) return null
  const option = findChoiceOption(options, choice)
  if (!option || option.currentValue === wanted) return null
  if (!option.choices.some((c) => c.value === wanted)) return null
  return { configId: option.id, value: wanted }
}

/**
 * The `session/set_config_option` that takes a session out of Claude Code's
 * plan mode, or null. The adapter starts a session in the mode the user's own
 * Claude Code settings name (`permissions.defaultMode`), and plan mode would
 * block the proposal tools (07 § Session setup).
 */
export function leavePlanMode(
  options: readonly AgentConfigOption[]
): { configId: string; value: string } | null {
  const option = options.find((o) => o.category === 'mode') ?? options.find((o) => o.id === 'mode')
  if (option?.currentValue !== 'plan') return null
  if (!option.choices.some((c) => c.value === 'default')) return null
  return { configId: option.id, value: 'default' }
}
