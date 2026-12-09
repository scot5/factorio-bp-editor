import clsx from 'clsx'
import { choicesFor, findChoiceOption, type AgentChoice, type AgentConfigOption } from '@core/agent'
import { useAgent } from '../store/agent'
import { SELECT } from './form-styles'

const CHOICE_LABELS: Record<AgentChoice, string> = { model: 'Model', effort: 'Reasoning' }

/**
 * A model or reasoning picker (07 § Model and reasoning). It lists what the
 * agent reported for this document's session (or the last one), else the
 * fallback aliases.
 */
function ChoiceSelect({
  choice,
  options
}: Readonly<{ choice: AgentChoice; options: AgentConfigOption[] | undefined }>): React.JSX.Element {
  const value = useAgent((s) => s.preferences[choice])
  const lastOptions = useAgent((s) => s.lastOptions)
  const reported = options ?? lastOptions
  const unsupported = reported !== undefined && findChoiceOption(reported, choice) === undefined
  const choices = choicesFor(reported, choice)
  const listed = value === null || choices.some((c) => c.value === value)
  return (
    <label className="flex items-center gap-1.5">
      <span className="w-20 shrink-0">{CHOICE_LABELS[choice]}</span>
      <select
        className={clsx(SELECT, 'min-w-0 flex-1')}
        value={value ?? ''}
        disabled={unsupported}
        title={unsupported ? 'This agent offers no such choice' : undefined}
        onChange={(e) =>
          void useAgent.getState().setPreferences({ [choice]: e.target.value || null })
        }
        data-testid={`agent-choice-${choice}`}
      >
        <option value="">Agent default</option>
        {choices.map((c) => (
          <option key={c.value} value={c.value} title={c.description}>
            {c.name}
          </option>
        ))}
        {!listed && <option value={value}>{value}</option>}
      </select>
    </label>
  )
}

/** Agent settings (07 § Permissions, § Privacy, § Model and reasoning). */
export function AgentSettings({
  options
}: Readonly<{ options: AgentConfigOption[] | undefined }>): React.JSX.Element {
  const preferences = useAgent((s) => s.preferences)
  const set = (
    patch: Parameters<ReturnType<typeof useAgent.getState>['setPreferences']>[0]
  ): void => void useAgent.getState().setPreferences(patch)
  return (
    <div
      className="shrink-0 space-y-1 border-b border-edge bg-panel-2 px-2 py-1.5"
      data-testid="agent-settings"
    >
      <ChoiceSelect choice="model" options={options} />
      <ChoiceSelect choice="effort" options={options} />
      <p className="text-[10px] text-ink-muted">
        Model and reasoning apply to open chats right away and to new ones.
      </p>
      <label className="flex items-start gap-1.5">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={preferences.allowScreenshots}
          onChange={(e) => set({ allowScreenshots: e.target.checked })}
          data-testid="agent-allow-screenshots"
        />
        <span>Allow screenshots to the agent (a picture of the canvas, when it asks)</span>
      </label>
      <label className="flex items-start gap-1.5">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={preferences.allowWebSearch}
          onChange={(e) => set({ allowWebSearch: e.target.checked })}
          data-testid="agent-allow-web"
        />
        <span>
          Agent may search the web{' '}
          <span className="text-ink-muted">(applies to new chats; restart the agent)</span>
        </span>
      </label>
    </div>
  )
}
